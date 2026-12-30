export type TrackId = 'alpine' | 'coastal' | 'canyon' | 'midnight';

export type CarId = 'valkyrie' | 'stradale' | 'hyperion';

export type DifficultyId = 'rookie' | 'pro' | 'ace';

export type CameraMode = 'chase' | 'bumper' | 'hood' | 'interior';

export type PaintFinish = 'gloss' | 'metallic' | 'matte' | 'pearlescent';

export type RimStyle = 'split' | 'mesh' | 'turbofan';

export type SpoilerStyle = 'gt' | 'ducktail' | 'none';

export type WeatherMode = 'clear' | 'rain';

export type PhotoFilter = 'none' | 'noir' | 'sunset' | 'cyber';

export type IndicatorMode = 'off' | 'left' | 'right' | 'hazard';

export type GameMode = 'race' | 'pursuit' | 'traffic' | 'multiplayer';

export interface CarTuning {
  finish: PaintFinish;
  rideHeight: number;  // -0.08 to +0.06 m
  camberDeg: number;   // 0 to 10 deg negative camber
  wheelOffset: number; // 0 to 0.08 m wider stance
  rimStyle: RimStyle;
  spoilerStyle: SpoilerStyle;
  plateText: string;
  engineLv: number;    // 0..3
  turboLv: number;     // 0..3
  tiresLv: number;     // 0..3
  brakesLv: number;    // 0..3
}

export const DEFAULT_TUNING: CarTuning = {
  finish: 'metallic',
  rideHeight: 0,
  camberDeg: 2,
  wheelOffset: 0.02,
  rimStyle: 'split',
  spoilerStyle: 'gt',
  plateText: 'APEX 01',
  engineLv: 0,
  turboLv: 0,
  tiresLv: 0,
  brakesLv: 0,
};

export type GamePhase = 'menu' | 'countdown' | 'racing' | 'paused' | 'finished';

export interface PaintSwatch {
  id: string;
  name: string;
  hex: string;
  accentHex: string;
  metalness: number;
  roughness: number;
}

export interface CarSpec {
  id: CarId;
  name: string;
  category: string;
  description: string;
  topSpeedKmh: number;      // Natural top speed (before NOS)
  nosBonusKmh: number;      // Extra speed while firing NOS
  accelForce: number;       // Base acceleration m/s^2
  brakeForce: number;       // Deceleration m/s^2
  handling: number;         // Steering responsiveness
  grip: number;             // Lateral tire grip (higher = tighter cornering)
  driftGrip: number;        // Lateral grip while handbrake/drifting
  nosCapacity: number;      // Max NOS charge (seconds equivalent scale 0-100)
  nosPower: number;         // Acceleration multiplier while boosting
  nosRechargeRate: number;  // Drift/passive recharge rate
  stats: {
    speed: number;          // 0-100 display bar
    accel: number;
    handling: number;
    nitro: number;
  };
  bodyStyle: 'gt' | 'aero' | 'hyper';
  defaultPaintId: string;
}

export interface TrackSpec {
  id: TrackId;
  name: string;
  location: string;
  timeLabel: string;
  description: string;
  lengthLabel: string;
  elevationLabel: string;
  cornersLabel: string;
  roadWidth: number;
  accentColor: string;
  skyTop: string;
  skyHorizon: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  sunDirection: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  rimColor: string;
  rimIntensity: number;
  isNight: boolean;
  isWet: boolean;
  exposure: number;
  svgPath: string; // Normalized preview path for track cards
}

export interface RacerProgress {
  id: string;
  name: string;
  carId: CarId;
  color: string;
  isPlayer: boolean;
  lap: number;
  totalProgress: number; // lap + normalized spline t
  trackT: number;        // 0..1 spline position
  lateral: number;       // meters from center
  x: number;
  z: number;
  heading: number;
  speedKmh: number;
  finished: boolean;
  finishTime: number;
  bestLap: number;
}

export interface HudToast {
  id: number;
  label: string;
  detail?: string;
  tone: 'amber' | 'cyan' | 'emerald' | 'rose';
}

