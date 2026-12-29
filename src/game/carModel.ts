import * as THREE from 'three';
import { CarSpec, IndicatorMode, PaintFinish, RimStyle, SpoilerStyle } from './types';
import { createBrakeRotorTexture, createContactShadowTexture, createOrganicSurfaceTextures, createTireTreadTexture } from './textures';

export interface BuiltCar {
  group: THREE.Group;        // Root positioned at ground contact (x, y, z)
  bodyTilt: THREE.Group;     // Inner group that pitches/rolls on acceleration & cornering
  paintMaterials: THREE.MeshPhysicalMaterial[];
  brakeLightMat: THREE.MeshStandardMaterial;
  tailBarMat: THREE.MeshStandardMaterial;
  headlightSpots: THREE.SpotLight[];
  underglowMesh: THREE.Mesh;
  wheelMeshes: THREE.Object3D[];       // Rotating wheels
  frontWheelPivots: THREE.Object3D[];  // Steering pivots
  steeringWheel: THREE.Object3D;       // Cockpit interior steering wheel
  flameCones: THREE.Mesh[];            // Twin/quad NOS exhaust flames
  brakeDiscMats: THREE.MeshStandardMaterial[];
  envMaterials: Array<THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial>;
  setPaint: (hex: string, metalness?: number, roughness?: number) => void;
  setPaintFinish: (finish: PaintFinish) => void;
  setStance: (rideHeight: number, camberDeg: number, wheelOffset: number) => void;
  setAeroAndRim: (spoiler: SpoilerStyle, rim: RimStyle) => void;
  setPlateText: (text: string) => void;
  setReversing: (active: boolean) => void;
  setIndicators: (mode: IndicatorMode, blinkOn: boolean) => void;
  setUnderglow: (enabled: boolean, colorHex?: string) => void;
  setBraking: (active: boolean) => void;
  setBrakeTemp: (norm: number) => void;
  setFlameIntensity: (intensity: number, isBoostPad?: boolean) => void;
  setShieldActive: (active: boolean, time?: number) => void;
  setShockwaveActive: (active: boolean, time?: number) => void;
  setGhostMode: (active: boolean) => void;
  setDamageState: (damageNorm: number) => void;
  setGroundShadowHeight: (heightAboveGround: number) => void;
  flashCannons: () => void;
  dispose: () => void;
}

const sharedShadowTex = createContactShadowTexture();
const sharedFlakeTex = createOrganicSurfaceTextures('flake', '#ffffff', 4, 3, 3);
const sharedCarbonTex = createOrganicSurfaceTextures('carbon', '#222630', 4, 4, 4);
const sharedRubberTex = createOrganicSurfaceTextures('rubber', '#171a20', 4, 2, 2);
const sharedAlloyTex = createOrganicSurfaceTextures('metal', '#d0d8e2', 4, 2, 2);
const sharedTireTreadTex = createTireTreadTexture(4);
const sharedRotorTex = createBrakeRotorTexture(4);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates a smooth, high-poly parametric lofted supercar lower body shell
 * with hourglass coke-bottle flanks, raised front/rear fender haunches,
 * sculpted hood creases, and circular wheel-arch cutouts around wz = ±1.32.
 *
 * Outward normal verification:
 *   i runs rear(-halfLen) -> front(+halfLen) (+Z)
 *   j runs CCW around perimeter in XY (+X -> +Y -> -X -> -Y -> +X)
 *   quad (a=i,j; b=i,j+1; c=i+1,j; d=i+1,j+1) -> (a, b, c, b, d, c)
 *   cross(b-a, c-a) = (+Y) x (+Z) = +X (outward on right flank).
 */
