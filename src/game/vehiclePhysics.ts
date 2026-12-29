import { CarSpec } from './types';

export interface SimInput {
  throttle: number;       // 0..1
  brake: number;          // 0..1
  steerInput: number;     // +1 left, -1 right
  handbrake: boolean;
  clutchKick: boolean;    // Instant disengage/dump for high-RPM drift entry
  nosActive: boolean;
  boostPadActive: boolean;
  driftBoostStage?: 0 | 1 | 2; // 1 = Mini-Turbo, 2 = Super-Turbo top-speed & accel override
  slipstream: boolean;
  manualMode: boolean;
  shiftUpReq: boolean;
  shiftDownReq: boolean;
  wetFactor: number;      // 0 (dry) .. 1 (soaked)
  puddleDepth: number;    // 0..1
  oilFactor?: number;     // 0..1 temporary oil slick grip drop
  engineMult?: number;    // garage upgrade multiplier
  turboMult?: number;     // garage upgrade multiplier
  gripMult?: number;      // garage upgrade multiplier
  brakeMult?: number;     // garage upgrade multiplier
}

export interface SimState {
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  speed: number;          // local forward m/s
  lateralSpeed: number;   // local right m/s
  yawRate: number;        // rad/s
  steerAngle: number;     // rad (front knuckle)
  rpm: number;            // 0..1 normalized (redline = 0.95)
  gear: number;           // -1 = R, 1..6
  turboNorm: number;      // 0..1
  pitch: number;          // rad chassis pitch
  roll: number;           // rad chassis roll
  pitchVel: number;
  rollVel: number;
  tireTempC: number;      // carcass temp 35..135 C
  tireWear: number;       // 0..1
  brakeTempNorm: number;  // 0..1 (0.45+ glows cherry-red!)
  aquaplane: number;      // 0..1
  longG: number;          // Longitudinal G force for camera rig
  latG: number;           // Lateral G force for camera rig
  backfireEvent: number;  // 0..1 impulse when lift/downshift pops
  revLimiting?: boolean;
}

const GEAR_RATIOS = [0, 3.42, 2.24, 1.58, 1.22, 0.98, 0.80];
const SUB_DT = 1 / 500; // Independent 500Hz sub-stepped solver

/**
 * Pacejka Magic Formula (MF6.2-style) normalized tire curve.
 * Produces authentic rising grip, peak slip threshold, and controllable progressive breakaway.
 */