export interface HudSnapshot {
  phase: GamePhase;
  countdownValue: number; // 3, 2, 1, 0 ("GO")
  speedKmh: number;
  rpm: number;            // 0..1 normalized (redline ~0.9)
  gear: string;           // 'R', '1'..'6'
  turboPsi: number;       // 0..24 PSI
  turboNorm: number;      // 0..1
  nos: number;            // 0..100
  nosActive: boolean;
  boostPadActive: boolean;
  drifting: boolean;
  driftScore: number;
  slipstream: boolean;
  wrongWay: boolean;
  lap: number;
  totalLaps: number;
  position: number;
  totalRacers: number;
  raceTime: number;
  currentLapTime: number;
  bestLapTime: number | null;
  topSpeedReached: number;
  totalDriftPoints: number;
  cameraMode: CameraMode;
  muted: boolean;
  underglow: boolean;
  tireTempC?: number;
  brakeTempNorm?: number;
  aquaplane?: number;
  nearMissCount?: number;
  manualMode?: boolean;
  driftMultiplier?: number;
  weather?: WeatherMode;
  radioStation?: string;
  speedTrapBest?: number;
  rewinding?: boolean;
  indicator?: IndicatorMode;
  revLimiting?: boolean;
  photoMode?: boolean;
  photoFilter?: PhotoFilter;
  sunElevationDeg?: number;
  dayCycleActive?: boolean;
  heatLevel?: number;
  policeChasing?: boolean;
  airtime?: number;
  offroad?: boolean;
  health?: number;
  wrecked?: boolean;
  wreckTimer?: number;
  shieldActive?: boolean;
  freezeActive?: boolean;
  phaseActive?: boolean;
  magnetActive?: boolean;
  kills?: number;
  heldPower?: PowerId | null;
  coins?: number;
  driftCharge?: number;
  driftStage?: 0 | 1 | 2;
  driftHoldSec?: number;
  driftChain?: number;
  driftChainTimer?: number;
  driftChainMaxTimer?: number;
  driftBoostStage?: 0 | 1 | 2;
  gameMode?: GameMode;
  lives?: number;
  maxLives?: number;
  trafficScore?: number;
  trafficCombo?: number;
  shockwaveActive?: boolean;
  shockwaveCooldown?: number;
  ultimateCharge?: number; // 0..100 charged by Energy Crystals, drifts, stunts, hits
  crystalsCollected?: number;
  targetLock?: { x: number; y: number; dist: number; name: string } | null;
  megajumpStuntReady?: boolean;
  empDomeActive?: boolean;
  launchMeter?: number; // 0..1 countdown timing gauge (sweet spot 0.62..0.88)
  launchStalled?: boolean;
  slipstreamCharge?: number; // 0..1 over 1.5s drafting behind rival
  aerialTricksDone?: number;
  incomingAttack?: { from: string; dist: number } | null;
  roomCode?: string;
  onlineCount?: number;
  mpConnected?: boolean;
  powerCooldowns?: Record<string, number>;
  powerMaxCooldowns?: Record<string, number>;
  activePowers?: string[];
  achievement?: { id: number; title: string; subtitle: string } | null;
  toast: HudToast | null;
  minimapRacers: Array<{
    x: number;
    z: number;
    heading: number;
    color: string;
    isPlayer: boolean;
  }>;
  minimapPolice?: Array<{
    x: number;
    z: number;
    flashing: boolean;
  }>;
  finishResults: Array<{
    id: string;
    name: string;
    color: string;
    isPlayer: boolean;
    position: number;
    finishTime: number;
    bestLap: number;
    carName: string;
  }>;
  isNewBestLap: boolean;
}

export type PowerId =
  | 'cannon'
  | 'shield'
  | 'hyper'
  | 'emp'
  | 'freeze'
  | 'megajump'
  | 'magnet'
  | 'lightning'
  | 'phase'
  | 'repair'
  | 'slam'
  | 'starstorm';

export interface BestRecords {
  [trackId: string]: number; // best lap time in seconds
}

export const PAINT_SWATCHES: PaintSwatch[] = [
  { id: 'crimson', name: 'Ruby Pop', hex: '#ff1f4b', accentHex: '#fff3d6', metalness: 0.42, roughness: 0.14 },
  { id: 'cobalt', name: 'Electric Azure', hex: '#0090ff', accentHex: '#ffd84d', metalness: 0.48, roughness: 0.12 },
  { id: 'pearl', name: 'Magic Pearl', hex: '#f5f9ff', accentHex: '#00d4ff', metalness: 0.30, roughness: 0.11 },
  { id: 'amber', name: 'Sunburst Gold', hex: '#ffb800', accentHex: '#1d2b53', metalness: 0.56, roughness: 0.12 },
  { id: 'emerald', name: 'Mint Turbo', hex: '#00d68f', accentHex: '#fff1a8', metalness: 0.45, roughness: 0.13 },
  { id: 'obsidian', name: 'Cosmic Violet', hex: '#8b3dff', accentHex: '#ff52d9', metalness: 0.55, roughness: 0.15 },
];