function buildSculptedBodyGeometry(
  style: CarSpec['bodyStyle'],
  length: number,
  width: number,
  wheelZ: number,
  tireRadius: number,
): THREE.BufferGeometry {
  const halfLen = length / 2;
  const halfW = width / 2;
  const Nz = 56;
  const Nt = 36; // perimeter segments around cross-section

  // Envelope curves along normalized z in [-1 (rear), +1 (front)]
  const getPlanHalfWidth = (u: number): number => {
    const noseTaper = 1 - smoothstep(0.55, 1.0, u) * 0.28;
    const rearTaper = 1 - smoothstep(-0.62, -1.0, u) * 0.14;
    // Coke-bottle pinch at doors
    const waist = 1 - Math.exp(-Math.pow((u - 0.02) / 0.34, 2)) * 0.095;
    // Muscular front fender swell over front axle
    const frontZ = wheelZ / halfLen;
    const rearZ = -wheelZ / halfLen;
    const frontFlare = Math.exp(-Math.pow((u - frontZ) / 0.22, 2)) * 0.06;
    const rearFlare = Math.exp(-Math.pow((u - rearZ) / 0.26, 2)) * (style === 'hyper' ? 0.11 : 0.085);
    return halfW * noseTaper * rearTaper * waist * (1 + frontFlare + rearFlare);
  };

  // Shoulder/deck height along centerline (lower beltline ahead of cockpit & sculpted rear deck)
  const getShoulderHeight = (u: number, absXNorm: number): number => {
    const rearDeck = style === 'hyper' ? 0.88 : 0.92;
    const midDip = -Math.exp(-Math.pow((u - 0.05) / 0.36, 2)) * 0.06;
    const frontDrop = smoothstep(0.18, 0.96, u);
    const baseDeck = rearDeck * (1 - frontDrop * 0.56) + midDip;
    // Front tip tapers sharply down to splitter lip
    const noseDrop = smoothstep(0.84, 1.0, u) * 0.16;
    // Rear tail drops gently toward diffuser fascia
    const tailDrop = smoothstep(-0.84, -1.0, u) * 0.08;

    // Raised fender crests over front and rear wheels
    const frontZ = wheelZ / halfLen;
    const rearZ = -wheelZ / halfLen;
    const fCrest = Math.exp(-Math.pow((u - frontZ) / 0.22, 2)) * Math.pow(absXNorm, 1.6) * 0.15;
    const rCrest = Math.exp(-Math.pow((u - rearZ) / 0.28, 2)) * Math.pow(absXNorm, 1.4) * 0.18;

    // Subtle recessed aero hood channel on front
    const hoodScoop = smoothstep(0.32, 0.58, u) * (1 - smoothstep(0.82, 0.98, u))
      * Math.exp(-Math.pow(absXNorm / 0.48, 2)) * 0.055;

    // Slightly raised rear engine buttresses flanking glass bay
    const buttress = smoothstep(-0.82, -0.58, u) * (1 - smoothstep(-0.18, -0.02, u))
      * smoothstep(0.34, 0.62, absXNorm) * (1 - smoothstep(0.82, 1.0, absXNorm)) * 0.14;

    return Math.max(0.28, baseDeck - noseDrop - tailDrop + fCrest + rCrest - hoodScoop + buttress);
  };

  const getArchFloorLift = (z: number, absXNorm: number): number => {
    if (absXNorm < 0.58) return 0;
    const sideWeight = smoothstep(0.58, 0.88, absXNorm);
    const archR = tireRadius + 0.068; // crisp clearance around 0.36m tire
    let lift = 0;
    for (const wz of [wheelZ, -wheelZ]) {
      const dz = z - wz;
      if (Math.abs(dz) < archR) {
        const archY = tireRadius + Math.sqrt(Math.max(0, archR * archR - dz * dz));
        lift = Math.max(lift, (archY - 0.20) * sideWeight);
      }
    }
    return lift;
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= Nz; i++) {
    const v = i / Nz;
    const u = v * 2 - 1; // -1 rear, +1 front
    const z = u * halfLen;
    const localW = getPlanHalfWidth(u);
    // Coke-bottle side door undercut scoop depth
    const sideScallop = Math.exp(-Math.pow((u + 0.08) / 0.32, 2)) * 0.095;
    // Bevel rounding at very nose and tail
    const capRound = Math.max(
      smoothstep(0.92, 1.0, u),
      smoothstep(-0.92, -1.0, u),
    );
    const baseFloor = 0.20 + capRound * 0.06;

    for (let j = 0; j <= Nt; j++) {
      const s = j / Nt;
      const theta = s * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      // Squircle cross-section for taut automotive sheet-metal curvature
      const signX = cosT >= 0 ? 1 : -1;
      const signY = sinT >= 0 ? 1 : -1;
      const sx = signX * Math.pow(Math.abs(cosT), 0.72);
      const absX = Math.abs(sx);

      // Taper upper deck shoulders inward slightly (tumblehome)
      const upperTumble = sinT > 0 ? 1 - Math.pow(sinT, 1.8) * 0.06 : 1;
      // Carve subtle lower door scallop along flanks
      const flankMask = Math.exp(-Math.pow((sinT + 0.12) / 0.48, 2));
      let x = sx * localW * upperTumble;
      x -= signX * sideScallop * flankMask * absX;

      let y: number;
      const deckY = getShoulderHeight(u, absX);
      const archLift = getArchFloorLift(z, absX);

      if (sinT >= 0) {
        // Upper crown & fender shoulders
        const crownBlend = Math.pow(sinT, 0.58);
        const midLine = (baseFloor + deckY) * 0.5 + archLift * 0.35;
        y = midLine + (deckY - midLine) * crownBlend;
        // Smooth cockpit tub recess in upper center deck so interior sits cleanly inside
        const cockpitMask = smoothstep(-0.22, -0.05, u) * (1 - smoothstep(0.32, 0.46, u))
          * (1 - smoothstep(0.45, 0.68, absX));
        y -= cockpitMask * 0.18 * smoothstep(0.55, 0.95, sinT);
      } else {
        // Lower flank curving cleanly under rocker & wheel arch cutouts
        const lowBlend = Math.pow(Math.abs(sinT), 0.52);
        const midLine = (baseFloor + deckY) * 0.5 + archLift * 0.35;
        const bottomY = baseFloor + archLift * 0.96;
        y = midLine - (midLine - bottomY) * lowBlend * (0.95 + 0.05 * signY);
      }

      // Pinch nose & tail tips smoothly shut
      if (i === 0 || i === Nz) {
        const endScale = 0.86;
        x *= endScale;
        y = 0.50 + (y - 0.50) * 0.65;
      }

      positions.push(x, y, z);
      uvs.push(s * 2.5, v * 2.5);
    }
  }

  const stride = Nt + 1;
  for (let i = 0; i < Nz; i++) {
    for (let j = 0; j < Nt; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = (i + 1) * stride + j;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  // Rear fascia cap (outward normal -Z)
  const rearCenterIdx = positions.length / 3;
  positions.push(0, 0.52, -halfLen - 0.01);
  uvs.push(0.5, 0.5);
  for (let j = 0; j < Nt; j++) {
    indices.push(rearCenterIdx, j + 1, j);
  }

  // Front nose fascia cap (outward normal +Z)
  const frontStart = Nz * stride;
  const frontCenterIdx = positions.length / 3;
  positions.push(0, 0.34, halfLen + 0.01);
  uvs.push(0.5, 0.5);
  for (let j = 0; j < Nt; j++) {
    indices.push(frontCenterIdx, frontStart + j, frontStart + j + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Smooth curved teardrop glass greenhouse canopy matching A-pillars & roof rake */
function buildCanopyGlassGeometry(
  width: number,
  style: CarSpec['bodyStyle'],
): THREE.BufferGeometry {
  const Nz = 26;
  const Nx = 20;
  const zBack = style === 'hyper' ? -0.95 : -0.82;
  const zFront = 1.18;
  const roofPeak = style === 'hyper' ? 1.24 : style === 'aero' ? 1.29 : 1.31;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= Nz; i++) {
    const v = i / Nz;
    const z = THREE.MathUtils.lerp(zBack, zFront, v);
    // Smooth canopy width tapering sharply toward windshield base & rear pinch
    const wProfile = width * (0.405 - Math.pow((v - 0.42) * 1.18, 2) * 0.14);
    // Teardrop roofline arch
    const hBase = THREE.MathUtils.lerp(0.95, 0.72, v);
    const arch = Math.sin(Math.pow(v, 0.82) * Math.PI);
    const centerTop = hBase + (roofPeak - hBase) * Math.pow(arch, 0.58);

    for (let j = 0; j <= Nx; j++) {
      const u = j / Nx; // 0 left (-X), 1 right (+X)
      const sx = u * 2 - 1;
      // Smooth curved cross-section dome
      const dome = Math.sqrt(Math.max(0, 1 - sx * sx * 0.92));
      const x = sx * wProfile;
      const y = hBase + (centerTop - hBase) * Math.pow(dome, 0.75);
      positions.push(x, y, z);
      uvs.push(u, v);
    }
  }

  const stride = Nx + 1;
  // i increases +Z, j increases +X => cross(b-a, c-a) = (+X) x (+Z) = -Y, so flip to (a, c, b, b, c, d) for +Y outward!
  for (let i = 0; i < Nz; i++) {
    for (let j = 0; j < Nx; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = (i + 1) * stride + j;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Airfoil cambered wing profile extruded cleanly across the rear GT wing span */
function buildAirfoilWingGeometry(span: number, chord: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(chord * 0.5, 0.02); // leading edge
  shape.bezierCurveTo(chord * 0.25, -thickness * 0.95, -chord * 0.15, -thickness * 0.55, -chord * 0.5, thickness * 0.7);
  shape.lineTo(-chord * 0.5, thickness * 0.95);
  shape.bezierCurveTo(-chord * 0.12, thickness * 0.1, chord * 0.28, thickness * 0.45, chord * 0.5, 0.02);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: span,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 16,
  });
  geo.translate(0, 0, -span / 2);
  // Orient span along X, chord along Z (+Z leading edge)
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** High-poly radial tire profile with curved sidewalls, rim guard, and tread crown */
function buildRadialTireGeometry(outerR: number, innerR: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(innerR, -hw + 0.025),
    new THREE.Vector2(innerR + 0.02, -hw + 0.005),
    new THREE.Vector2((innerR + outerR) * 0.5, -hw - 0.006), // sidewall bulge
    new THREE.Vector2(outerR - 0.03, -hw + 0.004),
    new THREE.Vector2(outerR - 0.005, -hw + 0.035),
    new THREE.Vector2(outerR, -hw + 0.065),
    // Slight rain groove channels on tread crown
    new THREE.Vector2(outerR, -0.055),
    new THREE.Vector2(outerR - 0.008, -0.048),
    new THREE.Vector2(outerR - 0.008, -0.034),
    new THREE.Vector2(outerR, -0.027),
    new THREE.Vector2(outerR, 0.027),
    new THREE.Vector2(outerR - 0.008, 0.034),
    new THREE.Vector2(outerR - 0.008, 0.048),
    new THREE.Vector2(outerR, 0.055),
    new THREE.Vector2(outerR, hw - 0.065),
    new THREE.Vector2(outerR - 0.005, hw - 0.035),
    new THREE.Vector2(outerR - 0.03, hw - 0.004),
    new THREE.Vector2((innerR + outerR) * 0.5, hw + 0.006),
    new THREE.Vector2(innerR + 0.02, hw - 0.005),
    new THREE.Vector2(innerR, hw - 0.025),
  ];
  const geo = new THREE.LatheGeometry(pts, 32);
  // Rotate lathe axis Y -> X so tire rolls along Z!
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Deep-dish forged rim barrel profile */
function buildRimBarrelGeometry(outerR: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(outerR - 0.032, -hw + 0.02),
    new THREE.Vector2(outerR, -hw + 0.015),
    new THREE.Vector2(outerR, -hw + 0.04),
    new THREE.Vector2(outerR - 0.022, -hw + 0.048),
    new THREE.Vector2(outerR - 0.022, hw - 0.048),
    new THREE.Vector2(outerR, hw - 0.04),
    new THREE.Vector2(outerR, hw - 0.015),
    new THREE.Vector2(outerR - 0.032, hw - 0.02),
  ];
  const geo = new THREE.LatheGeometry(pts, 28);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/** Double-walled hollow titanium exhaust pipe tip */
function buildExhaustTipGeometry(radius: number, length: number): THREE.BufferGeometry {
  const hl = length * 0.5;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(radius * 0.78, -hl),
    new THREE.Vector2(radius * 0.78, hl - 0.015),
    new THREE.Vector2(radius * 0.90, hl),
    new THREE.Vector2(radius, hl - 0.012),
    new THREE.Vector2(radius, -hl),
  ];
  const geo = new THREE.LatheGeometry(pts, 20);
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function buildSupercar(
  spec: CarSpec,
  paintHex: string,
  accentHex = '#14171f',
  isPlayer = false,
  isNight = false
): BuiltCar {
  const group = new THREE.Group();
  const bodyTilt = new THREE.Group();
  group.add(bodyTilt);

  const disposables: Array<{ dispose: () => void }> = [];

  // AAA glossy metallic automotive paint with crisp polyurethane clear coat
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(paintHex),
    normalMap: sharedFlakeTex.normalMap,
    normalScale: new THREE.Vector2(0.06, 0.06),
    metalness: 0.8,
    roughness: 0.2,
    ior: 1.52,
    reflectivity: 1.0,
    specularIntensity: 1.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
    clearcoatNormalMap: sharedFlakeTex.normalMap,
    clearcoatNormalScale: new THREE.Vector2(0.015, 0.015),
    envMapIntensity: 2.35,
  });
  paintMat.customProgramCacheKey = () => 'car_flake_clearcoat_v4';
  paintMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFlakeLocalPos;\nvarying vec3 vFlakeWorldNorm;\nvarying vec3 vFlakeViewDir;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vFlakeLocalPos = position;
vec4 flakeWorldPos = modelMatrix * vec4(position, 1.0);
vFlakeWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
vFlakeViewDir = normalize(cameraPosition - flakeWorldPos.xyz);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFlakeLocalPos;
varying vec3 vFlakeWorldNorm;
varying vec3 vFlakeViewDir;
float flakeHash(vec3 p) {
  p = fract(p * vec3(443.897, 441.423, 437.195));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// Multi-scale metallic micro-flake sparkle + angle-dependent Schlick Fresnel floppy metallic shift
float flk = flakeHash(floor(vFlakeLocalPos * 205.0));
float flkFine = flakeHash(floor(vFlakeLocalPos * 420.0) + 11.7);
float ndotv = clamp(dot(normalize(vFlakeWorldNorm), normalize(vFlakeViewDir)), 0.0, 1.0);
float fres = pow(1.0 - ndotv, 3.2);
// Deepens straight-on metallic face tone and shifts grazing curves brighter like automotive tri-coat
diffuseColor.rgb *= mix(0.84, 1.24, fres) * (0.93 + flk * 0.14);
diffuseColor.rgb += vec3(0.14, 0.14, 0.18) * pow(flkFine, 14.0) * (0.4 + fres * 0.9);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float flkRough = flakeHash(floor(vFlakeLocalPos * 230.0) + 7.3);
roughnessFactor = clamp(roughnessFactor * (0.82 + flkRough * 0.24), 0.10, 0.90);`
      );
  };

  // Clear-coated woven carbon fiber aero trim (gloss resin over twill weave)
  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(accentHex).lerp(new THREE.Color('#ffffff'), 0.45),
    map: sharedCarbonTex.map,
    roughnessMap: sharedCarbonTex.roughnessMap,
    normalMap: sharedCarbonTex.normalMap,
    normalScale: new THREE.Vector2(0.40, 0.40),
    metalness: 0.34,
    roughness: 1.0,
    ior: 1.52,
    reflectivity: 0.9,
    clearcoat: 0.95,
    clearcoatRoughness: 0.048,
    envMapIntensity: 1.65,
  });

  // Pebbled matte rubber diffuser / grille vents / wipers
  const matteBlackMat = new THREE.MeshStandardMaterial({
    map: sharedRubberTex.map,
    roughnessMap: sharedRubberTex.roughnessMap,
    bumpMap: sharedRubberTex.bumpMap,
    bumpScale: 0.022,
    metalness: 0.08,
    roughness: 1.0,
  });

  // High-anisotropy grooved racing radial tire rubber with diagonal rain sipes
  const tireTreadMat = new THREE.MeshStandardMaterial({
    map: sharedTireTreadTex.map,
    roughnessMap: sharedTireTreadTex.roughnessMap,
    normalMap: sharedTireTreadTex.normalMap,
    normalScale: new THREE.Vector2(1.05, 1.05),
    metalness: 0.06,
    roughness: 1.0,
  });

  // Dark Alcantara cockpit interior
  const alcantaraMat = new THREE.MeshStandardMaterial({
    color: '#11151d',
    roughness: 0.94,
    metalness: 0.04,
  });

  // Real translucent physical automotive canopy glass revealing cockpit & engine bay
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#0d1b2d',
    metalness: 0.08,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    envMapIntensity: 2.35,
    transparent: true,
    opacity: 0.54,
    ior: 1.54,
    reflectivity: 1.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  // Clear polycarbonate outer headlamp lens covers
  const lensGlassMat = new THREE.MeshPhysicalMaterial({
    color: '#dceeff',
    metalness: 0.05,
    roughness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.36,
    envMapIntensity: 2.2,
    depthWrite: false,
  });

  // Brushed forged alloy wheels, exhaust titanium & mirror glass
  const alloyMat = new THREE.MeshStandardMaterial({
    map: sharedAlloyTex.map,
    roughnessMap: sharedAlloyTex.roughnessMap,
    bumpMap: sharedAlloyTex.bumpMap,
    bumpScale: 0.012,
    metalness: 0.96,
    roughness: 0.56,
    envMapIntensity: 2.15,
  });

  const darkAlloyMat = new THREE.MeshStandardMaterial({
    color: '#262b35',
    map: sharedAlloyTex.map,
    roughnessMap: sharedAlloyTex.roughnessMap,
    metalness: 0.85,
    roughness: 0.55,
    envMapIntensity: 1.2,
  });

  const mirrorGlassMat = new THREE.MeshStandardMaterial({
    color: '#dce6f2',
    metalness: 1.0,
    roughness: 0.04,
    envMapIntensity: 2.0,
  });

  const accentStitchMat = new THREE.MeshPhysicalMaterial({
    color: spec.bodyStyle === 'aero' ? '#f59e0b' : spec.bodyStyle === 'hyper' ? '#06b6d4' : '#dc2626',
    roughnessMap: sharedFlakeTex.roughnessMap,
    metalness: 0.36,
    roughness: 1.0,
    clearcoat: 0.9,
    clearcoatRoughness: 0.07,
  });

  const brakeDiscMat = new THREE.MeshStandardMaterial({
    map: sharedRotorTex.map,
    roughnessMap: sharedRotorTex.roughnessMap,
    normalMap: sharedRotorTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    color: '#c8d2de',
    emissive: '#ff4400',
    emissiveIntensity: 0,
    metalness: 0.92,
    roughness: 0.24,
    envMapIntensity: 1.7,
  });

  const archWellMat = new THREE.MeshStandardMaterial({
    color: '#06080b',
    roughness: 0.97,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  const goldEngineMat = new THREE.MeshStandardMaterial({
    color: '#d4a64a',
    metalness: 0.88,
    roughness: 0.28,
  });

  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: '#e0f2fe',
    emissiveIntensity: 3.1,
    roughness: 0.08,
    metalness: 0.2,
  });
  const drlMat = new THREE.MeshStandardMaterial({
    color: '#dbeafe',
    emissive: '#7dd3fc',
    emissiveIntensity: 2.1,
    roughness: 0.12,
    metalness: 0.1,
  });
  const tailBarMat = new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#dc2626',
    emissiveIntensity: 1.25,
    roughness: 0.14,
    metalness: 0.15,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: '#7f1d1d',
    emissive: '#ff1e1e',
    emissiveIntensity: 0.95,
    roughness: 0.12,
    metalness: 0.12,
  });
  const dashScreenMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
  const rainLightMat = new THREE.MeshBasicMaterial({ color: '#dc2626' });

  disposables.push(
    paintMat, carbonMat, matteBlackMat, tireTreadMat, alcantaraMat, glassMat, lensGlassMat,
    alloyMat, darkAlloyMat, mirrorGlassMat, accentStitchMat, brakeDiscMat,
    archWellMat, goldEngineMat, headlightMat, drlMat, tailBarMat, brakeLightMat,
    dashScreenMat, rainLightMat,
  );

  // Dimensions vary subtly per car silhouette
  const length = spec.bodyStyle === 'hyper' ? 4.84 : spec.bodyStyle === 'aero' ? 4.48 : 4.62;
  const width = spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
  const halfLen = length / 2;
  const wheelZ = 1.32;
  const tireRadius = 0.36;
  const tireWidth = 0.33;

  // --- 1. High-Poly Sculpted Lofted Bodywork with Wheel-Arch Cutouts ---
  const bodyGeo = buildSculptedBodyGeometry(spec.bodyStyle, length, width, wheelZ, tireRadius);
  disposables.push(bodyGeo);
  const chassis = new THREE.Mesh(bodyGeo, paintMat);
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  bodyTilt.add(chassis);

  // Subtle recessed door-seam accent grooves on flanks
  const seamGeo = new THREE.BoxGeometry(0.014, 0.34, 0.012);
  for (const s of [-1, 1]) {
    for (const sz of [0.76, -0.58]) {
      const seam = new THREE.Mesh(seamGeo, matteBlackMat);
      seam.position.set(s * (width * 0.445), 0.56, sz);
      bodyTilt.add(seam);
    }
    // Flush aero door handle pocket
    const handleGeo = new THREE.BoxGeometry(0.025, 0.032, 0.18);
    const handle = new THREE.Mesh(handleGeo, carbonMat);
    handle.position.set(s * (width * 0.448), 0.68, -0.26);
    disposables.push(handleGeo);
    bodyTilt.add(handle);
  }
  disposables.push(seamGeo);

  // --- 2. Curved Front Splitter, Dive-Plane Canards, Intake Grille, Side Skirts & Diffuser ---
  const splitterShape = new THREE.Shape();
  splitterShape.moveTo(-(width * 0.49), -0.30);
  splitterShape.lineTo(width * 0.49, -0.30);
  splitterShape.quadraticCurveTo(width * 0.48, 0.30, width * 0.30, 0.44);
  splitterShape.quadraticCurveTo(0, 0.50, -width * 0.30, 0.44);
  splitterShape.quadraticCurveTo(-width * 0.48, 0.30, -width * 0.49, -0.30);
  const splitterGeo = new THREE.ExtrudeGeometry(splitterShape, {
    depth: 0.048,
    bevelEnabled: true,
    bevelThickness: 0.01,
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 16,
  });
  splitterGeo.rotateX(Math.PI / 2);
  const splitter = new THREE.Mesh(splitterGeo, carbonMat);
  splitter.position.set(0, 0.22, halfLen - 0.34);
  splitter.castShadow = true;
  bodyTilt.add(splitter);

  // Recessed front radiator grille opening with horizontal louvers
  const grilleGeo = new THREE.BoxGeometry(width * 0.56, 0.18, 0.14);
  const grille = new THREE.Mesh(grilleGeo, archWellMat);
  grille.position.set(0, 0.30, halfLen - 0.18);
  bodyTilt.add(grille);
  const louverGeo = new THREE.BoxGeometry(width * 0.54, 0.014, 0.10);
  for (let li = 0; li < 3; li++) {
    const lv = new THREE.Mesh(louverGeo, carbonMat);
    lv.position.set(0, 0.245 + li * 0.052, halfLen - 0.14);
    bodyTilt.add(lv);
  }

  // Front fender aero canards / splitter winglets
  const canardGeo = new THREE.BoxGeometry(0.14, 0.018, 0.28);
  const skirtGeo = new THREE.BoxGeometry(0.15, 0.075, length * 0.46);
  const skirtFinGeo = new THREE.BoxGeometry(0.035, 0.19, 0.26);
  const intakeGeo = new THREE.BoxGeometry(0.18, 0.30, 0.68);

  for (const s of [-1, 1]) {
    const winglet = new THREE.Mesh(skirtFinGeo, carbonMat);
    winglet.position.set(s * (width * 0.49), 0.29, halfLen - 0.36);
    winglet.rotation.z = s * -0.15;
    bodyTilt.add(winglet);

    const canard = new THREE.Mesh(canardGeo, carbonMat);
    canard.position.set(s * (width * 0.445), 0.41, halfLen - 0.36);
    canard.rotation.set(0.14, s * -0.25, s * 0.12);
    bodyTilt.add(canard);

    const skirt = new THREE.Mesh(skirtGeo, carbonMat);
    skirt.position.set(s * (width * 0.48), 0.225, 0.0);
    skirt.castShadow = true;
    bodyTilt.add(skirt);

    const rearSkirtFin = new THREE.Mesh(skirtFinGeo, carbonMat);
    rearSkirtFin.position.set(s * (width * 0.51), 0.30, -0.78);
    bodyTilt.add(rearSkirtFin);

    // Sculpted side engine-cooling intake pocket
    const intake = new THREE.Mesh(intakeGeo, archWellMat);
    intake.position.set(s * (width * 0.445), 0.60, -0.60);
    intake.rotation.y = s * 0.08;
    bodyTilt.add(intake);

    // Horizontal intake splitter vane
    const vaneGeo = new THREE.BoxGeometry(0.14, 0.02, 0.58);
    const vane = new THREE.Mesh(vaneGeo, carbonMat);
    vane.position.set(s * (width * 0.47), 0.60, -0.58);
    disposables.push(vaneGeo);
    bodyTilt.add(vane);
  }

  // Sculpted rear diffuser fascia & 6 curved venturi strakes
  const rearFasciaGeo = new THREE.BoxGeometry(width * 0.84, 0.26, 0.22);
  const rearFascia = new THREE.Mesh(rearFasciaGeo, archWellMat);
  rearFascia.position.set(0, 0.59, -halfLen + 0.08);
  bodyTilt.add(rearFascia);

  const diffGeo = new THREE.BoxGeometry(width - 0.28, 0.26, 0.56);
  const diffuser = new THREE.Mesh(diffGeo, matteBlackMat);
  diffuser.position.set(0, 0.28, -halfLen + 0.22);
  bodyTilt.add(diffuser);

  const finGeo = new THREE.BoxGeometry(0.032, 0.22, 0.46);
  for (const fi of [-0.66, -0.40, -0.14, 0.14, 0.40, 0.66]) {
    const fin = new THREE.Mesh(finGeo, carbonMat);
    fin.position.set(fi, 0.25, -halfLen + 0.14);
    fin.rotation.x = 0.08;
    bodyTilt.add(fin);
  }

  // F1 center low rain/brake strobe strip
  const rainLightGeo = new THREE.BoxGeometry(0.12, 0.08, 0.04);
  const rainLight = new THREE.Mesh(rainLightGeo, rainLightMat);
  rainLight.position.set(0, 0.27, -halfLen - 0.01);
  bodyTilt.add(rainLight);

  disposables.push(
    splitterGeo, grilleGeo, louverGeo, canardGeo, skirtGeo,
    skirtFinGeo, intakeGeo, rearFasciaGeo, diffGeo, finGeo, rainLightGeo,
  );

  // --- 3. Deep Recessed Wheel-Well Arch Liners ---
  const archLinerGeo = new THREE.CylinderGeometry(0.422, 0.422, 0.40, 24, 1, true, 0, Math.PI);
  archLinerGeo.rotateZ(Math.PI / 2);
  const archBackGeo = new THREE.CircleGeometry(0.422, 24, 0, Math.PI);
  archBackGeo.rotateY(Math.PI / 2);

  for (const s of [-1, 1]) {
    for (const wz of [wheelZ, -wheelZ]) {
      const liner = new THREE.Mesh(archLinerGeo, archWellMat);
      liner.position.set(s * (width * 0.445), tireRadius, wz);
      bodyTilt.add(liner);

      const back = new THREE.Mesh(archBackGeo, archWellMat);
      back.position.set(s * (width * 0.26), tireRadius, wz);
      bodyTilt.add(back);
    }
  }
  disposables.push(archLinerGeo, archBackGeo);

  // --- 4. Detailed Cockpit Interior (Visible Through Translucent Glass!) ---
  const tubGeo = new THREE.BoxGeometry(width - 0.62, 0.18, 1.32);
  const tub = new THREE.Mesh(tubGeo, alcantaraMat);
  tub.position.set(0, 0.50, 0.10);
  bodyTilt.add(tub);

  const consoleGeo = new THREE.BoxGeometry(0.24, 0.28, 1.15);
  const consoleMesh = new THREE.Mesh(consoleGeo, carbonMat);
  consoleMesh.position.set(0, 0.64, 0.14);
  bodyTilt.add(consoleMesh);

  // Twin bolstered racing bucket seats
  const seatBackGeo = new THREE.BoxGeometry(0.42, 0.54, 0.12);
  const headrestGeo = new THREE.BoxGeometry(0.24, 0.18, 0.11);
  const stripeGeo = new THREE.BoxGeometry(0.06, 0.48, 0.015);
  for (const s of [-0.36, 0.36]) {
    const seat = new THREE.Mesh(seatBackGeo, alcantaraMat);
    seat.position.set(s, 0.78, -0.22);
    seat.rotation.x = -0.24;
    const hr = new THREE.Mesh(headrestGeo, alcantaraMat);
    hr.position.set(s, 1.07, -0.29);
    const stripe = new THREE.Mesh(stripeGeo, accentStitchMat);
    stripe.position.set(s, 0.80, -0.155);
    stripe.rotation.x = -0.24;
    bodyTilt.add(seat, hr, stripe);
  }

  // Dashboard cowl, digital gauge cluster & flat-bottom steering wheel
  const dashGeo = new THREE.BoxGeometry(width - 0.68, 0.24, 0.46);
  const dash = new THREE.Mesh(dashGeo, alcantaraMat);
  dash.position.set(0, 0.80, 0.62);
  bodyTilt.add(dash);

  const clusterGeo = new THREE.PlaneGeometry(0.32, 0.10);
  const cluster = new THREE.Mesh(clusterGeo, dashScreenMat);
  cluster.position.set(0.36, 0.86, 0.42);
  cluster.rotation.x = -0.35;
  cluster.rotation.y = Math.PI;
  bodyTilt.add(cluster);

  const steerWheelGroup = new THREE.Group();
  steerWheelGroup.position.set(0.36, 0.84, 0.32);
  steerWheelGroup.rotation.x = -0.38;
  const wheelRimGeo = new THREE.TorusGeometry(0.14, 0.018, 10, 24);
  const steerWheelRim = new THREE.Mesh(wheelRimGeo, carbonMat);
  const steerSpokeGeo = new THREE.BoxGeometry(0.26, 0.022, 0.018);
  const steerSpoke = new THREE.Mesh(steerSpokeGeo, darkAlloyMat);
  const steerTopMarkGeo = new THREE.BoxGeometry(0.024, 0.038, 0.028);
  const steerTopMark = new THREE.Mesh(steerTopMarkGeo, accentStitchMat);
  steerTopMark.position.set(0, 0.14, 0);
  steerWheelGroup.add(steerWheelRim, steerSpoke, steerTopMark);
  bodyTilt.add(steerWheelGroup);
  disposables.push(steerSpokeGeo, steerTopMarkGeo);

  // Mid-mounted V10/V12 engine bay visible through rear glass louvre!
  const blockGeo = new THREE.BoxGeometry(0.62, 0.22, 0.88);
  const engineBlock = new THREE.Mesh(blockGeo, darkAlloyMat);
  engineBlock.position.set(0, 0.76, -1.16);
  bodyTilt.add(engineBlock);
  const valveGeo = new THREE.BoxGeometry(0.16, 0.10, 0.78);
  for (const s of [-0.21, 0.21]) {
    const valve = new THREE.Mesh(valveGeo, accentStitchMat);
    valve.position.set(s, 0.90, -1.16);
    valve.rotation.z = s > 0 ? -0.38 : 0.38;
    bodyTilt.add(valve);
  }
  const intakePlenumGeo = new THREE.BoxGeometry(0.24, 0.08, 0.74);
  const plenum = new THREE.Mesh(intakePlenumGeo, goldEngineMat);
  plenum.position.set(0, 0.92, -1.14);
  bodyTilt.add(plenum);

  disposables.push(
    tubGeo, consoleGeo, seatBackGeo, headrestGeo, stripeGeo, dashGeo,
    clusterGeo, wheelRimGeo, blockGeo, valveGeo, intakePlenumGeo,
  );

  // --- 5. Translucent Curved Glass Greenhouse, Roof Cap, Pillars & Engine Louvre ---
  const canopyGeo = buildCanopyGlassGeometry(width, spec.bodyStyle);
  const canopy = new THREE.Mesh(canopyGeo, glassMat);
  canopy.renderOrder = 3;
  bodyTilt.add(canopy);

  // Sculpted carbon roof panel & subtle A-pillar frames
  const roofPeak = spec.bodyStyle === 'hyper' ? 1.245 : spec.bodyStyle === 'aero' ? 1.295 : 1.315;
  const roofGeo = new THREE.BoxGeometry(width * 0.50, 0.055, 0.92);
  const roof = new THREE.Mesh(roofGeo, carbonMat);
  roof.position.set(0, roofPeak - 0.015, -0.02);
  roof.castShadow = true;
  bodyTilt.add(roof);

  // Slim sculpted A-pillars
  const aPillarGeo = new THREE.CylinderGeometry(0.026, 0.032, 0.98, 10);
  for (const s of [-1, 1]) {
    const pillar = new THREE.Mesh(aPillarGeo, carbonMat);
    pillar.position.set(s * (width * 0.31), roofPeak - 0.24, 0.78);
    pillar.rotation.set(1.06, s * -0.18, s * 0.24);
    bodyTilt.add(pillar);
  }

  // Sleek painted flying buttresses arching into rear haunches
  const buttressGeo = new THREE.BoxGeometry(0.11, 0.14, 1.05);
  for (const s of [-1, 1]) {
    const buttress = new THREE.Mesh(buttressGeo, paintMat);
    buttress.position.set(s * (width * 0.31), roofPeak - 0.22, -0.84);
    buttress.rotation.x = 0.28;
    buttress.rotation.y = s * -0.08;
    buttress.castShadow = true;
    bodyTilt.add(buttress);
  }

  // Rear engine-bay louvre glass + dark aero slats
  const engGlassGeo = new THREE.PlaneGeometry(0.76, 0.96);
  engGlassGeo.rotateX(-Math.PI / 2 - 0.15);
  const engGlass = new THREE.Mesh(engGlassGeo, glassMat);
  engGlass.position.set(0, 1.00, -1.24);
  engGlass.renderOrder = 3;
  bodyTilt.add(engGlass);

  const engSlatGeo = new THREE.BoxGeometry(0.70, 0.018, 0.055);
  for (let si = 0; si < 5; si++) {
    const slat = new THREE.Mesh(engSlatGeo, carbonMat);
    slat.position.set(0, 1.05 - si * 0.026, -0.95 - si * 0.14);
    slat.rotation.x = -0.18;
    bodyTilt.add(slat);
  }

  // Windshield wiper arm resting cleanly on lower windshield
  const wiperGeo = new THREE.BoxGeometry(0.025, 0.02, 0.56);
  const wiper = new THREE.Mesh(wiperGeo, matteBlackMat);
  wiper.position.set(-0.08, 0.84, 0.94);
  wiper.rotation.set(-0.42, 0.25, 0.35);
  bodyTilt.add(wiper);

  // Dorsal shark fin for Le Mans hypercar style
  if (spec.bodyStyle === 'hyper') {
    const sharkGeo = new THREE.BoxGeometry(0.032, 0.22, 1.05);
    const shark = new THREE.Mesh(sharkGeo, carbonMat);
    shark.position.set(0, 1.13, -1.04);
    shark.rotation.x = 0.18;
    disposables.push(sharkGeo);
    bodyTilt.add(shark);
  }

  disposables.push(canopyGeo, roofGeo, aPillarGeo, buttressGeo, engGlassGeo, engSlatGeo, wiperGeo);

  // --- 6. Aerodynamic Teardrop Side Mirrors with Reflective Glass ---
  const stemGeo = new THREE.BoxGeometry(0.18, 0.032, 0.075);
  const mirrorCapGeo = new THREE.SphereGeometry(0.095, 16, 12);
  mirrorCapGeo.scale(1.18, 0.56, 1.02);
  const mGlassGeo = new THREE.CircleGeometry(0.055, 14);
  mGlassGeo.rotateY(Math.PI);

  for (const s of [-1, 1]) {
    const stem = new THREE.Mesh(stemGeo, carbonMat);
    stem.position.set(s * (width * 0.44), 0.88, 0.56);
    stem.rotation.z = s * 0.18;
    const cap = new THREE.Mesh(mirrorCapGeo, paintMat);
    cap.position.set(s * (width * 0.54), 0.91, 0.54);
    const mg = new THREE.Mesh(mGlassGeo, mirrorGlassMat);
    mg.position.set(s * (width * 0.54), 0.91, 0.442);
    bodyTilt.add(stem, cap, mg);
  }
  disposables.push(stemGeo, mirrorCapGeo, mGlassGeo);

  // --- 7. Cambered Airfoil Swan-Neck Carbon GT Wing & Ducktail Option ---
  const gtWingGroup = new THREE.Group();
  const wingY = spec.bodyStyle === 'aero' ? 1.24 : spec.bodyStyle === 'hyper' ? 1.08 : 1.15;
  const wingSpan = spec.bodyStyle === 'aero' ? width + 0.18 : width - 0.04;
  const wingGeo = buildAirfoilWingGeometry(wingSpan, 0.36, 0.038);
  const wingBlade = new THREE.Mesh(wingGeo, carbonMat);
  wingBlade.position.set(0, wingY, -halfLen + 0.24);
  wingBlade.rotation.x = 0.08;
  wingBlade.castShadow = true;
  gtWingGroup.add(wingBlade);

  const pylonGeo = new THREE.BoxGeometry(0.045, wingY - 0.82, 0.22);
  for (const s of [-0.42, 0.42]) {
    const pylon = new THREE.Mesh(pylonGeo, matteBlackMat);
    pylon.position.set(s, 0.84 + (wingY - 0.82) * 0.5, -halfLen + 0.34);
    pylon.rotation.x = -0.22;
    gtWingGroup.add(pylon);
  }

  const endplateShape = new THREE.Shape();
  endplateShape.moveTo(-0.24, -0.14);
  endplateShape.lineTo(0.24, -0.09);
  endplateShape.lineTo(0.18, 0.16);
  endplateShape.lineTo(-0.22, 0.13);
  endplateShape.closePath();
  const endplateGeo = new THREE.ExtrudeGeometry(endplateShape, {
    depth: 0.025,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  endplateGeo.translate(0, 0, -0.0125);
  endplateGeo.rotateY(Math.PI / 2);

  for (const s of [-1, 1]) {
    const ep = new THREE.Mesh(endplateGeo, paintMat);
    ep.position.set(s * (wingSpan * 0.5), wingY - 0.01, -halfLen + 0.22);
    gtWingGroup.add(ep);
  }
  bodyTilt.add(gtWingGroup);

  // Subtle ducktail lip spoiler alternative
  const ducktailGeo = new THREE.BoxGeometry(width * 0.72, 0.095, 0.22);
  const ducktailMesh = new THREE.Mesh(ducktailGeo, carbonMat);
  ducktailMesh.position.set(0, 0.90, -halfLen + 0.20);
  ducktailMesh.rotation.x = 0.42;
  ducktailMesh.castShadow = true;
  ducktailMesh.visible = false;
  bodyTilt.add(ducktailMesh);

  disposables.push(wingGeo, pylonGeo, endplateGeo, ducktailGeo);

  // --- 8. Detailed Recessed Projector Headlights + DRL Blades + OLED Taillight Bar ---
  const hlHousingGeo = new THREE.BoxGeometry(0.46, 0.12, 0.18);
  const projectorGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.06, 16);
  projectorGeo.rotateX(Math.PI / 2);
  const drlBladeGeo = new THREE.BoxGeometry(0.42, 0.022, 0.04);
  const hlCoverGeo = new THREE.BoxGeometry(0.48, 0.135, 0.035);

  for (const s of [-1, 1]) {
    const hx = s * (width * 0.315);
    const hz = halfLen - 0.28;
    const yaw = s * -0.34;
    const housing = new THREE.Mesh(hlHousingGeo, archWellMat);
    housing.position.set(hx, 0.50, hz);
    housing.rotation.set(0.28, yaw, 0);
    bodyTilt.add(housing);

    // Dual crisp LED projector lenses per side
    for (const off of [-0.10, 0.07]) {
      const proj = new THREE.Mesh(projectorGeo, headlightMat);
      proj.position.set(hx + off * Math.cos(yaw), 0.51, hz + 0.06 - off * Math.sin(yaw));
      proj.rotation.set(0.20, yaw, 0);
      bodyTilt.add(proj);
    }

    // Glowing DRL light blade
    const drl = new THREE.Mesh(drlBladeGeo, drlMat);
    drl.position.set(hx, 0.468, hz + 0.085);
    drl.rotation.set(0.28, yaw, s * -0.10);
    bodyTilt.add(drl);

    // Clear polycarbonate headlamp cover
    const cover = new THREE.Mesh(hlCoverGeo, lensGlassMat);
    cover.position.set(hx, 0.508, hz + 0.092);
    cover.rotation.set(0.28, yaw, 0);
    cover.renderOrder = 4;
    bodyTilt.add(cover);
  }

  // Full-width curved OLED taillight blade + dual brake light pods
  const tailBarGeo = new THREE.BoxGeometry(width - 0.34, 0.055, 0.06);
  const tailBar = new THREE.Mesh(tailBarGeo, tailBarMat);
  tailBar.position.set(0, 0.72, -halfLen + 0.03);
  bodyTilt.add(tailBar);

  const brakePodGeo = new THREE.BoxGeometry(0.38, 0.095, 0.075);
  const reverseLightMat = new THREE.MeshBasicMaterial({ color: '#1e293b' });
  const leftIndMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
  const rightIndMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
  const revLightGeo = new THREE.BoxGeometry(0.18, 0.042, 0.068);
  const indLightGeo = new THREE.BoxGeometry(0.16, 0.042, 0.068);
  for (const s of [-1, 1]) {
    const bp = new THREE.Mesh(brakePodGeo, brakeLightMat);
    bp.position.set(s * (width * 0.32), 0.72, -halfLen + 0.025);
    bp.rotation.z = s * 0.06;
    bodyTilt.add(bp);

    const rev = new THREE.Mesh(revLightGeo, reverseLightMat);
    rev.position.set(s * (width * 0.20), 0.65, -halfLen + 0.022);
    bodyTilt.add(rev);

    const ind = new THREE.Mesh(indLightGeo, s < 0 ? leftIndMat : rightIndMat);
    ind.position.set(s * (width * 0.42), 0.65, -halfLen + 0.022);
    bodyTilt.add(ind);
  }

  // Real-time customizable 3D rear license plate
  const plateCanvas = document.createElement('canvas');
  plateCanvas.width = 256;
  plateCanvas.height = 64;
  const plateCtx = plateCanvas.getContext('2d')!;
  const plateTex = new THREE.CanvasTexture(plateCanvas);
  plateTex.colorSpace = THREE.SRGBColorSpace;
  const plateMat = new THREE.MeshBasicMaterial({ map: plateTex });
  const plateGeo = new THREE.PlaneGeometry(0.50, 0.125);
  plateGeo.rotateY(Math.PI);
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.position.set(0, 0.56, -halfLen - 0.008);
  bodyTilt.add(plateMesh);
  const drawPlate = (raw: string) => {
    const text = (raw || 'APEX 01').toUpperCase().slice(0, 9);
    plateCtx.fillStyle = '#f8fafc';
    plateCtx.fillRect(0, 0, 256, 64);
    plateCtx.fillStyle = '#1d4ed8';
    plateCtx.fillRect(0, 0, 28, 64);
    plateCtx.strokeStyle = '#0f172a';
    plateCtx.lineWidth = 4;
    plateCtx.strokeRect(2, 2, 252, 60);
    plateCtx.fillStyle = '#0f172a';
    plateCtx.font = 'bold 34px monospace';
    plateCtx.textAlign = 'center';
    plateCtx.textBaseline = 'middle';
    plateCtx.fillText(text, 142, 34);
    plateTex.needsUpdate = true;
  };
  drawPlate('APEX 01');
  disposables.push(reverseLightMat, leftIndMat, rightIndMat, revLightGeo, indLightGeo, plateTex, plateMat, plateGeo);

  // Headlight SpotLight is owned permanently by RacingEngine (intensity toggled, never added/removed)
  // so switching day/night maps or cars NEVER flips NUM_SPOT_LIGHTS and recompiles all scene shaders!
  const headlightSpots: THREE.SpotLight[] = [];
  void isPlayer;
  void isNight;

  disposables.push(hlHousingGeo, projectorGeo, drlBladeGeo, hlCoverGeo, tailBarGeo, brakePodGeo);

  // --- 9. Double-Walled Titanium Exhaust Tips & HDR Plasma NOS Flames ---
  const pipeGeo = buildExhaustTipGeometry(0.088, 0.24);
  // Open-ended cones oriented so base sits at pipe exit (z=0, uv.y=0) and tip trails aft (-z, uv.y=1)
  const outerFlameGeo = new THREE.ConeGeometry(0.135, 1.75, 16, 10, true);
  outerFlameGeo.rotateX(-Math.PI / 2);
  outerFlameGeo.translate(0, 0, -0.875);
  const innerFlameGeo = new THREE.ConeGeometry(0.072, 1.12, 14, 8, true);
  innerFlameGeo.rotateX(-Math.PI / 2);
  innerFlameGeo.translate(0, 0, -0.56);

  const flameVert = /* glsl */ `
    uniform float uTime;
    uniform float uIntensity;
    uniform float uNoiseSeed;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      float along = clamp(uv.y, 0.0, 1.0);
      float flutter = sin(uTime * 54.0 + along * 14.0 + uNoiseSeed) * 0.032 * along * along * min(uIntensity, 1.4);
      float wobbleY = cos(uTime * 46.0 + along * 11.0 + uNoiseSeed * 1.7) * 0.024 * along * along * min(uIntensity, 1.4);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position + vec3(flutter, wobbleY, 0.0), 1.0);
    }
  `;
  const flameFrag = /* glsl */ `
    uniform vec3 uCoreColor;
    uniform vec3 uEdgeColor;
    uniform float uIntensity;
    uniform float uTime;
    uniform float uIsCore;
    uniform float uNoiseSeed;
    varying vec2 vUv;
    void main() {
      float along = clamp(vUv.y, 0.0, 1.0);
      float machWave = 0.78 + 0.22 * sin(along * 26.0 - uTime * 68.0 + uNoiseSeed * 2.0);
      float flicker = 0.86 + 0.14 * sin(uTime * 79.0 + uNoiseSeed * 3.1 + along * 8.0);
      float rootFade = smoothstep(0.0, 0.07, along);
      float tipPower = mix(1.45, 2.05, uIsCore);
      float tipFade = pow(max(0.0, 1.0 - along), tipPower);
      float envelope = rootFade * tipFade * machWave * flicker;
      float coreMix = pow(max(0.0, 1.0 - along), mix(2.2, 0.9, uIsCore));
      vec3 col = mix(uEdgeColor, uCoreColor, coreMix);
      float power = clamp(uIntensity, 0.0, 1.6);
      // True HDR linear radiance (> 1.0 brighter-than-white) before ACESFilmic OutputPass
      vec3 hdr = col * envelope * mix(0.95, 1.45, uIsCore) * power;
      gl_FragColor = vec4(hdr, 1.0);
    }
  `;

  const makeFlameMat = (isCore: number, seed: number) =>
    new THREE.ShaderMaterial({
      uniforms: {
        uCoreColor: { value: new THREE.Color(7.5, 9.0, 12.0) },
        uEdgeColor: { value: new THREE.Color(0.35, 3.2, 8.8) },
        uIntensity: { value: 0.0 },
        uTime: { value: 0.0 },
        uIsCore: { value: isCore },
        uNoiseSeed: { value: seed },
      },
      vertexShader: flameVert,
      fragmentShader: flameFrag,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

  const flameCones: THREE.Mesh[] = [];
  const flameMats: THREE.ShaderMaterial[] = [];
  disposables.push(pipeGeo, outerFlameGeo, innerFlameGeo);

  const exhaustOffsets = spec.bodyStyle === 'hyper' ? [-0.36, -0.14, 0.14, 0.36] : [-0.38, -0.20, 0.20, 0.38];
  const exhaustY = spec.bodyStyle === 'hyper' ? 0.42 : 0.33;
  exhaustOffsets.forEach((ex, idx) => {
    const pipe = new THREE.Mesh(pipeGeo, alloyMat);
    pipe.position.set(ex, exhaustY, -halfLen - 0.02);
    bodyTilt.add(pipe);

    const seed = idx * 1.93 + (isPlayer ? 0.3 : 3.7);
    const outerMat = makeFlameMat(0.0, seed);
    const outerFlame = new THREE.Mesh(outerFlameGeo, outerMat);
    outerFlame.position.set(ex, exhaustY, -halfLen - 0.05);
    outerFlame.scale.set(0.01, 0.01, 0.01);
    outerFlame.visible = false;
    outerFlame.userData.noiseSeed = seed;
    bodyTilt.add(outerFlame);
    flameCones.push(outerFlame);
    flameMats.push(outerMat);
    disposables.push(outerMat);

    const innerMat = makeFlameMat(1.0, seed + 0.7);
    const innerFlame = new THREE.Mesh(innerFlameGeo, innerMat);
    innerFlame.position.set(ex, exhaustY, -halfLen - 0.04);
    innerFlame.scale.set(0.01, 0.01, 0.01);
    innerFlame.visible = false;
    innerFlame.userData.noiseSeed = seed + 0.7;
    bodyTilt.add(innerFlame);
    flameCones.push(innerFlame);
    flameMats.push(innerMat);
    disposables.push(innerMat);
  });

  // --- 10. 4 High-Poly Forged Multi-Spoke Wheels, Radial Tires, Rotors & 6-Piston Calipers ---
  const wheelMeshes: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];

  const tireGeo = buildRadialTireGeometry(tireRadius, 0.255, tireWidth);
  const rimBarrelGeo = buildRimBarrelGeometry(0.258, tireWidth);
  const hubGeo = new THREE.CylinderGeometry(0.072, 0.082, 0.12, 16);
  hubGeo.rotateZ(Math.PI / 2);
  const centerNutGeo = new THREE.CylinderGeometry(0.042, 0.048, 0.065, 6);
  centerNutGeo.rotateZ(Math.PI / 2);
  const spokeGeo = new THREE.BoxGeometry(0.036, 0.185, 0.026);
  const discGeo = new THREE.CylinderGeometry(0.215, 0.215, 0.034, 24);
  discGeo.rotateZ(Math.PI / 2);
  const rotorHatGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.06, 18);
  rotorHatGeo.rotateZ(Math.PI / 2);
  // Sculpted curved caliper hugging the brake rotor perimeter
  const caliperGeo = new THREE.TorusGeometry(0.205, 0.048, 10, 12, Math.PI * 0.42);
  caliperGeo.rotateY(Math.PI / 2);

  disposables.push(tireGeo, rimBarrelGeo, hubGeo, centerNutGeo, spokeGeo, discGeo, rotorHatGeo, caliperGeo);

  const wheelPositions: Array<[number, number, number, boolean, number]> = [
    [-width * 0.475, tireRadius, wheelZ, true, -1],
    [width * 0.475, tireRadius, wheelZ, true, 1],
    [-width * 0.495, tireRadius, -wheelZ, false, -1],
    [width * 0.495, tireRadius, -wheelZ, false, 1],
  ];
  const allWheelPivots: Array<{ pivot: THREE.Group; baseX: number; sideSign: number; turboDisc: THREE.Mesh; spokeGroup: THREE.Group }> = [];
  const turboDiscGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.026, 20);
  turboDiscGeo.rotateZ(Math.PI / 2);
  disposables.push(turboDiscGeo);

  for (const [wx, wy, wz, isFront, sideSign] of wheelPositions) {
    const pivot = new THREE.Group();
    pivot.position.set(wx, wy, wz);
    group.add(pivot); // Attach wheels to ground root so ride height drops chassis cleanly over tires!

    // Fixed 6-piston brake caliper gripping the upper-rear arc of the rotor
    const cal = new THREE.Mesh(caliperGeo, accentStitchMat);
    cal.position.set(sideSign * 0.012, 0, 0);
    cal.rotation.x = -0.18;
    pivot.add(cal);

    const spinner = new THREE.Group();
    pivot.add(spinner);

    const tire = new THREE.Mesh(tireGeo, tireTreadMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    const barrel = new THREE.Mesh(rimBarrelGeo, darkAlloyMat);
    const hub = new THREE.Mesh(hubGeo, alloyMat);
    hub.position.x = sideSign * 0.085;
    const nut = new THREE.Mesh(centerNutGeo, accentStitchMat);
    nut.position.x = sideSign * 0.135;

    const disc = new THREE.Mesh(discGeo, brakeDiscMat);
    disc.position.x = sideSign * 0.01;
    const hat = new THREE.Mesh(rotorHatGeo, darkAlloyMat);
    hat.position.x = sideSign * 0.01;
    const turboDisc = new THREE.Mesh(turboDiscGeo, darkAlloyMat);
    turboDisc.position.x = sideSign * 0.115;
    turboDisc.visible = false;
    spinner.add(tire, barrel, hub, nut, disc, hat, turboDisc);

    // 5 split Y-spoke pairs (10 sculpted forged spokes angled cleanly outward)
    const spokeGroup = new THREE.Group();
    for (let k = 0; k < 5; k++) {
      const baseAngle = (k / 5) * Math.PI * 2;
      for (const sOff of [-0.17, 0.17]) {
        const spoke = new THREE.Mesh(spokeGeo, alloyMat);
        const ang = baseAngle + sOff;
        spoke.position.set(sideSign * 0.105, Math.cos(ang) * 0.155, Math.sin(ang) * 0.155);
        spoke.rotation.x = ang;
        spoke.rotation.z = sideSign * -0.18;
        spokeGroup.add(spoke);
      }
    }
    spinner.add(spokeGroup);

    // Vibrant Disney Speedstorm glowing rim accent ring circling the outer wheel lip
    const rimNeonGeo = new THREE.TorusGeometry(0.258, 0.012, 6, 26);
    rimNeonGeo.rotateY(Math.PI / 2);
    const rimNeonMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(spec.bodyStyle === 'aero' ? '#ffd000' : spec.bodyStyle === 'hyper' ? '#00e1ff' : '#ff36a3').multiplyScalar(1.85),
    });
    const rimNeon = new THREE.Mesh(rimNeonGeo, rimNeonMat);
    rimNeon.position.x = sideSign * 0.145;
    spinner.add(rimNeon);
    disposables.push(rimNeonGeo, rimNeonMat);

    wheelMeshes.push(spinner);
    if (isFront) frontWheelPivots.push(pivot);
    allWheelPivots.push({ pivot, baseX: wx, sideSign, turboDisc, spokeGroup });
  }

  // --- 11. Deep Grounded Contact Shadow + 4 Tire Anchor Blobs + Optional Underglow ---
  const shadowGeo = new THREE.PlaneGeometry(width + 0.95, length + 0.95);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: sharedShadowTex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.position.y = 0.015;
  shadowPlane.renderOrder = 1;
  group.add(shadowPlane);

  // Tight extra-dark contact patch blob directly under each of the 4 tires
  const tireBlobGeo = new THREE.PlaneGeometry(0.68, 1.08);
  tireBlobGeo.rotateX(-Math.PI / 2);
  const tireBlobMat = new THREE.MeshBasicMaterial({
    map: sharedShadowTex,
    transparent: true,
    opacity: 0.96,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const tireBlobs: THREE.Mesh[] = [];
  for (const [wx, , wz] of wheelPositions) {
    const blob = new THREE.Mesh(tireBlobGeo, tireBlobMat);
    blob.position.set(wx, 0.018, wz);
    blob.renderOrder = 2;
    group.add(blob);
    tireBlobs.push(blob);
  }
  disposables.push(tireBlobGeo, tireBlobMat);

  const glowGeo = new THREE.PlaneGeometry(width + 0.8, length + 0.6);
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = new THREE.MeshBasicMaterial({
    map: sharedShadowTex,
    color: '#06b6d4',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const underglowMesh = new THREE.Mesh(glowGeo, glowMat);
  underglowMesh.position.y = 0.025;
  underglowMesh.visible = false;
  group.add(underglowMesh);
  disposables.push(shadowGeo, shadowMat, glowGeo, glowMat);

  // --- 12. Twin Front Plasma Cannons (sleek machined barrels nested in front aero intake) ---
  const cannonGroup = new THREE.Group();
  const cannonBarrelGeo = new THREE.CylinderGeometry(0.036, 0.048, 0.52, 12);
  cannonBarrelGeo.rotateX(Math.PI / 2);
  const cannonRingGeo = new THREE.TorusGeometry(0.046, 0.011, 8, 16);
  const cannonTipGeo = new THREE.SphereGeometry(0.052, 12, 10);
  const cannonTipMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.35, 3.8, 7.2),
    transparent: true,
    opacity: 0.85,
  });
  const cannonFlashGeo = new THREE.SphereGeometry(0.18, 10, 8);
  const cannonFlashMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(4.0, 9.5, 13.0),
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const cannonFlashes: THREE.Mesh[] = [];
  for (const s of [-1, 1]) {
    const cx = s * (width * 0.255);
    const cy = 0.42;
    const cz = halfLen - 0.14;
    const barrel = new THREE.Mesh(cannonBarrelGeo, darkAlloyMat);
    barrel.position.set(cx, cy, cz);
    const ring = new THREE.Mesh(cannonRingGeo, alloyMat);
    ring.position.set(cx, cy, cz + 0.18);
    const tip = new THREE.Mesh(cannonTipGeo, cannonTipMat);
    tip.position.set(cx, cy, cz + 0.26);
    tip.scale.set(0.75, 0.75, 1.35);
    const flash = new THREE.Mesh(cannonFlashGeo, cannonFlashMat);
    flash.position.set(cx, cy, cz + 0.34);
    flash.visible = false;
    cannonGroup.add(barrel, ring, tip, flash);
    cannonFlashes.push(flash);
  }
  bodyTilt.add(cannonGroup);
  disposables.push(cannonBarrelGeo, cannonRingGeo, cannonTipGeo, cannonTipMat, cannonFlashGeo, cannonFlashMat);

  // --- 13. Aegis Translucent Hexagon Grid Energy Shield ---
  const shieldGeo = new THREE.SphereGeometry(2.68, 32, 22);
  shieldGeo.scale(0.84, 0.56, 1.08);
  const shieldMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uOpacity;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      varying vec3 vLocal;

      float hexEdge(vec2 p) {
        p = abs(p);
        float c = dot(p, normalize(vec2(1.0, 1.73205)));
        return max(c, p.x);
      }

      float hexGrid(vec2 uv) {
        vec2 r = vec2(1.0, 1.73205);
        vec2 h = r * 0.5;
        vec2 a = mod(uv, r) - h;
        vec2 b = mod(uv - h, r) - h;
        vec2 gv = dot(a, a) < dot(b, b) ? a : b;
        float dist = 0.5 - hexEdge(gv);
        return 1.0 - smoothstep(0.015, 0.075, dist);
      }

      void main() {
        vec3 n = normalize(vNormalW);
        vec3 v = normalize(vViewDir);
        float ndotv = max(dot(n, v), 0.0);
        float fres = pow(1.0 - ndotv, 3.4);
        vec2 uv = vec2(atan(vLocal.x, vLocal.z) * 4.2, vLocal.y * 5.6) + vec2(uTime * 0.30, -uTime * 0.22);
        float grid = hexGrid(uv * 2.4);
        float scan = smoothstep(0.35, 1.0, sin(vLocal.z * 4.5 - uTime * 5.2) * 0.5 + 0.5);
        vec3 cyanEdge = mix(vec3(0.0, 0.88, 1.0), vec3(0.28, 1.0, 0.96), scan * 0.55);
        float edgeMask = smoothstep(0.08, 0.88, fres);
        float alpha = clamp((fres * 0.72 + grid * (0.14 + edgeMask * 0.68)) * uOpacity, 0.0, 0.74);
        vec3 finalCol = cyanEdge * (0.45 + fres * 1.65 + grid * (0.35 + scan * 0.45));
        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  shieldMesh.position.set(0, 0.70, 0);
  shieldMesh.visible = false;
  shieldMesh.renderOrder = 6;
  group.add(shieldMesh);
  disposables.push(shieldGeo, shieldMat);

  // Asphalt 9 / Speedstorm 360° Shockwave Takedown Aura Ring + Hypercar Neon Blades
  const shockRingGeo = new THREE.TorusGeometry(2.65, 0.14, 12, 48);
  shockRingGeo.rotateX(Math.PI / 2);
  const shockRingMat = new THREE.MeshBasicMaterial({
    color: '#ff2ec4',
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shockRingMesh = new THREE.Mesh(shockRingGeo, shockRingMat);
  shockRingMesh.position.y = 0.56;
  shockRingMesh.visible = false;
  shockRingMesh.renderOrder = 7;
  group.add(shockRingMesh);

  const aeroAccentMat = new THREE.MeshBasicMaterial({ color: accentHex });
  const sideBladeGeo = new THREE.BoxGeometry(0.055, 0.055, 2.35);
  for (const s of [-1, 1]) {
    const blade = new THREE.Mesh(sideBladeGeo, aeroAccentMat);
    blade.position.set(s * (width * 0.51), 0.27, 0.02);
    bodyTilt.add(blade);
  }
  const splitterGlowGeo = new THREE.BoxGeometry(width * 0.88, 0.04, 0.06);
  const splitterGlow = new THREE.Mesh(splitterGlowGeo, aeroAccentMat);
  splitterGlow.position.set(0, 0.22, halfLen + 0.02);
  bodyTilt.add(splitterGlow);
  disposables.push(shockRingGeo, shockRingMat, aeroAccentMat, sideBladeGeo, splitterGlowGeo);

  // Track base paint color cleanly for damage scorch / ghost mode restore
  const basePaintColor = new THREE.Color(paintHex);
  const scorchColor = new THREE.Color('#201918');
  let lastDamageNorm = 0;
  let cannonFlashTimer = 0;
  let ghostModeActive = false;

  return {
    group,
    bodyTilt,
    paintMaterials: [paintMat],
    brakeLightMat,
    tailBarMat,
    headlightSpots,
    underglowMesh,
    wheelMeshes,
    frontWheelPivots,
    steeringWheel: steerWheelGroup,
    flameCones,
    brakeDiscMats: [brakeDiscMat],
    envMaterials: [paintMat, glassMat, lensGlassMat, alloyMat, mirrorGlassMat],
    setPaint: (hex: string, metalness = 0.8, roughness = 0.2) => {
      basePaintColor.set(hex);
      paintMat.color.copy(basePaintColor).lerp(scorchColor, lastDamageNorm * 0.62);
      paintMat.metalness = Math.max(0.15, Math.min(0.92, metalness + 0.22));
      paintMat.roughness = Math.max(0.12, Math.min(0.32, roughness + 0.06));
      paintMat.clearcoat = 1.0;
      paintMat.clearcoatRoughness = 0.1;
    },
    setPaintFinish: (finish: PaintFinish) => {
      const wasIridescent = paintMat.iridescence > 0;
      if (finish === 'gloss') {
        paintMat.metalness = 0.35;
        paintMat.roughness = 0.14;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.05;
        paintMat.iridescence = 0.0;
      } else if (finish === 'metallic') {
        paintMat.metalness = 0.8;
        paintMat.roughness = 0.2;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.1;
        paintMat.iridescence = 0.0;
      } else if (finish === 'matte') {
        paintMat.metalness = 0.18;
        paintMat.roughness = 0.72;
        paintMat.clearcoat = 0.0;
        paintMat.clearcoatRoughness = 0.6;
        paintMat.iridescence = 0.0;
      } else {
        // Pearlescent color-shift clear coat
        paintMat.metalness = 0.72;
        paintMat.roughness = 0.34;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.03;
        paintMat.iridescence = 0.9;
        paintMat.iridescenceIOR = 1.48;
      }
      if (wasIridescent !== (paintMat.iridescence > 0)) {
        paintMat.needsUpdate = true;
      }
    },
    setStance: (rideHeight: number, camberDeg: number, wheelOffset: number) => {
      bodyTilt.position.y = Math.max(-0.08, Math.min(0.06, rideHeight));
      const camberRad = (Math.max(0, Math.min(12, camberDeg)) * Math.PI) / 180;
      const off = Math.max(0, Math.min(0.09, wheelOffset));
      for (const wp of allWheelPivots) {
        wp.pivot.position.x = wp.baseX + wp.sideSign * off;
        wp.pivot.rotation.z = wp.sideSign * camberRad;
      }
    },
    setAeroAndRim: (spoiler: SpoilerStyle, rim: RimStyle) => {
      gtWingGroup.visible = spoiler === 'gt';
      ducktailMesh.visible = spoiler === 'ducktail';
      for (const wp of allWheelPivots) {
        wp.turboDisc.visible = rim === 'turbofan';
        wp.spokeGroup.scale.set(1, rim === 'mesh' ? 1.06 : 1.0, rim === 'mesh' ? 1.06 : 1.0);
        alloyMat.color.set(rim === 'mesh' ? '#e5c158' : '#dce4ee');
      }
    },
    setPlateText: (text: string) => {
      drawPlate(text);
    },
    setReversing: (active: boolean) => {
      reverseLightMat.color.set(active ? '#f8fafc' : '#1e293b');
    },
    setIndicators: (mode: IndicatorMode, blinkOn: boolean) => {
      const lOn = blinkOn && (mode === 'left' || mode === 'hazard');
      const rOn = blinkOn && (mode === 'right' || mode === 'hazard');
      leftIndMat.color.set(lOn ? '#fbbf24' : '#451a03');
      rightIndMat.color.set(rOn ? '#fbbf24' : '#451a03');
    },
    setUnderglow: (enabled: boolean, colorHex = '#06b6d4') => {
      underglowMesh.visible = enabled;
      glowMat.color.set(colorHex);
      glowMat.opacity = enabled ? 0.55 : 0;
    },
    setBraking: (active: boolean) => {
      brakeLightMat.color.set(active ? '#ff4444' : '#7f1d1d');
      brakeLightMat.emissive.set(active ? '#ff2424' : '#b91c1c');
      brakeLightMat.emissiveIntensity = active ? 6.2 : 0.95;
      tailBarMat.color.set(active ? '#ff3333' : '#991b1b');
      tailBarMat.emissive.set(active ? '#ff1f1f' : '#dc2626');
      tailBarMat.emissiveIntensity = active ? 5.0 : 1.25;
      if (active && brakeDiscMat.emissiveIntensity < 0.95) {
        brakeDiscMat.emissiveIntensity = 0.95;
      }
    },
    setBrakeTemp: (norm: number) => {
      const t = Math.max(0, Math.min(1, norm));
      // Smooth blackbody glow from dark iron -> deep cherry -> blazing orange-red HDR (> 1.0)
      const heat = Math.max(0, (t - 0.18) / 0.82);
      brakeDiscMat.emissive.setRGB(
        1.0,
        0.10 + heat * 0.34,
        heat * 0.04,
      );
      brakeDiscMat.emissiveIntensity = heat * heat * 5.2;
    },
    setFlameIntensity: (intensity: number, isBoostPad = false) => {
      const clamped = Math.max(0, Math.min(1.5, intensity));
      const vis = clamped > 0.05;
      const nowSec = performance.now() * 0.001;
      for (let i = 0; i < flameCones.length; i++) {
        const f = flameCones[i];
        const m = flameMats[i];
        f.visible = vis;
        if (!vis) continue;

        // HDR linear radiance values well above 1.0 (white) so selective bloom ignites cleanly
        if (isBoostPad) {
          m.uniforms.uCoreColor.value.setRGB(11.5, 8.6, 3.8);
          m.uniforms.uEdgeColor.value.setRGB(7.2, 2.2, 0.22);
        } else if (clamped < 0.55) {
          // Shift / rev backfire pop: incandescent amber-white with blue root flash
          m.uniforms.uCoreColor.value.setRGB(8.2, 5.4, 2.2);
          m.uniforms.uEdgeColor.value.setRGB(4.6, 1.5, 0.35);
        } else {
          // Nitrous plasma jet: blinding white-cyan core into electric blue sheath
          m.uniforms.uCoreColor.value.setRGB(8.2, 9.8, 12.8);
          m.uniforms.uEdgeColor.value.setRGB(0.32, 3.1, 8.8);
        }
        m.uniforms.uIntensity.value = clamped;
        m.uniforms.uTime.value = nowSec;

        const isCore = i % 2 === 1;
        const jitter = 0.84 + Math.random() * 0.34;
        const radial = isCore ? 0.78 + clamped * 0.28 : 0.88 + clamped * 0.36;
        const length = clamped * jitter * (isCore ? 1.08 : 1.18);
        f.scale.set(radial, radial, length);
      }
      // Decay muzzle flash smoothly
      if (cannonFlashTimer > 0) {
        cannonFlashTimer = Math.max(0, cannonFlashTimer - 0.06);
        const on = cannonFlashTimer > 0.01;
        cannonFlashMat.opacity = cannonFlashTimer * 0.95;
        for (const fl of cannonFlashes) {
          fl.visible = on;
          if (on) {
            const sc = 0.7 + cannonFlashTimer * 0.9;
            fl.scale.setScalar(sc);
          }
        }
      }
    },
    setShieldActive: (active: boolean, time = 0) => {
      shieldMesh.visible = active;
      if (active) {
        shieldMat.uniforms.uTime.value = time;
        shieldMat.uniforms.uOpacity.value = 0.85 + Math.sin(time * 6.0) * 0.1;
      }
    },
    setShockwaveActive: (active: boolean, time = 0) => {
      shockRingMesh.visible = active;
      if (active) {
        const pulse = 1.0 + Math.sin(time * 22.0) * 0.16;
        shockRingMesh.scale.set(pulse, 1, pulse);
        shockRingMat.opacity = 0.88;
        shockRingMat.color.set(Math.floor(time * 14) % 2 === 0 ? '#ff2ec4' : '#ffe04d');
      }
    },
    setGhostMode: (active: boolean) => {
      if (ghostModeActive === active) return;
      ghostModeActive = active;
      paintMat.transparent = active;
      paintMat.opacity = active ? 0.36 : 1.0;
      paintMat.depthWrite = !active;
      paintMat.emissive.set(active ? '#a855f7' : (lastDamageNorm > 0.65 ? '#ff4d00' : '#000000'));
      paintMat.emissiveIntensity = active ? 0.65 : (lastDamageNorm > 0.65 ? (lastDamageNorm - 0.65) * 1.4 : 0);
      carbonMat.transparent = active;
      carbonMat.opacity = active ? 0.40 : 1.0;
    },
    setDamageState: (damageNorm: number) => {
      const d = Math.max(0, Math.min(1, damageNorm));
      lastDamageNorm = d;
      paintMat.color.copy(basePaintColor).lerp(scorchColor, d * 0.62);
      if (!ghostModeActive) {
        paintMat.emissive.set(d > 0.65 ? '#ff4d00' : '#000000');
        paintMat.emissiveIntensity = d > 0.65 ? (d - 0.65) * 1.4 : 0;
      }
      // Subtle crumpled hood/chassis droop when heavily damaged
      bodyTilt.position.y = -d * 0.045;
    },
    setGroundShadowHeight: (heightAboveGround: number) => {
      const h = Math.max(0, heightAboveGround);
      const scale = 1 + h * 0.16;
      const fade = Math.max(0.16, 1 - h * 0.13);
      shadowPlane.position.y = -h + 0.02;
      shadowPlane.scale.set(scale, 1, scale);
      shadowMat.opacity = 0.92 * fade;
      const blobFade = Math.max(0, 1 - h * 0.55);
      tireBlobMat.opacity = 0.96 * blobFade;
      for (const blob of tireBlobs) {
        blob.position.y = -h + 0.022;
        blob.visible = blobFade > 0.05;
      }
    },
    flashCannons: () => {
      cannonFlashTimer = 1.0;
      cannonFlashMat.opacity = 0.95;
      for (const fl of cannonFlashes) {
        fl.visible = true;
        fl.scale.setScalar(1.45);
      }
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