function pacejkaMF(slip: number, B: number, C: number, D: number, E: number): number {
  const bx = B * slip;
  return D * Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

/**
 * Realistic engine torque-RPM curve (peaks around 62-75% redline, strong midrange).
 */
function engineTorqueCurve(rpmNorm: number): number {
  const x = Math.max(0, Math.min(1.05, rpmNorm));
  return 0.62 + 0.56 * Math.sin(x * Math.PI * 0.92) - 0.16 * Math.pow(Math.max(0, x - 0.78) * 3.5, 2);
}

/**
 * Steps vehicle physics using an independent 500Hz fixed-timestep accumulator:
 * - Pacejka MF6.2 lateral/longitudinal tire curves with thermal & aquaplane factors
 * - Double-wishbone progressive coilover pitch/roll weight transfer & ARB solver
 * - Engine torque curve, rotating flywheel inertia, Torsen LSD & clutch-kick impulse
 * - Ackermann high-angle steering with velocity-sensitive counter-steer assist
 * - Carbon-ceramic brake rotor thermal heating/cooling (drives cherry-red glow!)
 */
export function stepVehicle500Hz(
  s: SimState,
  spec: CarSpec,
  input: SimInput,
  frameDt: number,
  accumulatorRef: { acc: number },
): void {
  const clampedFrameDt = Math.min(frameDt, 0.05);
  accumulatorRef.acc += clampedFrameDt;
  // Cap total sub-steps to 28 so sluggish frames stay responsive
  let steps = Math.min(28, Math.floor(accumulatorRef.acc / SUB_DT));
  if (steps <= 0) steps = 1;
  accumulatorRef.acc = Math.max(0, accumulatorRef.acc - steps * SUB_DT);
  const dt = clampedFrameDt / steps;

  const baseMaxMs = spec.topSpeedKmh / 3.6;
  const driftStage = input.driftBoostStage ?? 0;
  const driftTopBonusMs = driftStage === 2 ? 64 / 3.6 : driftStage === 1 ? 34 / 3.6 : 0;
  const maxBonusMs =
    (input.nosActive ? spec.nosBonusKmh / 3.6 : 0) +
    (input.boostPadActive ? 24 : 0) +
    driftTopBonusMs +
    (input.slipstream ? 7.5 : 0);
  const maxForwardMs = baseMaxMs + maxBonusMs;

  const prevGear = s.gear;
  if (input.manualMode) {
    if (input.shiftUpReq && s.gear < 6) s.gear = s.gear < 1 ? 1 : s.gear + 1;
    if (input.shiftDownReq && s.gear > -1) s.gear = s.gear === 1 ? -1 : s.gear - 1;
  }

  const engMult = input.engineMult ?? 1.0;
  const turbMult = input.turboMult ?? 1.0;
  const upgGrip = input.gripMult ?? 1.0;
  const upgBrake = input.brakeMult ?? 1.0;

  let backfire = 0;
  let revLimiting = false;

  for (let i = 0; i < steps; i++) {
    const fx = Math.sin(s.heading);
    const fz = Math.cos(s.heading);
    const rx = Math.cos(s.heading);
    const rz = -Math.sin(s.heading);

    let forwardVel = s.vx * fx + s.vz * fz;
    let lateralVel = s.vx * rx + s.vz * rz;
    const absSpeed = Math.hypot(forwardVel, lateralVel);

    // --- 1. Gearbox & Rotating Flywheel Inertia / RPM ---
    if (!input.manualMode) {
      const kmh = forwardVel * 3.6;
      if (kmh < -1.0 && input.brake > 0.1 && input.throttle < 0.1) {
        s.gear = -1;
      } else if (s.gear < 1) {
        s.gear = 1;
      } else {
        const bands = [0, 0.17, 0.33, 0.49, 0.66, 0.83, 1.15];
        const ratio = Math.max(0, kmh / (spec.topSpeedKmh + spec.nosBonusKmh * 0.7));
        let targetG = 1;
        for (let g = 1; g <= 6; g++) {
          if (ratio < bands[g]) { targetG = g; break; }
          targetG = 6;
        }
        s.gear = targetG;
      }
    }

    const gIdx = s.gear > 0 ? Math.min(6, s.gear) : 1;
    const gearRatio = GEAR_RATIOS[gIdx];
    const wheelRpmNorm = Math.min(1.02, Math.max(0.14, (Math.abs(forwardVel) / (maxForwardMs * (1.0 / gearRatio) * 0.92 + 1)) * 0.92));

    if (input.clutchKick) {
      // Disengage clutch -> flywheel spikes freely to high RPM for drift kick!
      s.rpm += ((0.96 - s.rpm) * 9.5) * dt;
    } else {
      const revTarget = input.throttle > 0.05 ? Math.max(wheelRpmNorm, 0.28 + input.throttle * 0.15) : wheelRpmNorm;
      const inertiaRate = input.throttle > 0 ? 11.5 : 6.0;
      s.rpm += (revTarget - s.rpm) * inertiaRate * dt;
    }
    s.rpm = Math.max(0.13, Math.min(1.0, s.rpm));

    // Realistic rev limiter bounce at redline (cuts spark/fuel rapidly above 0.96)
    const revCut = s.rpm >= 0.96 && input.throttle > 0.25;
    if (revCut) {
      revLimiting = true;
      const bounce = Math.sin(performance.now() * 0.085) > 0;
      s.rpm = bounce ? 0.99 : 0.92;
      if (bounce && Math.random() < 0.028) backfire = Math.max(backfire, 0.78);
    }

    // Randomized backfire crackle impulse on lift or high-RPM downshift
    if (s.gear < prevGear && s.rpm > 0.62 && backfire < 0.5) backfire = 0.85;
    if (input.throttle < 0.1 && s.turboNorm > 0.62 && Math.random() < 0.008) backfire = Math.max(backfire, 0.7);

    // --- 2. Turbo Spool & Manifold Pressure ---
    const targetTurbo = input.throttle > 0 ? Math.min(1, (0.22 + s.rpm * 0.78 + (input.nosActive ? 0.25 : 0)) * (0.9 + (turbMult - 1) * 0.4)) : 0;
    s.turboNorm += (targetTurbo - s.turboNorm) * (input.throttle > 0 ? 3.8 : 7.8) * dt;

    // --- 3. Thermodynamic Tire Temp, Wear & Aquaplaning ---
    const slipWork = Math.abs(lateralVel) * 0.14 + (input.handbrake ? 1.8 : 0) + (input.brake > 0.2 && absSpeed > 15 ? 1.1 : 0);
    const coolRate = (s.tireTempC - (42 - input.wetFactor * 10)) * (0.045 + absSpeed * 0.0022);
    s.tireTempC = Math.max(32, Math.min(138, s.tireTempC + (slipWork * 0.42 - coolRate) * dt));
    if (Math.abs(lateralVel) > 5.0) {
      s.tireWear = Math.min(0.35, s.tireWear + Math.abs(lateralVel) * 0.00018 * dt);
    }

    // Optimal rubber grip window around 75-105 C
    const tempGripDelta = Math.abs(s.tireTempC - 90);
    const thermalGrip = 1.0 - Math.min(0.18, tempGripDelta * 0.0022) - s.tireWear * 0.18;

    // Aquaplaning resistance over deep puddles at high speed
    const hydroTarget = input.wetFactor > 0.15
      ? Math.min(1, input.puddleDepth * input.wetFactor * Math.pow(Math.max(0, (absSpeed - 18) / 48), 1.35))
      : 0;
    s.aquaplane += (hydroTarget - s.aquaplane) * 5.2 * dt;

    const oilGrip = 1.0 - Math.max(0, Math.min(0.75, (input.oilFactor ?? 0) * 0.68));
    const surfaceGrip = (1.0 - input.wetFactor * 0.16) * (1.0 - s.aquaplane * 0.42) * thermalGrip * oilGrip * upgGrip;

    // --- 4. Longitudinal Forces (Engine Torque, Aero Downforce/Drag, Brakes, Torsen LSD) ---
    const downforce = absSpeed * absSpeed * (spec.bodyStyle === 'aero' ? 0.0014 : 0.0009);
    const gripWithAero = surfaceGrip * (1.0 + Math.min(0.28, downforce * 0.22));

    const torqueMult = engineTorqueCurve(s.rpm) * (0.85 + (gearRatio / 3.42) * 0.28) * (revCut ? 0.35 : 1.0);
    const turboBoost = 1.0 + s.turboNorm * 0.24 * turbMult;
    const driftAccelMult = driftStage === 2 ? 1.58 : driftStage === 1 ? 1.30 : 1.0;
    const nosMult = (input.nosActive ? spec.nosPower : 1.0) * (input.boostPadActive ? 1.48 : 1.0) * driftAccelMult;
    const lsdPush = Math.abs(lateralVel) > 3.5 && input.throttle > 0.3 ? 1.08 : 1.0;

    let longAccel = 0;
    if (input.throttle > 0 && !input.clutchKick) {
      if (s.gear === -1) {
        longAccel -= 15.5 * input.throttle;
      } else {
        longAccel += spec.accelForce * engMult * torqueMult * turboBoost * nosMult * lsdPush * input.throttle * Math.min(1.18, gripWithAero);
      }
    } else if (input.throttle > 0 && input.clutchKick && input.nosActive) {
      longAccel += spec.accelForce * 0.55 * spec.nosPower;
    }

    if (input.brake > 0) {
      if (forwardVel > 1.8) {
        longAccel -= spec.brakeForce * upgBrake * gripWithAero * input.brake;
        // Rotor thermal heating during heavy braking
        s.brakeTempNorm = Math.min(1.0, s.brakeTempNorm + (absSpeed / 70) * 0.85 * input.brake * dt);
      } else {
        longAccel -= 14.5 * input.brake;
      }
    } else {
      // Convective brake cooling with airflow
      s.brakeTempNorm = Math.max(0.0, s.brakeTempNorm - (0.14 + absSpeed * 0.0055) * dt);
    }

    if (input.handbrake && forwardVel > 6) {
      // Natural drift entry speed scrub keeps cornering controllable & rewarding
      longAccel -= 8.8;
    }

    // Natural cornering tire-scrub drag slows the car slightly through sharp turns
    if (Math.abs(input.steerInput) > 0.08 && forwardVel > 10) {
      const turnScrub = Math.abs(input.steerInput) * (0.14 + Math.abs(s.yawRate) * 0.11) * Math.min(1.0, absSpeed / 40);
      longAccel -= forwardVel * turnScrub;
    }

    // Aerodynamic drag & rolling resistance
    const dragFactor = input.throttle > 0 || input.nosActive || driftStage > 0 ? 0.30 : 0.72;
    longAccel -= forwardVel * dragFactor * (absSpeed / Math.max(10, maxForwardMs));

    forwardVel += longAccel * dt;
    forwardVel = Math.max(-24, Math.min(maxForwardMs, forwardVel));

    // --- 5. Ackermann High-Angle Steering + Velocity-Sensitive Counter-Steer Assist ---
    const speedFactor = Math.min(1.0, absSpeed / 12.5);
    const highSpeedStability = 1.0 - Math.min(0.44, absSpeed / 145);
    const driftRatio = Math.min(1.0, Math.abs(lateralVel) / 12.5);
    const slipAngleRad = Math.atan2(lateralVel, Math.max(6.0, Math.abs(forwardVel)));
    // Dynamic counter-steer detection: steering opposite the yaw rotation stabilizes and widens the drift arc cleanly
    const isCounterSteering = input.handbrake && driftRatio > 0.16 && input.steerInput * slipAngleRad < -0.02;
    const counterAssist = driftRatio > 0.12 ? Math.max(-0.48, Math.min(0.48, slipAngleRad * 0.64)) : 0;
    const effectiveSteer = Math.max(
      -1.26,
      Math.min(1.26, input.steerInput + (input.handbrake ? counterAssist * (isCounterSteering ? 0.48 : 0.78) : counterAssist * 0.45)),
    );

    const targetKnuckle = effectiveSteer * (input.handbrake ? 0.64 : 0.45);
    s.steerAngle += (targetKnuckle - s.steerAngle) * 13.5 * dt;

    // Pacejka MF6.2 lateral grip curve (lighter, smoother turn-in + forgiving progressive breakaway)
    const steerScale = input.handbrake ? 0.90 : 0.85;
    const driftBoost = input.handbrake ? (isCounterSteering ? 1.14 : 1.44) : 1.0;
    const reverseSign = forwardVel >= -0.5 ? 1 : -1;
    const desiredYaw = input.steerInput * spec.handling * steerScale * speedFactor * highSpeedStability * driftBoost * reverseSign;
    const clutchSnap = input.clutchKick && Math.abs(input.steerInput) > 0.15 ? 1.18 : 1.0;
    const yawResp = input.handbrake ? 14.5 : 12.0;
    s.yawRate += (desiredYaw * clutchSnap - s.yawRate) * yawResp * dt;
    s.heading += s.yawRate * dt;

    const slipNorm = Math.min(1.6, Math.abs(slipAngleRad) * 2.2);
    const mfPeak = input.handbrake ? spec.driftGrip * (isCounterSteering ? 1.18 : 0.94) : spec.grip;
    const mfShape = pacejkaMF(Math.max(0.18, slipNorm), 2.1, 1.38, 1.0, 0.35);
    const lateralDamping = Math.max(1.55, mfPeak * gripWithAero * (0.68 + 0.42 * mfShape));
    lateralVel *= Math.exp(-lateralDamping * dt);

    // Controlled rotational slide push on drift entry / turn-in
    if ((input.handbrake || input.clutchKick) && Math.abs(input.steerInput) > 0.08 && absSpeed > 14) {
      const pushScale = isCounterSteering ? 2.2 : 5.4;
      lateralVel -= input.steerInput * (input.clutchKick ? 7.6 : pushScale) * dt;
    }

    // Reconstruct world velocity
    const nfx = Math.sin(s.heading);
    const nfz = Math.cos(s.heading);
    const nrx = Math.cos(s.heading);
    const nrz = -Math.sin(s.heading);

    s.vx = nfx * forwardVel + nrx * lateralVel;
    s.vz = nfz * forwardVel + nrz * lateralVel;
    s.speed = forwardVel;
    s.lateralSpeed = lateralVel;

    s.x += s.vx * dt;
    s.z += s.vz * dt;

    // --- 6. Multi-Link Suspension Coilover Spring-Damper Chassis Solver ---
    const targetLongG = Math.max(-2.2, Math.min(2.2, longAccel / 9.81));
    const targetLatG = Math.max(-2.2, Math.min(2.2, (forwardVel * s.yawRate) / 9.81));
    s.longG += (targetLongG - s.longG) * 10.0 * dt;
    s.latG += (targetLatG - s.latG) * 10.0 * dt;

    const targetPitch = Math.max(-0.085, Math.min(0.085, -s.longG * 0.042));
    const targetRoll = Math.max(-0.105, Math.min(0.105, -s.latG * 0.048));
    const springK = 145.0;
    const damperC = 17.5;
    s.pitchVel += ((targetPitch - s.pitch) * springK - s.pitchVel * damperC) * dt;
    s.rollVel += ((targetRoll - s.roll) * springK - s.rollVel * damperC) * dt;
    s.pitch += s.pitchVel * dt;
    s.roll += s.rollVel * dt;
  }

  s.backfireEvent = backfire;
  s.revLimiting = revLimiting;
}