export const CAR_SPECS: CarSpec[] = [
  {
    id: 'valkyrie',
    name: 'Huracán Evo GT',
    category: 'V10 Exotic Wedge',
    description: 'Sharp Italian V10 wedge tuned for razor turn-in, balanced mid-corner drifts, and screaming top-end.',
    topSpeedKmh: 334,
    nosBonusKmh: 58,
    accelForce: 22.8,
    brakeForce: 40,
    handling: 2.38,
    grip: 10.2,
    driftGrip: 3.1,
    nosCapacity: 100,
    nosPower: 1.58,
    nosRechargeRate: 14,
    stats: { speed: 85, accel: 86, handling: 90, nitro: 84 },
    bodyStyle: 'gt',
    defaultPaintId: 'crimson',
  },
  {
    id: 'stradale',
    name: '911 GT3 RS',
    category: 'Track Aero Weapon',
    description: 'Wide-body rear-engine precision machine with massive downforce, swan-neck wing, and instant grip.',
    topSpeedKmh: 320,
    nosBonusKmh: 54,
    accelForce: 24.4,
    brakeForce: 45,
    handling: 2.68,
    grip: 11.8,
    driftGrip: 3.4,
    nosCapacity: 100,
    nosPower: 1.54,
    nosRechargeRate: 18,
    stats: { speed: 80, accel: 93, handling: 97, nitro: 88 },
    bodyStyle: 'aero',
    defaultPaintId: 'amber',
  },
  {
    id: 'hyperion',
    name: 'Revuelto V12',
    category: 'Hybrid Hypercar',
    description: 'Aggressive scissor-door V12 flagship built for relentless nitrous surges past 385 km/h.',
    topSpeedKmh: 356,
    nosBonusKmh: 62,
    accelForce: 21.8,
    brakeForce: 37,
    handling: 2.15,
    grip: 9.0,
    driftGrip: 2.7,
    nosCapacity: 100,
    nosPower: 1.72,
    nosRechargeRate: 13,
    stats: { speed: 98, accel: 85, handling: 79, nitro: 95 },
    bodyStyle: 'hyper',
    defaultPaintId: 'cobalt',
  },
];

export const TRACK_SPECS: TrackSpec[] = [
  {
    id: 'alpine',
    name: 'Alpine Pass',
    location: 'Dolomites Highlands',
    timeLabel: 'Crisp Morning',
    description: 'Natural slate asphalt winding through pine valleys, textured alpine peaks, and cool morning haze.',
    lengthLabel: '3.2 km',
    elevationLabel: '142 m',
    cornersLabel: '11 turns',
    roadWidth: 17.5,
    accentColor: '#38bdf8',
    skyTop: '#1c5fb8',
    skyHorizon: '#a4d0f4',
    fogColor: '#98c8f0',
    fogDensity: 0.00038,
    sunColor: '#ffe7be',
    sunIntensity: 3.15,
    sunDirection: [0.54, 0.34, 0.76],
    hemiSky: '#82bfff',
    hemiGround: '#242e3e',
    hemiIntensity: 0.68,
    rimColor: '#ffdca0',
    rimIntensity: 0.32,
    isNight: false,
    isWet: false,
    exposure: 1.03,
    svgPath: 'M 22 68 C 12 52, 18 28, 36 22 C 52 16, 62 34, 74 26 C 88 18, 92 42, 82 58 C 72 72, 54 66, 46 78 C 36 88, 28 80, 22 68 Z',
  },
  {
    id: 'coastal',
    name: 'Amalfi Coast',
    location: 'Mediterranean Cliff',
    timeLabel: 'Golden Afternoon',
    description: 'Sun-baked coastal highway beside calm turquoise water, swaying palms, and warm limestone cliffs.',
    lengthLabel: '3.6 km',
    elevationLabel: '74 m',
    cornersLabel: '9 turns',
    roadWidth: 18.0,
    accentColor: '#10b981',
    skyTop: '#1870bd',
    skyHorizon: '#b2e0ef',
    fogColor: '#a2d9ec',
    fogDensity: 0.00034,
    sunColor: '#ffe6b5',
    sunIntensity: 3.2,
    sunDirection: [-0.58, 0.35, 0.73],
    hemiSky: '#82bfff',
    hemiGround: '#26303f',
    hemiIntensity: 0.68,
    rimColor: '#ffe0a3',
    rimIntensity: 0.34,
    isNight: false,
    isWet: false,
    exposure: 1.03,
    svgPath: 'M 14 55 C 14 30, 32 16, 56 18 C 80 20, 92 36, 86 58 C 80 78, 60 80, 48 68 C 36 58, 24 80, 14 55 Z',
  },
  {
    id: 'canyon',
    name: 'Red Rock Canyon',
    location: 'Desert Mesa',
    timeLabel: 'Warm Sunset',
    description: 'Layered sandstone cliffs glowing at dusk with wide sweeping hairpins and high-speed desert straights.',
    lengthLabel: '3.8 km',
    elevationLabel: '96 m',
    cornersLabel: '10 turns',
    roadWidth: 18.5,
    accentColor: '#f59e0b',
    skyTop: '#4c3473',
    skyHorizon: '#f2ab79',
    fogColor: '#eca576',
    fogDensity: 0.00042,
    sunColor: '#ffc886',
    sunIntensity: 3.15,
    sunDirection: [0.71, 0.25, -0.66],
    hemiSky: '#90aad8',
    hemiGround: '#2b242c',
    hemiIntensity: 0.64,
    rimColor: '#ffba82',
    rimIntensity: 0.36,
    isNight: false,
    isWet: false,
    exposure: 1.04,
    svgPath: 'M 18 62 C 12 40, 28 18, 48 22 C 62 24, 58 46, 76 42 C 92 38, 92 70, 74 78 C 52 86, 26 84, 18 62 Z',
  },
  {
    id: 'midnight',
    name: 'Tokyo Bay Night',
    location: 'Metro Expressway',
    timeLabel: 'Clear Twilight',
    description: 'Clear metro expressway illuminated by bright overhead lights, crisp city silhouettes, and vibrant reflections.',
    lengthLabel: '3.5 km',
    elevationLabel: '58 m',
    cornersLabel: '8 turns',
    roadWidth: 18.0,
    accentColor: '#38bdf8',
    skyTop: '#14204d',
    skyHorizon: '#48488c',
    fogColor: '#393d78',
    fogDensity: 0.00042,
    sunColor: '#c4dcff',
    sunIntensity: 2.85,
    sunDirection: [-0.4240, 0.30, 0.85],
    hemiSky: '#80acff',
    hemiGround: '#242e48',
    hemiIntensity: 1.08,
    rimColor: '#56e2ff',
    rimIntensity: 1.02,
    isNight: true,
    isWet: true,
    exposure: 1.18,
    svgPath: 'M 16 64 C 10 38, 22 18, 48 16 C 72 14, 90 28, 88 52 C 86 76, 62 84, 42 78 C 28 74, 20 76, 16 64 Z',
  },
];

export const DIFFICULTY_CONFIG: Record<DifficultyId, { label: string; aiPace: number; aiNosRate: number; rubberBand: number }> = {
  rookie: { label: 'Rookie', aiPace: 0.88, aiNosRate: 0.28, rubberBand: 0.14 },
  pro: { label: 'Pro', aiPace: 1.01, aiNosRate: 0.56, rubberBand: 0.22 },
  ace: { label: 'Ace', aiPace: 1.09, aiNosRate: 0.82, rubberBand: 0.28 },
};

export type AiPersonality = 'basher' | 'speedster' | 'tactician';

export const RIVAL_PROFILES: Array<{
  id: string;
  name: string;
  carId: CarId;
  color: string;
  accent: string;
  personality: AiPersonality;
  personalityLabel: string;
}> = [
  { id: 'rival_1', name: 'Nova Blaze', carId: 'stradale', color: '#ffb800', accent: '#fff6d6', personality: 'basher', personalityLabel: 'BASHER' },
  { id: 'rival_2', name: 'Aero Dash', carId: 'hyperion', color: '#00a8ff', accent: '#e0f7ff', personality: 'speedster', personalityLabel: 'SPEEDSTER' },
  { id: 'rival_3', name: 'Luna Spark', carId: 'valkyrie', color: '#ff36a3', accent: '#ffe6f5', personality: 'tactician', personalityLabel: 'TACTICIAN' },
];
