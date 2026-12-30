import * as THREE from 'three';
import { TrackId, TrackSpec, TRACK_SPECS } from './types';
import {
  createBarrierShadowTexture,
  createBoostPadTexture,
  createBuildingFacadeTexture,
  createChevronSignTexture,
  createCurbTexture,
  createOrganicSurfaceTextures,
  createRoadTextures,
  createSkyGradientTexture,
  createStartBannerTexture,
  createTerrainTexture,
} from './textures';
import { applyWorldNoiseBreakup } from './noiseShader';
import { PlanarReflectionUniforms } from './planarReflection';
import { buildWorldSpectacle } from './worldEnhancer';

export interface TrackSample {
  t: number;            // 0..1 normalized parameter
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  dist: number;         // cumulative arc length in meters
  curvature: number;    // signed curvature (+ right, - left)
  bank: number;         // banking angle in radians
}

export interface BoostPad {
  t: number;
  lateral: number;
  halfLength: number;
  halfWidth: number;
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
}

export interface TrackBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface BuiltTrack {
  spec: TrackSpec;
  group: THREE.Group;
  samples: TrackSample[];
  totalLength: number;
  boostPads: BoostPad[];
  bounds: TrackBounds;
  skyTexture: THREE.CanvasTexture;
  boostTexture: THREE.CanvasTexture;
  waterMesh: THREE.Mesh | null;
  roadMesh: THREE.Mesh;
  rainPoints: THREE.Points | null;
  startLightMeshes: THREE.Mesh[];
  projectOntoTrack: (x: number, z: number, hintIndex?: number) => {
    index: number;
    sample: TrackSample;
    lateral: number;
    distSq: number;
  };
  sampleAtT: (t: number) => TrackSample;
  update: (time: number, dt: number, playerPos?: THREE.Vector3) => void;
  dispose: () => void;
}

const CONTROL_POINTS: Record<TrackId, Array<[number, number, number]>> = {
  alpine: [
    [0, 12, 0],
    [0, 12, -165],
    [72, 18, -285],
    [195, 29, -310],
    [295, 38, -230],
    [285, 32, -95],
    [190, 20, -20],
    [240, 14, 115],
    [190, 8, 250],
    [60, 4, 295],
    [-85, 6, 235],
    [-165, 16, 130],
    [-125, 20, 10],
    [-35, 13, 85],
  ],
  coastal: [
    [0, 8, 0],
    [0, 8, -210],
    [95, 12, -330],
    [260, 16, -335],
    [375, 10, -235],
    [380, 6, -65],
    [295, 5, 75],
    [260, 14, 215],
    [150, 20, 315],
    [-20, 16, 305],
    [-145, 9, 225],
    [-130, 8, 95],
  ],
  canyon: [
    [0, 6, 0],
    [0, 6, -220],
    [68, 12, -360],
    [225, 24, -395],
    [360, 28, -305],
    [340, 18, -145],
    [215, 8, -65],
    [290, 10, 75],
    [325, 16, 220],
    [195, 20, 330],
    [15, 12, 315],
    [-105, 6, 220],
    [-95, 6, 95],
  ],
  midnight: [
    [0, 10, 0],
    [0, 10, -245],
    [105, 12, -370],
    [280, 14, -365],
    [400, 12, -250],
    [390, 10, -65],
    [295, 8, 95],
    [200, 10, 245],
    [40, 12, 295],
    [-95, 12, 220],
    [-110, 10, 85],
  ],
};

// Carefully chosen boost pad positions (spline t, lateral offset fraction -0.5..0.5)
const BOOST_PAD_LAYOUT: Record<TrackId, Array<[number, number]>> = {
  alpine: [
    [0.05, 0.0],
    [0.21, -0.25],
    [0.42, 0.25],
    [0.64, -0.2],
    [0.84, 0.22],
  ],
  coastal: [
    [0.06, -0.2],
    [0.22, 0.22],
    [0.43, 0.0],
    [0.61, -0.24],
    [0.78, 0.2],
    [0.92, 0.0],
  ],
  canyon: [
    [0.05, 0.0],
    [0.19, 0.22],
    [0.37, -0.22],
    [0.56, 0.18],
    [0.73, -0.2],
    [0.89, 0.0],
  ],
  midnight: [
    [0.06, -0.22],
    [0.2, 0.22],
    [0.38, 0.0],
    [0.56, -0.2],
    [0.74, 0.22],
    [0.9, 0.0],
  ],
};

function makeSeededRandom(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const managedPngTexCache = new Map<string, THREE.Texture>();
const managedPngTexLoading = new Map<string, Array<(tex: THREE.Texture) => void>>();

export function buildTrack(
  trackId: TrackId,
  maxAnisotropy: number,
  planarReflection?: PlanarReflectionUniforms,
  wetnessUniform?: { value: number },
  timeUniform?: { value: number },
  roadWidthOverride?: number,
): BuiltTrack {
  const baseSpec = TRACK_SPECS.find((t) => t.id === trackId)!;
  const spec = roadWidthOverride ? { ...baseSpec, roadWidth: roadWidthOverride } : baseSpec;
  const isOpenTraffic = (roadWidthOverride ?? 0) >= 40;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const rand = makeSeededRandom(trackId === 'alpine' ? 101 : trackId === 'coastal' ? 202 : trackId === 'canyon' ? 303 : 404);

  // Build smooth closed spline
  const rawPts = CONTROL_POINTS[trackId].map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(rawPts, true, 'catmullrom', 0.5);

  const SAMPLES = 420;
  const samples: TrackSample[] = [];
  const worldUp = new THREE.Vector3(0, 1, 0);

  let cumulative = 0;
  let prevPos: THREE.Vector3 | null = null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < SAMPLES; i++) {
    const t = i / SAMPLES;
    const pos = curve.getPointAt(t);
    const tangent = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, worldUp).normalize();
    const up = new THREE.Vector3().crossVectors(right, tangent).normalize();

    if (prevPos) {
      cumulative += pos.distanceTo(prevPos);
    }
    prevPos = pos.clone();

    minX = Math.min(minX, pos.x);
    maxX = Math.max(maxX, pos.x);
    minZ = Math.min(minZ, pos.z);
    maxZ = Math.max(maxZ, pos.z);

    samples.push({ t, pos, tangent, right, up, dist: cumulative, curvature: 0, bank: 0 });
  }

  const totalLength = cumulative + samples[SAMPLES - 1].pos.distanceTo(samples[0].pos);

  // Compute signed curvature and gentle realistic banking
  for (let i = 0; i < SAMPLES; i++) {
    const prev = samples[(i - 2 + SAMPLES) % SAMPLES];
    const next = samples[(i + 2) % SAMPLES];
    const deltaT = new THREE.Vector3().subVectors(next.tangent, prev.tangent);
    const signed = deltaT.dot(samples[i].right);
    samples[i].curvature = signed;
    // Bank slightly into corners for satisfying feel
    const bankAngle = THREE.MathUtils.clamp(signed * 0.42, -0.09, 0.09);
    samples[i].bank = bankAngle;
    if (Math.abs(bankAngle) > 0.001) {
      const q = new THREE.Quaternion().setFromAxisAngle(samples[i].tangent, -bankAngle);
      samples[i].right.applyQuaternion(q).normalize();
      samples[i].up.applyQuaternion(q).normalize();
    }
  }

  const halfW = spec.roadWidth / 2;

  // --- 1. Road Surface Ribbon ---
  const roadTex = createRoadTextures(spec.isWet, trackId, maxAnisotropy);
  disposables.push(roadTex);

  const roadPositions: number[] = [];
  const roadNormals: number[] = [];
  const roadUvs: number[] = [];
  const roadIndices: number[] = [];

  for (let i = 0; i <= SAMPLES; i++) {
    const s = samples[i % SAMPLES];
    const vDist = i === SAMPLES ? totalLength : s.dist;
    const v = vDist / 24;

    const leftP = s.pos.clone().addScaledVector(s.right, -halfW);
    const rightP = s.pos.clone().addScaledVector(s.right, halfW);

    roadPositions.push(leftP.x, leftP.y, leftP.z, rightP.x, rightP.y, rightP.z);
    roadNormals.push(s.up.x, s.up.y, s.up.z, s.up.x, s.up.y, s.up.z);
    roadUvs.push(0, v, 1, v);

    if (i < SAMPLES) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      roadIndices.push(a, b, c, b, d, c);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPositions, 3));
  roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(roadNormals, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeTangents();
  disposables.push(roadGeo);

  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex.map,
    roughnessMap: roadTex.roughnessMap,
    normalMap: roadTex.normalMap,
    normalScale: new THREE.Vector2(spec.isWet ? 1.35 : 1.6, spec.isWet ? 1.35 : 1.6),
    roughness: 1.0, // Driven directly by high-contrast roughnessMap: glossy tire lanes ~0.24, matte shoulders ~0.86, puddles ~0.015
    metalness: spec.isWet ? 0.26 : 0.16,
    envMapIntensity: planarReflection ? (spec.isWet ? 1.15 : 0.85) : (spec.isWet ? 2.4 : 1.45),
  });
  applyWorldNoiseBreakup(roadMat, `road_${trackId}`, {
    macroScale: 0.032,
    midScale: 0.16,
    grainScale: 1.6,
    strength: spec.isWet ? 0.20 : 0.16,
    tintStrength: 0.04,
    roughnessStrength: spec.isWet ? 0.042 : 0.048,
    isRoad: true,
    wetnessUniform,
    timeUniform,
    planarReflection,
  });
  disposables.push(roadMat);

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  let isDisposed = false;
  const texLoader = new THREE.TextureLoader();
  const loadManagedTex = (
    url: string,
    isSRGB: boolean,
    repeatX: number,
    repeatY: number,
    onLoad: (tex: THREE.Texture) => void,
  ) => {
    const cached = managedPngTexCache.get(url);
    if (cached) {
      if (!isDisposed) onLoad(cached);
      return;
    }
    const existingWaiters = managedPngTexLoading.get(url);
    if (existingWaiters) {
      existingWaiters.push((tex) => {
        if (!isDisposed) onLoad(tex);
      });
      return;
    }
    managedPngTexLoading.set(url, [(tex) => {
      if (!isDisposed) onLoad(tex);
    }]);
    texLoader.load(
      url,
      (tex) => {
        tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeatX, repeatY);
        tex.anisotropy = maxAnisotropy;
        tex.needsUpdate = true;
        // Pin in module cache so switching maps/modes never re-downloads or re-decodes PNGs
        tex.dispose = () => {};
        managedPngTexCache.set(url, tex);
        const waiters = managedPngTexLoading.get(url) ?? [];
        managedPngTexLoading.delete(url);
        for (const w of waiters) w(tex);
      },
      undefined,
      () => {
        managedPngTexLoading.delete(url);
      },
    );
  };

  loadManagedTex(`./assets/textures/road_${trackId}.png`, true, 1, 1, (tex) => {
    roadMat.map = tex;
  });
  loadManagedTex(`./assets/textures/road_${trackId}_normal.png`, false, 1, 1, (tex) => {
    roadMat.normalMap = tex;
  });

  // --- 2. Road Skirt / Embankment Under Road (prevents floating edges on hills) ---
  const skirtPos: number[] = [];
  const skirtUvs: number[] = [];
  const skirtIdx: number[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const s = samples[i % SAMPLES];
    const uDist = (i === SAMPLES ? totalLength : s.dist) / 36;
    const lp = s.pos.clone().addScaledVector(s.right, -(halfW + 1.8));
    const rp = s.pos.clone().addScaledVector(s.right, halfW + 1.8);
    skirtPos.push(
      lp.x, lp.y - 0.06, lp.z,
      lp.x - s.right.x * 5, lp.y - 14, lp.z - s.right.z * 5,
      rp.x, rp.y - 0.06, rp.z,
      rp.x + s.right.x * 5, rp.y - 14, rp.z + s.right.z * 5
    );
    skirtUvs.push(uDist, 1, uDist, 0, uDist, 1, uDist, 0);
    if (i < SAMPLES) {
      const base = i * 4;
      // Left skirt
      skirtIdx.push(base, base + 4, base + 1, base + 1, base + 4, base + 5);
      // Right skirt
      skirtIdx.push(base + 2, base + 3, base + 6, base + 3, base + 7, base + 6);
    }
  }
  const skirtGeo = new THREE.BufferGeometry();
  skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtPos, 3));
  skirtGeo.setAttribute('uv', new THREE.Float32BufferAttribute(skirtUvs, 2));
  skirtGeo.setIndex(skirtIdx);
  skirtGeo.computeVertexNormals();
  skirtGeo.computeTangents();
  disposables.push(skirtGeo);

  const skirtSurface = createOrganicSurfaceTextures(
    trackId === 'canyon' ? 'sandstone' : 'rock',
    trackId === 'canyon' ? '#f97316' : trackId === 'midnight' ? '#5b21b6' : trackId === 'coastal' ? '#38bdf8' : '#34d399',
    maxAnisotropy,
    1,
    1
  );
  disposables.push(skirtSurface);
  const skirtMat = new THREE.MeshStandardMaterial({
    map: skirtSurface.map,
    roughnessMap: skirtSurface.roughnessMap,
    normalMap: skirtSurface.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.62,
    metalness: 0.12,
    side: THREE.DoubleSide,
  });
  applyWorldNoiseBreakup(skirtMat, `skirt_${trackId}`, {
    macroScale: 0.028,
    midScale: 0.14,
    grainScale: 1.1,
    strength: 0.28,
    tintStrength: 0.08,
    strataStrength: trackId === 'canyon' ? 0.55 : 0.15,
    strataFreq: 0.28,
  });
  disposables.push(skirtMat);
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.receiveShadow = true;
  group.add(skirtMesh);

  // --- 3. Rumble Curbs & Guardrail Barriers ---
  const curbTex = createCurbTexture(trackId, maxAnisotropy);
  disposables.push(curbTex);

  const curbMat = new THREE.MeshStandardMaterial({
    map: curbTex.map,
    roughnessMap: curbTex.roughnessMap,
    normalMap: curbTex.normalMap,
    emissive: spec.isNight ? new THREE.Color('#ffffff') : new THREE.Color('#28080e'),
    emissiveMap: curbTex.emissiveMap,
    emissiveIntensity: spec.isNight ? 1.65 : 0.32,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughness: spec.isNight ? 0.45 : 0.62,
    metalness: spec.isNight ? 0.22 : 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  applyWorldNoiseBreakup(curbMat, `curb_${trackId}`, {
    macroScale: 0.04,
    midScale: 0.22,
    grainScale: 1.8,
    strength: spec.isNight ? 0.10 : 0.16,
    tintStrength: 0.03,
  });
  disposables.push(curbMat);

  const railSurface = createOrganicSurfaceTextures('metal', trackId === 'midnight' ? '#243044' : '#3a4658', maxAnisotropy, 4, 1);
  const postSurface = createOrganicSurfaceTextures('metal', '#1f2937', maxAnisotropy, 1, 2);
  disposables.push(railSurface, postSurface);

  const railMat = new THREE.MeshStandardMaterial({
    map: railSurface.map,
    roughnessMap: railSurface.roughnessMap,
    normalMap: railSurface.normalMap,
    color: trackId === 'midnight' ? '#1e293b' : '#475569',
    roughness: 0.68,
    metalness: 0.88,
    envMapIntensity: 1.65,
  });
  disposables.push(railMat);

  const railCapMat = new THREE.MeshStandardMaterial({
    color: '#cbd5e1',
    roughness: 0.18,
    metalness: 0.92,
    envMapIntensity: 1.85,
  });
  disposables.push(railCapMat);

  const postMat = new THREE.MeshStandardMaterial({
    color: trackId === 'midnight' ? '#0f172a' : '#334155',
    roughness: 0.28,
    metalness: 0.82,
  });
  disposables.push(postMat);

  const buildSideRibbon = (innerOffset: number, outerOffset: number, yLiftInner: number, yLiftOuter: number, mat: THREE.Material, vScale: number) => {
    const p: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const s = samples[i % SAMPLES];
      const v = (i === SAMPLES ? totalLength : s.dist) / vScale;
      const p1 = s.pos.clone().addScaledVector(s.right, innerOffset).addScaledVector(s.up, yLiftInner);
      const p2 = s.pos.clone().addScaledVector(s.right, outerOffset).addScaledVector(s.up, yLiftOuter);
      p.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      uv.push(0, v, 1, v);
      if (i < SAMPLES) {
        const a = i * 2;
        if (outerOffset > innerOffset) {
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        } else {
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    disposables.push(g);
    const m = new THREE.Mesh(g, mat);
    m.receiveShadow = true;
    return m;
  };

  // Left & Right alternating racing rumble curbs
  group.add(buildSideRibbon(-halfW + 0.10, -halfW - 1.38, 0.035, 0.17, curbMat, 6));
  group.add(buildSideRibbon(halfW - 0.10, halfW + 1.38, 0.035, 0.17, curbMat, 6));

  // Continuous sleek brushed metallic guardrails (vertical walls anchored flush to curb)
  const buildBarrierWall = (offset: number, height: number) => {
    const p: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const s = samples[i % SAMPLES];
      const v = (i === SAMPLES ? totalLength : s.dist) / 10;
      const baseP = s.pos.clone().addScaledVector(s.right, offset).addScaledVector(s.up, -0.04);
      const topP = baseP.clone().addScaledVector(s.up, height + 0.09);
      p.push(baseP.x, baseP.y, baseP.z, topP.x, topP.y, topP.z);
      uv.push(0, v, 1, v);
      if (i < SAMPLES) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    disposables.push(g);
    const mat = railMat.clone();
    mat.side = THREE.DoubleSide;
    disposables.push(mat);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = false;
    m.receiveShadow = true;
    return m;
  };

  const barrierDist = halfW + 1.55;
  group.add(buildBarrierWall(-barrierDist, 0.92));
  group.add(buildBarrierWall(barrierDist, 0.92));

  // Sleek metallic guardrail top cap bevel strips
  group.add(buildSideRibbon(-barrierDist + 0.09, -barrierDist - 0.14, 0.98, 0.98, railCapMat, 8));
  group.add(buildSideRibbon(barrierDist - 0.09, barrierDist + 0.14, 0.98, 0.98, railCapMat, 8));

  // Floating Holographic Neon Energy Barriers hovering above both guardrails
  const holoBarrierUniforms = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3(0, 0, 0) },
    uColorA: { value: new THREE.Color(trackId === 'canyon' ? '#ffb703' : '#00e5ff') },
    uColorB: { value: new THREE.Color(trackId === 'midnight' ? '#ff2ec4' : trackId === 'canyon' ? '#ff3c6a' : '#3b82f6') },
    uIntensity: { value: spec.isNight ? 1.55 : 1.08 },
  };
  const holoBarrierMat = new THREE.ShaderMaterial({
    uniforms: holoBarrierUniforms,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      void main() {
        float y = vUv.x;
        // Softly feathered floating energy ribbon edges (bottom anchor glow + fading top edge)
        float bottomEdge = smoothstep(0.0, 0.16, y);
        float topEdge = 1.0 - smoothstep(0.72, 1.0, y);
        float baseRim = exp(-y * 10.0) * 1.4;
        float topRim = exp(-pow((y - 0.92) * 16.0, 2.0)) * 0.85;

        // Scrolling diagonal holographic chevron stripes + fine scanlines
        float diag = fract(vUv.y * 0.85 - uTime * 0.85 - abs(y - 0.45) * 0.65);
        float chev = smoothstep(0.68, 0.94, diag) * 0.72;
        float scan = 0.55 + 0.45 * sin(y * 70.0 - uTime * 4.5);
        float postGrid = smoothstep(0.92, 0.99, sin(vUv.y * 12.56637) * 0.5 + 0.5) * 0.45;

        // Dynamic proximity energy pulse when the car zooms past the barrier
        float distXZ = distance(vWorldPos.xz, uPlayerPos.xz);
        float prox = exp(-(distXZ * distXZ) / 760.0);
        float wave = 0.5 + 0.5 * sin(distXZ * 0.42 - uTime * 11.0);
        float proxPulse = prox * (0.75 + 0.95 * wave);

        vec3 col = mix(uColorA, uColorB, smoothstep(0.0, 1.0, y) * 0.65 + 0.25 * sin(vUv.y * 0.25 - uTime * 1.5));
        float energy = (baseRim + topRim + (chev + postGrid + 0.16) * bottomEdge * topEdge * scan);
        energy *= (1.0 + proxPulse * 2.2);

        float alpha = clamp((energy * 0.42 + proxPulse * 0.35) * (bottomEdge * 0.85 + 0.15), 0.0, 0.95);
        if (alpha < 0.015) discard;
        gl_FragColor = vec4(col * (uIntensity * (0.65 + energy * 0.72 + proxPulse * 1.4)), alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  disposables.push(holoBarrierMat);

  const buildHoloEnergyWall = (offset: number, yBottom: number, yTop: number) => {
    const p: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const s = samples[i % SAMPLES];
      const v = (i === SAMPLES ? totalLength : s.dist) / 7.5;
      const bP = s.pos.clone().addScaledVector(s.right, offset).addScaledVector(s.up, yBottom);
      const tP = s.pos.clone().addScaledVector(s.right, offset).addScaledVector(s.up, yTop);
      p.push(bP.x, bP.y, bP.z, tP.x, tP.y, tP.z);
      uv.push(0, v, 1, v);
      if (i < SAMPLES) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    disposables.push(g);
    const mesh = new THREE.Mesh(g, holoBarrierMat);
    mesh.renderOrder = 3;
    return mesh;
  };
  group.add(buildHoloEnergyWall(-(barrierDist - 0.04), 1.12, 2.04));
  group.add(buildHoloEnergyWall(barrierDist - 0.04, 1.12, 2.04));

  // --- 3b. Glowing Animated Directional Road Chevron Strips & Distance Markers ---
  const chevCanvas = document.createElement('canvas');
  chevCanvas.width = 128;
  chevCanvas.height = 512;
  const chCtx = chevCanvas.getContext('2d')!;
  chCtx.clearRect(0, 0, 128, 512);
  const chHexA = trackId === 'canyon' ? '#ffbe0b' : '#00e5ff';
  const chHexB = trackId === 'midnight' ? '#ff2ec4' : trackId === 'canyon' ? '#ff595e' : '#38bdf8';
  // Subtle edge runner lines
  chCtx.fillStyle = trackId === 'midnight' ? 'rgba(0,229,255,0.28)' : 'rgba(255,255,255,0.18)';
  chCtx.fillRect(6, 0, 4, 512);
  chCtx.fillRect(118, 0, 4, 512);
  // Crisp glowing forward-pointing speedstorm chevrons
  for (let ci = 0; ci < 2; ci++) {
    const cy = 128 + ci * 256;
    const grad = chCtx.createLinearGradient(0, cy - 60, 0, cy + 75);
    grad.addColorStop(0, chHexA);
    grad.addColorStop(1, chHexB);
    chCtx.strokeStyle = grad;
    chCtx.lineWidth = 14;
    chCtx.lineCap = 'round';
    chCtx.lineJoin = 'round';
    chCtx.beginPath();
    chCtx.moveTo(22, cy + 44);
    chCtx.lineTo(64, cy - 30);
    chCtx.lineTo(106, cy + 44);
    chCtx.stroke();

    chCtx.strokeStyle = 'rgba(255,255,255,0.62)';
    chCtx.lineWidth = 4;
    chCtx.beginPath();
    chCtx.moveTo(32, cy + 36);
    chCtx.lineTo(64, cy - 18);
    chCtx.lineTo(96, cy + 36);
    chCtx.stroke();
  }
  const chevronStripTex = new THREE.CanvasTexture(chevCanvas);
  chevronStripTex.colorSpace = THREE.SRGBColorSpace;
  chevronStripTex.wrapS = THREE.ClampToEdgeWrapping;
  chevronStripTex.wrapT = THREE.RepeatWrapping;
  chevronStripTex.anisotropy = maxAnisotropy;
  const chevronStripMat = new THREE.MeshBasicMaterial({
    map: chevronStripTex,
    color: new THREE.Color('#ffffff').multiplyScalar(spec.isNight ? 1.85 : 1.15),
    transparent: true,
    opacity: spec.isNight ? 0.62 : 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  disposables.push(chevronStripTex, chevronStripMat);
  const leftChevRibbon = buildSideRibbon(-halfW * 0.56, -halfW * 0.34, 0.048, 0.048, chevronStripMat, 18);
  const rightChevRibbon = buildSideRibbon(halfW * 0.34, halfW * 0.56, 0.048, 0.048, chevronStripMat, 18);
  leftChevRibbon.renderOrder = 2;
  rightChevRibbon.renderOrder = 2;
  group.add(leftChevRibbon, rightChevRibbon);

  // Stylized Distance Marker Strips painted across road surface every 150m + corner braking cues
  const makeDistanceMarkerMesh = (label: string, isBrakeZone: boolean, sample: TrackSample) => {
    const mc = document.createElement('canvas');
    mc.width = 512;
    mc.height = 96;
    const mctx = mc.getContext('2d')!;
    mctx.clearRect(0, 0, 512, 96);
    const barCol = isBrakeZone ? '#ff3b6b' : (trackId === 'canyon' ? '#fbbf24' : '#00e5ff');
    mctx.fillStyle = isBrakeZone ? 'rgba(255,59,107,0.22)' : 'rgba(15,23,42,0.26)';
    mctx.fillRect(0, 14, 512, 68);
    // Luminous outer edge ticks
    mctx.fillStyle = barCol;
    mctx.fillRect(0, 8, 96, 8);
    mctx.fillRect(416, 8, 96, 8);
    mctx.fillRect(0, 80, 96, 8);
    mctx.fillRect(416, 80, 96, 8);
    // Dashed threshold line
    for (let lx = 112; lx < 400; lx += 36) {
      mctx.fillStyle = isBrakeZone ? 'rgba(255,59,107,0.85)' : 'rgba(241,245,249,0.58)';
      mctx.fillRect(lx, 44, 20, 8);
    }
    // Crisp high-contrast distance numerals near left & right lane borders
    mctx.fillStyle = isBrakeZone ? '#fff1f2' : '#e2e8f0';
    mctx.font = 'bold 40px "Chakra Petch", sans-serif';
    mctx.textAlign = 'center';
    mctx.textBaseline = 'middle';
    mctx.fillText(label, 64, 50);
    mctx.fillText(label, 448, 50);

    const mTex = new THREE.CanvasTexture(mc);
    mTex.colorSpace = THREE.SRGBColorSpace;
    mTex.anisotropy = maxAnisotropy;
    const mGeo = new THREE.PlaneGeometry(spec.roadWidth - 0.8, 3.0);
    const mMat = new THREE.MeshBasicMaterial({
      map: mTex,
      color: new THREE.Color('#ffffff').multiplyScalar(isBrakeZone ? (spec.isNight ? 1.75 : 1.25) : 1.0),
      transparent: true,
      opacity: isBrakeZone ? 0.82 : 0.64,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    disposables.push(mTex, mGeo, mMat);
    const mMesh = new THREE.Mesh(mGeo, mMat);
    mMesh.position.copy(sample.pos).addScaledVector(sample.up, 0.056);
    const flatFwd = sample.tangent.clone().normalize();
    const rotMat = new THREE.Matrix4().makeBasis(sample.right, flatFwd, sample.up);
    mMesh.quaternion.setFromRotationMatrix(rotMat);
    mMesh.renderOrder = 2;
    group.add(mMesh);
  };

  // Circuit distance markers every 150m
  const markerSpacing = 150;
  let nextMarkerDist = markerSpacing;
  for (let i = 0; i < SAMPLES; i++) {
    const s = samples[i];
    if (s.dist >= nextMarkerDist && s.dist < totalLength - 70) {
      const mVal = Math.round(nextMarkerDist / 50) * 50;
      makeDistanceMarkerMesh(`${mVal}M`, false, s);
      nextMarkerDist += markerSpacing;
    }
  }

  // Sharp-corner braking approach markers (100M & 50M before sharp bends)
  const placedBrakeIndices: number[] = [];
  for (let i = 18; i < SAMPLES - 6; i++) {
    const cur = Math.abs(samples[i].curvature);
    const prev = Math.abs(samples[(i - 4 + SAMPLES) % SAMPLES].curvature);
    if (cur > 0.052 && prev <= 0.042) {
      if (placedBrakeIndices.some((pi) => Math.abs(pi - i) < 28)) continue;
      placedBrakeIndices.push(i);
      const entryDist = samples[i].dist;
      const targets: Array<[number, string]> = [[50, '50M'], [100, '100M']];
      for (const [backDist, lbl] of targets) {
        const wantDist = entryDist - backDist;
        if (wantDist < 55) continue;
        let matchIdx = i;
        while (matchIdx > 0 && samples[matchIdx].dist > wantDist) matchIdx--;
        makeDistanceMarkerMesh(lbl, true, samples[matchIdx]);
      }
    }
  }

  // Soft dark contact shadow strips directly beneath left & right roadside barriers
  const barrierShadowTex = createBarrierShadowTexture();
  const barrierShadowMat = new THREE.MeshBasicMaterial({
    map: barrierShadowTex,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  disposables.push(barrierShadowTex, barrierShadowMat);
  const leftBarShadow = buildSideRibbon(-barrierDist + 1.35, -barrierDist - 0.95, 0.045, 0.045, barrierShadowMat, 8);
  const rightBarShadow = buildSideRibbon(barrierDist - 1.35, barrierDist + 0.95, 0.045, 0.045, barrierShadowMat, 8);
  leftBarShadow.renderOrder = 1;
  rightBarShadow.renderOrder = 1;
  group.add(leftBarShadow, rightBarShadow);

  // Guardrail posts (InstancedMesh)
  const postStep = 4;
  const postCount = Math.floor(SAMPLES / postStep) * 2;
  const postGeo = new THREE.BoxGeometry(0.18, 1.15, 0.18);
  disposables.push(postGeo);
  const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);
  postInst.castShadow = false;
  const dummy = new THREE.Object3D();
  let pIdx = 0;
  for (let i = 0; i < SAMPLES; i += postStep) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      if (pIdx >= postCount) break;
      dummy.position.copy(s.pos).addScaledVector(s.right, side * (barrierDist + 0.12)).addScaledVector(s.up, 0.55);
      dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postInst.setMatrixAt(pIdx++, dummy.matrix);
    }
  }
  postInst.instanceMatrix.needsUpdate = true;
  postInst.computeBoundingSphere();
  group.add(postInst);

  // Subtle glowing reflector strips on Midnight barrier edges
  if (spec.isNight) {
    const refGeo = new THREE.BoxGeometry(0.12, 0.14, 0.55);
    const refMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const refAmberMat = new THREE.MeshBasicMaterial({ color: '#f59e0b' });
    disposables.push(refGeo, refMat, refAmberMat);
    const countPerSide = Math.floor(SAMPLES / 4);
    const leftRef = new THREE.InstancedMesh(refGeo, refMat, countPerSide);
    const rightRef = new THREE.InstancedMesh(refGeo, refAmberMat, countPerSide);
    let idxR = 0;
    for (let i = 0; i < SAMPLES && idxR < countPerSide; i += 4) {
      const s = samples[i];
      dummy.position.copy(s.pos).addScaledVector(s.right, -(barrierDist - 0.08)).addScaledVector(s.up, 0.65);
      dummy.rotation.set(0, Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.updateMatrix();
      leftRef.setMatrixAt(idxR, dummy.matrix);

      dummy.position.copy(s.pos).addScaledVector(s.right, barrierDist - 0.08).addScaledVector(s.up, 0.65);
      dummy.updateMatrix();
      rightRef.setMatrixAt(idxR, dummy.matrix);
      idxR++;
    }
    leftRef.instanceMatrix.needsUpdate = true;
    rightRef.instanceMatrix.needsUpdate = true;
    leftRef.computeBoundingSphere();
    rightRef.computeBoundingSphere();
    group.add(leftRef, rightRef);
  }

  // Turn warning chevron boards on sharp corners
  const chevronTex = createChevronSignTexture(maxAnisotropy);
  const chevronGeo = new THREE.BoxGeometry(1.8, 1.35, 0.15);
  const chevronMat = new THREE.MeshStandardMaterial({
    map: chevronTex,
    emissive: spec.isNight ? new THREE.Color('#f59e0b') : new THREE.Color('#3d2500'),
    emissiveIntensity: spec.isNight ? 0.9 : 0.25,
    roughness: 0.4,
  });
  disposables.push(chevronTex, chevronGeo, chevronMat);

  for (let i = 0; i < SAMPLES; i += 5) {
    const s = samples[i];
    if (Math.abs(s.curvature) > 0.055) {
      const outside = s.curvature > 0 ? -1 : 1;
      const sign = new THREE.Mesh(chevronGeo, chevronMat);
      sign.position.copy(s.pos).addScaledVector(s.right, outside * (barrierDist + 1.0)).addScaledVector(s.up, 2.05);
      sign.lookAt(s.pos.clone().addScaledVector(s.tangent, -12).addScaledVector(s.up, 1.8));
      group.add(sign);
    }
  }

  // --- 4. Start / Finish Gantry & Starting Lights (skipped in Open-World Traffic mode) ---
  const startLightMeshes: THREE.Mesh[] = [];
  if (!isOpenTraffic) {
  const startS = samples[0];
  const gantryGroup = new THREE.Group();
  gantryGroup.position.copy(startS.pos);
  const startYaw = Math.atan2(startS.tangent.x, startS.tangent.z);
  gantryGroup.rotation.y = startYaw;

  const trussSurface = createOrganicSurfaceTextures('metal', '#283040', maxAnisotropy, 2, 2);
  disposables.push(trussSurface);
  const trussMat = new THREE.MeshStandardMaterial({
    map: trussSurface.map,
    roughnessMap: trussSurface.roughnessMap,
    bumpMap: trussSurface.bumpMap,
    bumpScale: 0.05,
    metalness: 0.76,
    roughness: 1.0,
  });
  applyWorldNoiseBreakup(trussMat, `truss_${trackId}`, {
    macroScale: 0.06,
    midScale: 0.25,
    grainScale: 2.0,
    strength: 0.22,
  });
  const pillarGeo = new THREE.BoxGeometry(1.1, 8.6, 1.1);
  const beamGeo = new THREE.BoxGeometry(spec.roadWidth + 4.4, 2.2, 1.2);
  const bannerTex = createStartBannerTexture(maxAnisotropy);
  const bannerGeo = new THREE.PlaneGeometry(spec.roadWidth + 2.6, 2.4);
  const bannerMat = new THREE.MeshStandardMaterial({
    map: bannerTex,
    emissive: '#ffffff',
    emissiveMap: bannerTex,
    emissiveIntensity: spec.isNight ? 0.85 : 0.22,
    roughness: 0.35,
  });
  disposables.push(trussMat, pillarGeo, beamGeo, bannerTex, bannerGeo, bannerMat);

  const pLeft = new THREE.Mesh(pillarGeo, trussMat);
  pLeft.position.set(-(halfW + 2.0), 4.3, 0);
  const pRight = new THREE.Mesh(pillarGeo, trussMat);
  pRight.position.set(halfW + 2.0, 4.3, 0);
  const beam = new THREE.Mesh(beamGeo, trussMat);
  beam.position.set(0, 8.2, 0);

  const bannerFront = new THREE.Mesh(bannerGeo, bannerMat);
  bannerFront.position.set(0, 8.2, 0.65);
  const bannerBack = new THREE.Mesh(bannerGeo, bannerMat);
  bannerBack.position.set(0, 8.2, -0.65);
  bannerBack.rotation.y = Math.PI;

  gantryGroup.add(pLeft, pRight, beam, bannerFront, bannerBack);

  // Starting Grid Checkered Strip painted flat on asphalt (y offset +0.04)
  const gridStripGeo = new THREE.PlaneGeometry(spec.roadWidth - 1.2, 2.4);
  const gridCanvas = document.createElement('canvas');
  gridCanvas.width = 512;
  gridCanvas.height = 64;
  const gCtx = gridCanvas.getContext('2d')!;
  for (let gx = 0; gx < 512; gx += 32) {
    for (let gy = 0; gy < 64; gy += 32) {
      gCtx.fillStyle = ((gx + gy) / 32) % 2 === 0 ? '#f8fafc' : '#111827';
      gCtx.fillRect(gx, gy, 32, 32);
    }
  }
  const gridTex = new THREE.CanvasTexture(gridCanvas);
  gridTex.colorSpace = THREE.SRGBColorSpace;
  gridTex.anisotropy = maxAnisotropy;
  const gridMat = new THREE.MeshStandardMaterial({
    map: gridTex,
    roughness: 0.7,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const gridStrip = new THREE.Mesh(gridStripGeo, gridMat);
  gridStrip.rotation.x = -Math.PI / 2;
  gridStrip.position.y = 0.05;
  gantryGroup.add(gridStrip);
  disposables.push(gridStripGeo, gridTex, gridMat);

  // Countdown light pods mounted on gantry underside facing the starting grid
  const lightGeo = new THREE.CircleGeometry(0.36, 16);
  disposables.push(lightGeo);
  for (let li = 0; li < 4; li++) {
    const lMat = new THREE.MeshBasicMaterial({ color: '#1e293b' });
    disposables.push(lMat);
    const bulb = new THREE.Mesh(lightGeo, lMat);
    bulb.position.set(-2.4 + li * 1.6, 6.75, -0.66);
    bulb.rotation.y = Math.PI;
    gantryGroup.add(bulb);
    startLightMeshes.push(bulb);
  }

  group.add(gantryGroup);
  }

  // --- 5. Animated Boost Pads ---
  const boostTexture = createBoostPadTexture(maxAnisotropy);
  const boostPadGeo = new THREE.PlaneGeometry(4.6, 14.5);
  const boostPadMat = new THREE.MeshBasicMaterial({
    map: boostTexture,
    transparent: true,
    opacity: 0.92,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    depthWrite: false,
  });
  disposables.push(boostTexture, boostPadGeo, boostPadMat);

  const boostPads: BoostPad[] = [];
  if (!isOpenTraffic) for (const [bt, latFrac] of BOOST_PAD_LAYOUT[trackId]) {
    const sIdx = Math.floor(((bt % 1) + 1) % 1 * SAMPLES) % SAMPLES;
    const s = samples[sIdx];
    const lateral = latFrac * spec.roadWidth;
    const padPos = s.pos.clone().addScaledVector(s.right, lateral).addScaledVector(s.up, 0.08);
    const pad = new THREE.Mesh(boostPadGeo, boostPadMat);
    pad.position.copy(padPos);
    const mat4 = new THREE.Matrix4().makeBasis(s.right, s.up, s.tangent.clone().negate());
    pad.quaternion.setFromRotationMatrix(mat4);
    pad.rotateX(-Math.PI / 2);
    group.add(pad);

    // Subtle side beacon bars
    const beaconGeo = new THREE.BoxGeometry(0.18, 0.85, 0.18);
    const beaconMat = new THREE.MeshBasicMaterial({ color: '#22d3ee' });
    disposables.push(beaconGeo, beaconMat);
    for (const bs of [-1, 1]) {
      const b = new THREE.Mesh(beaconGeo, beaconMat);
      b.position.copy(padPos).addScaledVector(s.right, bs * 2.55).addScaledVector(s.up, 0.42);
      group.add(b);
    }

    boostPads.push({
      t: bt,
      lateral,
      halfLength: 8.2,
      halfWidth: 2.8,
      pos: padPos,
      tangent: s.tangent.clone(),
      right: s.right.clone(),
    });
  }

  // --- 6. Undulating Rolling Hills, Layered Contours & Vibrant Stylized Terrain ---
  const terrainTex = createTerrainTexture(trackId, maxAnisotropy);
  const terrainSize = 2200;
  const terrainSegs = 128;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs);
  terrainGeo.rotateX(-Math.PI / 2);

  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
  // Center terrain around track midpoint
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  // Pre-subsample road points for fast terrain sculpting
  const sculptSamples: TrackSample[] = [];
  for (let i = 0; i < SAMPLES; i += 3) sculptSamples.push(samples[i]);

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i) + centerX;
    const vz = tPos.getZ(i) + centerZ;

    // Find closest road sample
    let minDistSq = Infinity;
    let roadY = 6;
    for (let j = 0; j < sculptSamples.length; j++) {
      const sp = sculptSamples[j].pos;
      const dx = vx - sp.x;
      const dz = vz - sp.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDistSq) {
        minDistSq = dSq;
        roadY = sp.y;
      }
    }
    const dist = Math.sqrt(minDistSq);

    // Multi-octave sweeping rolling hills + gentle layered terrace contours
    const n1 = Math.sin(vx * 0.0072 + Math.cos(vz * 0.0041) * 0.9) * Math.cos(vz * 0.0068);
    const n2 = Math.sin((vx * 0.014 + vz * 0.012) + 0.8) * 0.52;
    const n3 = Math.cos(vx * 0.026 - vz * 0.021) * 0.28;
    const n4 = Math.sin(vx * 0.048 + vz * 0.039) * 0.12;
    const rolling = n1 + n2 + n3 + n4;
    const ridgeWave = Math.abs(n1 * 0.7 + n2 * 0.5);

    let naturalH = 0;
    if (trackId === 'alpine') {
      const midHill = THREE.MathUtils.smoothstep(dist, 28, 185);
      const outerRim = THREE.MathUtils.smoothstep(dist, 120, 420);
      const contour = Math.sin((rolling + 1.0) * 6.5) * 2.4;
      naturalH = roadY - 2.2
        + (rolling * 14 + ridgeWave * 36 + contour) * midHill
        + (Math.abs(rolling) * 48 + outerRim * 82) * outerRim;
    } else if (trackId === 'coastal') {
      // Ocean bay opens on the East; rolling turquoise-emerald headlands rise inland
      if (vx > maxX - 58) {
        const drop = THREE.MathUtils.smoothstep(vx, maxX - 58, maxX + 115);
        naturalH = THREE.MathUtils.lerp(roadY - 2.5, -18, drop);
      } else {
        const hill = THREE.MathUtils.smoothstep(dist, 26, 210);
        const contour = Math.sin((rolling + 1.2) * 5.2) * 2.0;
        naturalH = roadY - 2.2 + (rolling * 12 + ridgeWave * 42 + contour) * hill;
      }
    } else if (trackId === 'canyon') {
      const mesa = THREE.MathUtils.smoothstep(dist, 34, 240);
      const rawMesa = Math.max(0, rolling * 0.75 + 0.55);
      // Layered desert dunes + sculpted stepped sandstone terraces
      const stepped = Math.floor(rawMesa * 5.0) / 5.0 * 74 + rawMesa * 18;
      naturalH = roadY - 2.8 + stepped * mesa;
    } else {
      // Midnight Tokyo Bay: contoured low twilight hills beyond the bay waters
      const bayRim = THREE.MathUtils.smoothstep(dist, 260, 560);
      naturalH = -4.2 + Math.sin(vx * 0.011) * Math.cos(vz * 0.011) * 1.4 + bayRim * (28 + ridgeWave * 42);
    }

    // Smooth blend right next to road so terrain NEVER pokes through asphalt
    const roadClear = THREE.MathUtils.smoothstep(dist, halfW + 7, halfW + 44);
    const finalY = THREE.MathUtils.lerp(roadY - 0.9, naturalH, roadClear);

    tPos.setX(i, vx);
    tPos.setY(i, finalY);
    tPos.setZ(i, vz);
  }

  terrainGeo.computeVertexNormals();

  // Stylized elevation, slope & topographic contour vertex coloring
  const tNorm = terrainGeo.attributes.normal as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);
  const tc = new THREE.Color();
  const tcA = new THREE.Color();
  const tcB = new THREE.Color();
  const tcC = new THREE.Color();
  const tcSlope = new THREE.Color();

  if (trackId === 'alpine') {
    tcA.set('#129660'); // Rich emerald valley grass
    tcB.set('#1fc9a6'); // Vibrant turquoise stylized hill swells
    tcC.set('#84d957'); // Sunlit spring meadow crests
    tcSlope.set('#7a435a'); // Terracotta-violet cliff banks
  } else if (trackId === 'coastal') {
    tcA.set('#e8c87e'); // Warm coastal shore sand
    tcB.set('#18be96'); // Luminous turquoise turf
    tcC.set('#30d47e'); // Emerald headland grass
    tcSlope.set('#b85d44'); // Warm coastal sandstone slopes
  } else if (trackId === 'canyon') {
    tcA.set('#8f3958'); // Deep violet-terracotta gully base
    tcB.set('#d9673c'); // Vibrant terracotta mesa floor
    tcC.set('#f2b55c'); // Warm sunlit gold sandstone ridges
    tcSlope.set('#a8464c');
  } else {
    tcA.set('#18193d');
    tcB.set('#1e3a5f');
    tcC.set('#3b286b');
    tcSlope.set('#2c2259');
  }

  for (let i = 0; i < tPos.count; i++) {
    const vy = tPos.getY(i);
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i);
    const upDot = Math.max(0, tNorm.getY(i));
    const hT = THREE.MathUtils.clamp((vy - 2) / 58, 0, 1);
    const waveMix = Math.sin(vx * 0.011 + vz * 0.009) * 0.5 + 0.5;
    const contourBand = Math.sin(vy * 0.24) * 0.045;

    tc.copy(tcA).lerp(tcB, THREE.MathUtils.clamp(hT * 0.9 + waveMix * 0.35, 0, 1));
    tc.lerp(tcC, THREE.MathUtils.smoothstep(hT, 0.38, 0.88) * 0.72);
    // Crisp terracotta/violet color shift on steeper hill slopes
    const slopeMask = THREE.MathUtils.smoothstep(upDot, 0.88, 0.56);
    tc.lerp(tcSlope, slopeMask * 0.85);
    tc.offsetHSL(0, contourBand * 0.4, contourBand);

    tColors[i * 3] = tc.r;
    tColors[i * 3 + 1] = tc.g;
    tColors[i * 3 + 2] = tc.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));
  disposables.push(terrainTex, terrainGeo);

  const terrainMat = new THREE.MeshStandardMaterial({
    map: terrainTex.map,
    roughnessMap: terrainTex.roughnessMap,
    normalMap: terrainTex.normalMap,
    vertexColors: true,
    normalScale: new THREE.Vector2(
      trackId === 'canyon' ? 1.55 : trackId === 'alpine' ? 1.15 : 0.95,
      trackId === 'canyon' ? 1.55 : trackId === 'alpine' ? 1.15 : 0.95
    ),
    roughness: trackId === 'midnight' ? 0.62 : 0.88,
    metalness: trackId === 'midnight' ? 0.08 : 0.02,
  });
  applyWorldNoiseBreakup(terrainMat, `terrain_${trackId}`, {
    macroScale: 0.011,
    midScale: 0.06,
    grainScale: 0.52,
    strength: trackId === 'midnight' ? 0.18 : 0.16,
    tintStrength: trackId === 'canyon' ? 0.08 : 0.06,
    roughnessStrength: 0.14,
    strataStrength: trackId === 'canyon' ? 0.48 : trackId === 'alpine' ? 0.18 : trackId === 'coastal' ? 0.10 : 0,
    strataFreq: 0.09,
  });
  disposables.push(terrainMat);
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  loadManagedTex(`./assets/textures/terrain_${trackId}.png`, true, 22, 22, (tex) => {
    terrainMat.map = tex;
  });

  // --- 6b. Reusable Multi-Tiered Faceted Stylized Rock Cliff & Plateau Builder ---
  // Replaces smooth cone/pyramid peaks with crisp flat-shaded beveled terraces
  // colored with terracotta/violet bases -> sunlit gold/sandstone ridges -> misty peak snow highlights.
  const buildStylizedCliffMassif = (
    seed: number,
    baseRadius: number,
    height: number,
    tiers: number,
    isDistantPeak: boolean,
    plateauRatio = 0.42
  ): THREE.BufferGeometry => {
    const radialSegs = isDistantPeak ? 12 : 11;
    const heightSegs = Math.max(8, tiers * 3);
    const raw = new THREE.CylinderGeometry(baseRadius * plateauRatio, baseRadius, height, radialSegs, heightSegs, false);
    raw.translate(0, height * 0.5, 0);

    const pos = raw.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const rOrig = Math.sqrt(vx * vx + vz * vz);
      const hN = THREE.MathUtils.clamp(vy / height, 0, 1);
      if (rOrig < 0.001) {
        // Crown slightly faceted on summit plateau instead of needle tip
        const crownLift = isDistantPeak ? height * 0.08 : height * 0.025;
        pos.setY(i, vy + crownLift);
        continue;
      }
      const ang = Math.atan2(vz, vx);

      // Quantized multi-tiered rock ledges with crisp beveled transitions
      const tierPhase = hN * tiers;
      const tierFrac = tierPhase - Math.floor(tierPhase);
      const bevelStep = Math.floor(tierPhase) + THREE.MathUtils.smoothstep(tierFrac, 0.08, 0.34);
      const terraceT = bevelStep / tiers;
      const shelfScale = 1.0 + (0.095 - (terraceT - hN) * 0.58);

      // Strong faceted vertical ridges / cliff spurs & angular fissures
      const spur1 = Math.sin(ang * 3 + seed * 1.7 + Math.floor(tierPhase) * 0.55) * 0.22;
      const spur2 = Math.cos(ang * 5 - seed * 2.3 + hN * 1.4) * 0.12;
      const fissure = -Math.pow(Math.max(0, Math.sin(ang * 4 + seed * 0.9)), 6.0) * 0.16;
      const talus = hN < 0.22 ? 1.0 + (0.22 - hN) * 1.5 : 1.0;

      // Keep top cap tilted dynamically like a real eroded massif
      const tiltY = Math.sin(ang + seed) * (hN > 0.72 ? height * 0.055 * (hN - 0.72) / 0.28 : 0);
      const radMult = THREE.MathUtils.clamp((shelfScale + spur1 + spur2 + fissure) * talus, 0.55, 1.75);

      pos.setXYZ(i, vx * radMult, vy + tiltY + Math.cos(ang * 3 + seed) * 2.5 * (1 - hN), vz * radMult);
    }

    // Convert to non-indexed so every triangle facet gets sharp beveled normal + crisp flat-shaded color
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.computeVertexNormals();

    const nPos = geo.attributes.position as THREE.BufferAttribute;
    const nNorm = geo.attributes.normal as THREE.BufferAttribute;
    const colors = new Float32Array(nPos.count * 3);

    const baseCol = new THREE.Color(
      trackId === 'midnight' ? '#24184a' :
      trackId === 'coastal' ? '#4f2c60' :
      trackId === 'canyon' ? '#6e284c' :
      '#5b2e5e'
    );
    const midTerra = new THREE.Color(
      trackId === 'midnight' ? '#4a2b7a' :
      trackId === 'coastal' ? '#c25b42' :
      trackId === 'canyon' ? '#d4583b' :
      '#b85240'
    );
    const upperGold = new THREE.Color(
      trackId === 'midnight' ? '#6d4db8' :
      trackId === 'coastal' ? '#f0c478' :
      trackId === 'canyon' ? '#f5b858' :
      '#edc06e'
    );
    const peakHighlight = new THREE.Color(
      trackId === 'midnight' ? '#6e84c9' :
      trackId === 'canyon' ? '#ffe8c2' :
      '#f2f7ff'
    );
    const strataDark = new THREE.Color(trackId === 'midnight' ? '#191438' : '#3e2348');
    const faceCol = new THREE.Color();

    for (let i = 0; i < nPos.count; i += 3) {
      const avgY = (nPos.getY(i) + nPos.getY(i + 1) + nPos.getY(i + 2)) / 3;
      const upDot = (nNorm.getY(i) + nNorm.getY(i + 1) + nNorm.getY(i + 2)) / 3;
      const hN = THREE.MathUtils.clamp(avgY / height, 0, 1);

      // Base terracotta/violet -> mid warm terracotta -> upper sunlit gold/sandstone
      faceCol.copy(baseCol).lerp(midTerra, THREE.MathUtils.smoothstep(hN, 0.06, 0.50));
      faceCol.lerp(upperGold, THREE.MathUtils.smoothstep(hN, 0.48, 0.86));

      // Strata geological bands across vertical cliff walls
      const band = Math.sin(hN * tiers * Math.PI * 2.0 + seed) * 0.5 + 0.5;
      if (upDot < 0.55) {
        faceCol.lerp(strataDark, (1 - band) * 0.24);
      } else {
        // Horizontal terrace ledges catch warm golden sunlit highlights (or turf/snow on upper shelves)
        faceCol.lerp(upperGold, 0.42);
      }

      // Subtle snow or misty atmospheric highlight on distant/upper peaks
      const snowLine = isDistantPeak ? 0.72 : 0.86;
      const peakMix = THREE.MathUtils.smoothstep(hN, snowLine, 0.99) * (isDistantPeak ? 0.88 : 0.65);
      const ledgeSnow = upDot > 0.62 ? THREE.MathUtils.smoothstep(hN, snowLine - 0.14, snowLine + 0.06) * 0.55 : 0;
      faceCol.lerp(peakHighlight, Math.min(1, Math.max(peakMix, ledgeSnow)));

      // Crisp faceted per-triangle color shift for stylized Disney Speedstorm polish
      const facetJitter = ((Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453) % 1);
      faceCol.offsetHSL(0, 0, (Math.abs(facetJitter) - 0.5) * 0.055);

      for (let k = 0; k < 3; k++) {
        colors[(i + k) * 3] = faceCol.r;
        colors[(i + k) * 3 + 1] = faceCol.g;
        colors[(i + k) * 3 + 2] = faceCol.b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  };

  const stylizedCliffMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.80,
    metalness: 0.04,
    flatShading: true,
  });
  disposables.push(stylizedCliffMat);

  // --- 7. Biome-Specific Water & Environmental Props ---
  let waterMesh: THREE.Mesh | null = null;
  if (trackId === 'coastal' || trackId === 'midnight' || trackId === 'alpine') {
    const waterY = trackId === 'alpine' ? -2.5 : trackId === 'coastal' ? -2.2 : -1.8;
    const wGeo = new THREE.PlaneGeometry(2400, 2400, 1, 1);
    wGeo.rotateX(-Math.PI / 2);
    const wTex = createOrganicSurfaceTextures(
      'snow',
      trackId === 'coastal' ? '#00d2ff' : trackId === 'alpine' ? '#0ea5e9' : '#2e1065',
      maxAnisotropy,
      26,
      26
    );
    disposables.push(wTex);
    const wMat = new THREE.MeshPhysicalMaterial({
      map: wTex.map,
      bumpMap: wTex.bumpMap,
      bumpScale: 0.22,
      roughness: trackId === 'midnight' ? 0.12 : 0.16,
      metalness: trackId === 'midnight' ? 0.62 : 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      envMapIntensity: trackId === 'midnight' ? 1.9 : 1.5,
    });
    applyWorldNoiseBreakup(wMat, `water_${trackId}`, {
      macroScale: 0.014,
      midScale: 0.08,
      grainScale: 0.5,
      strength: 0.22,
      tintStrength: 0.11,
      roughnessStrength: 0.16,
    });
    disposables.push(wGeo, wMat);
    waterMesh = new THREE.Mesh(wGeo, wMat);
    waterMesh.position.set(centerX, waterY, centerZ);
    group.add(waterMesh);
  }

  // Helper to check if a point is clear of the track roadbed
  const isClearOfTrack = (x: number, z: number, minClearance: number): boolean => {
    for (let j = 0; j < sculptSamples.length; j++) {
      const sp = sculptSamples[j].pos;
      const dx = x - sp.x;
      const dz = z - sp.z;
      if (dx * dx + dz * dz < minClearance * minClearance) return false;
    }
    return true;
  };

  // --- 7b. Reusable Sculpted Stylized Tree & Rock Cluster Builders (InstancedMesh) ---
  const applyFoliageWindSway = (mat: THREE.MeshStandardMaterial, key: string, amp: number, minV: number, maxV: number, axis: 'y' | 'z' = 'y') => {
    if (!timeUniform) return;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nuniform float uWindTime;`)
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float hFactor = smoothstep(${minV.toFixed(1)}, ${maxV.toFixed(1)}, position.${axis});
          float phase = uWindTime * 1.65 + instanceMatrix[3][0] * 0.14 + instanceMatrix[3][2] * 0.11;
          transformed.x += sin(phase) * ${amp.toFixed(2)} * hFactor;
          transformed.y += cos(phase * 1.15) * ${(amp * (axis === 'z' ? 0.55 : 0.08)).toFixed(2)} * hFactor;
          transformed.z += cos(phase * 0.84) * ${(amp * 0.65).toFixed(2)} * hFactor;`
        );
    };
    mat.customProgramCacheKey = () => `foliage_sway_${key}_${axis}_v2`;
  };

  const createCurvedTrunkGeo = (h: number, leanX: number, leanZ: number, rBase: number): THREE.BufferGeometry => {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(leanX * 0.45, h * 0.36, leanZ * 0.35),
      new THREE.Vector3(-leanX * 0.2, h * 0.72, leanZ * 0.65),
      new THREE.Vector3(leanX * 0.25, h, -leanZ * 0.15),
    ]);
    const tube = new THREE.TubeGeometry(curve, 8, rBase, 6, false);
    const pos = tube.attributes.position as THREE.BufferAttribute;
    const center = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const vy = pos.getY(i);
      const t = THREE.MathUtils.clamp(vy / h, 0, 1);
      curve.getPointAt(t, center);
      // Taper cleanly from flared roots at ground to narrow branch neck at crown
      const taper = 1.28 * (1 - t) + 0.42 * t;
      pos.setXYZ(
        i,
        center.x + (pos.getX(i) - center.x) * taper,
        vy,
        center.z + (pos.getZ(i) - center.z) * taper
      );
    }
    tube.computeVertexNormals();
    return tube;
  };

  const createPuffyClusterGeo = (radius: number, seedOffset: number): THREE.BufferGeometry => {
    const raw = new THREE.IcosahedronGeometry(radius, 1);
    const p = raw.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const z = p.getZ(i);
      const bump = 1.0 + Math.sin(x * 1.45 + seedOffset) * Math.cos(z * 1.35 - seedOffset) * 0.18 + Math.sin(y * 1.9) * 0.10;
      p.setXYZ(i, x * bump, y * (bump * 0.86), z * bump);
    }
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.computeVertexNormals();
    // Bake subtle underside-shadow to warm-sunlit-top vertex gradient (multiplies with instanceColor!)
    const np = geo.attributes.position as THREE.BufferAttribute;
    const nn = geo.attributes.normal as THREE.BufferAttribute;
    const cols = new Float32Array(np.count * 3);
    const cLow = new THREE.Color('#5a7580'); // Cool emerald-teal shadow underside
    const cMid = new THREE.Color('#e8fff2'); // Crisp vibrant midtone
    const cTop = new THREE.Color('#fff7cc'); // Warm sunlit golden-green top highlight
    const tmp = new THREE.Color();
    for (let i = 0; i < np.count; i += 3) {
      const avgY = (np.getY(i) + np.getY(i + 1) + np.getY(i + 2)) / 3;
      const upDot = (nn.getY(i) + nn.getY(i + 1) + nn.getY(i + 2)) / 3;
      const topMix = THREE.MathUtils.clamp((avgY / radius) * 0.45 + upDot * 0.55 + 0.35, 0, 1);
      tmp.copy(cLow).lerp(cMid, THREE.MathUtils.smoothstep(topMix, 0.10, 0.58));
      tmp.lerp(cTop, THREE.MathUtils.smoothstep(topMix, 0.62, 1.0) * 0.85);
      for (let k = 0; k < 3; k++) {
        cols[(i + k) * 3] = tmp.r;
        cols[(i + k) * 3 + 1] = tmp.g;
        cols[(i + k) * 3 + 2] = tmp.b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    return geo;
  };

  // Helper to populate a dense grove of multi-layered curved-trunk stylized trees via InstancedMesh
  const populateStylizedTrees = (
    count: number,
    distMin: number,
    distMax: number,
    trunkHex: string,
    paletteLow: string[],
    paletteMid: string[],
    paletteTop: string[],
    keyTag: string,
    accentHexList?: string[],
    accentChance = 0.0
  ) => {
    const trunkGeo = createCurvedTrunkGeo(5.8, 0.95, 0.55, 0.42);
    const crownLowGeo = createPuffyClusterGeo(2.85, 1.1);
    crownLowGeo.translate(-0.75, 5.8, -0.35);
    const crownMidGeo = createPuffyClusterGeo(2.65, 3.7);
    crownMidGeo.translate(0.95, 6.7, 0.45);
    const crownTopGeo = createPuffyClusterGeo(2.15, 7.3);
    crownTopGeo.translate(0.15, 8.35, -0.15);

    const barkTex = createOrganicSurfaceTextures('bark', trunkHex, maxAnisotropy, 1, 2);
    const trunkMat = new THREE.MeshStandardMaterial({
      map: barkTex.map,
      roughnessMap: barkTex.roughnessMap,
      bumpMap: barkTex.bumpMap,
      bumpScale: 0.24,
      roughness: 0.9,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      flatShading: true,
    });
    applyFoliageWindSway(canopyMat, keyTag, 0.46, 3.2, 10.5);
    disposables.push(barkTex, trunkGeo, crownLowGeo, crownMidGeo, crownTopGeo, trunkMat, canopyMat);

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    const lowInst = new THREE.InstancedMesh(crownLowGeo, canopyMat, count);
    const midInst = new THREE.InstancedMesh(crownMidGeo, canopyMat, count);
    const topInst = new THREE.InstancedMesh(crownTopGeo, canopyMat, count);
    trunks.castShadow = false;
    lowInst.castShadow = false;
    midInst.castShadow = false;
    topInst.castShadow = false;

    const cTmp = new THREE.Color();
    let placed = 0;
    for (let att = 0; att < count * 5 && placed < count; att++) {
      const s = samples[Math.floor(rand() * SAMPLES)];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = halfW + distMin + rand() * (distMax - distMin);
      const x = s.pos.x + s.right.x * side * dist + (rand() - 0.5) * 14;
      const z = s.pos.z + s.right.z * side * dist + (rand() - 0.5) * 14;
      if (!isClearOfTrack(x, z, halfW + 6.5)) continue;

      const sc = 0.68 + rand() * 0.92;
      const y = s.pos.y - 1.1 + Math.max(0, (dist - 30) * 0.12);
      dummy.position.set(x, y, z);
      dummy.rotation.set((rand() - 0.5) * 0.08, rand() * Math.PI * 2, (rand() - 0.5) * 0.08);
      dummy.scale.set(sc, sc * (0.86 + rand() * 0.36), sc);
      dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);
      lowInst.setMatrixAt(placed, dummy.matrix);
      midInst.setMatrixAt(placed, dummy.matrix);
      topInst.setMatrixAt(placed, dummy.matrix);

      const useAccent = accentHexList && accentHexList.length > 0 && rand() < accentChance;
      if (useAccent) {
        cTmp.set(accentHexList[Math.floor(rand() * accentHexList.length)]);
        lowInst.setColorAt(placed, cTmp);
        cTmp.offsetHSL(0.01, 0.04, 0.07);
        midInst.setColorAt(placed, cTmp);
        cTmp.offsetHSL(0.02, 0.02, 0.13);
        topInst.setColorAt(placed, cTmp);
      } else {
        cTmp.set(paletteLow[placed % paletteLow.length]);
        lowInst.setColorAt(placed, cTmp);
        cTmp.set(paletteMid[placed % paletteMid.length]);
        midInst.setColorAt(placed, cTmp);
        cTmp.set(paletteTop[placed % paletteTop.length]);
        topInst.setColorAt(placed, cTmp);
      }
      placed++;
    }
    trunks.count = lowInst.count = midInst.count = topInst.count = placed;
    for (const m of [trunks, lowInst, midInst, topInst]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      m.computeBoundingSphere();
      group.add(m);
    }
  };

  // Helper to scatter stylized multi-stone faceted rock clusters via InstancedMesh
  const populateRockClusters = (count: number, baseHex: string, accentHexRock: string) => {
    const rMainGeo = new THREE.DodecahedronGeometry(2.8, 0);
    rMainGeo.scale(1.25, 0.82, 1.0);
    rMainGeo.translate(0, 0.85, 0);
    const rSubGeo = new THREE.DodecahedronGeometry(1.65, 0);
    rSubGeo.scale(1.15, 0.72, 0.95);
    rSubGeo.translate(2.1, 0.45, 0.9);
    const rMat = new THREE.MeshStandardMaterial({ roughness: 0.82, flatShading: true });
    disposables.push(rMainGeo, rSubGeo, rMat);

    const rMain = new THREE.InstancedMesh(rMainGeo, rMat, count);
    const rSub = new THREE.InstancedMesh(rSubGeo, rMat, count);
    rMain.castShadow = rSub.castShadow = false;
    rMain.receiveShadow = rSub.receiveShadow = true;
    const rc = new THREE.Color();
    let placed = 0;
    for (let i = 0; i < count * 3 && placed < count; i++) {
      const s = samples[Math.floor(rand() * SAMPLES)];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = halfW + 6.5 + rand() * 28;
      const bx = s.pos.x + s.right.x * side * dist;
      const bz = s.pos.z + s.right.z * side * dist;
      if (!isClearOfTrack(bx, bz, halfW + 5.5)) continue;
      const sc = 0.6 + rand() * 1.3;
      dummy.position.set(bx, s.pos.y - 0.75, bz);
      dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI * 2, (rand() - 0.5) * 0.25);
      dummy.scale.set(sc * (0.85 + rand() * 0.4), sc * (0.75 + rand() * 0.5), sc);
      dummy.updateMatrix();
      rMain.setMatrixAt(placed, dummy.matrix);
      rSub.setMatrixAt(placed, dummy.matrix);
      rc.set(placed % 2 === 0 ? baseHex : accentHexRock);
      rMain.setColorAt(placed, rc);
      rc.offsetHSL(0.02, 0.04, 0.09);
      rSub.setColorAt(placed, rc);
      placed++;
    }
    rMain.count = rSub.count = placed;
    for (const rm of [rMain, rSub]) {
      rm.instanceMatrix.needsUpdate = true;
      if (rm.instanceColor) rm.instanceColor.needsUpdate = true;
      rm.computeBoundingSphere();
      group.add(rm);
    }
  };

  if (trackId === 'alpine') {
    // Lush sculpted multi-layered stylized emerald/lime/teal trees swaying in the wind
    populateStylizedTrees(
      280,
      7.8,
      102,
      '#8b5a3c',
      ['#0d9488', '#059669', '#0f766e'],
      ['#10b981', '#16c982', '#22c55e'],
      ['#84cc16', '#a3e635', '#6ee7b7'],
      'alpine',
      ['#ff70b8', '#f472b6', '#fbbf24'],
      0.16
    );

    // Multi-tiered faceted rock cliffs & stepped plateaus (mid ring + tall distant misty peaks)
    for (let pi = 0; pi < 20; pi++) {
      const ang = (pi / 20) * Math.PI * 2 + (rand() - 0.5) * 0.16;
      const rad = 390 + rand() * 195;
      const px = centerX + Math.cos(ang) * rad;
      const pz = centerZ + Math.sin(ang) * rad;
      const mGeo = buildStylizedCliffMassif(pi * 3.1 + 1.4, 92 + rand() * 48, 145 + rand() * 105, 4, false, 0.36 + rand() * 0.18);
      disposables.push(mGeo);
      const peak = new THREE.Mesh(mGeo, stylizedCliffMat);
      peak.position.set(px, -16, pz);
      peak.rotation.y = rand() * Math.PI * 2;
      group.add(peak);
    }
    for (let dpi = 0; dpi < 16; dpi++) {
      const ang = (dpi / 16) * Math.PI * 2 + 0.19 + (rand() - 0.5) * 0.14;
      const rad = 690 + rand() * 210;
      const px = centerX + Math.cos(ang) * rad;
      const pz = centerZ + Math.sin(ang) * rad;
      const mGeo = buildStylizedCliffMassif(dpi * 4.7 + 19.2, 145 + rand() * 65, 255 + rand() * 145, 5, true, 0.28 + rand() * 0.16);
      disposables.push(mGeo);
      const peak = new THREE.Mesh(mGeo, stylizedCliffMat);
      peak.position.set(px, -20, pz);
      peak.rotation.y = rand() * Math.PI * 2;
      group.add(peak);
    }

    // Stylized multi-stone alpine rock clusters framing switchbacks
    populateRockClusters(96, '#64748b', '#7c5362');

    // Whimsical Fairy-Tale Storybook Castle overlooking the Alps!
    const castle = new THREE.Group();
    const stoneWallMat = new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.48, metalness: 0.06 });
    const royalRoofMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.28, metalness: 0.32 });
    const goldTrimMat = new THREE.MeshStandardMaterial({ color: '#fbbf24', roughness: 0.22, metalness: 0.85, emissive: '#b45309', emissiveIntensity: 0.25 });
    const towerGeo = new THREE.CylinderGeometry(8.5, 9.8, 48, 12);
    const keepGeo = new THREE.BoxGeometry(52, 34, 42);
    const spireGeo = new THREE.ConeGeometry(10.8, 30, 12);
    const mainSpireGeo = new THREE.ConeGeometry(14, 52, 16);
    const flagGeo = new THREE.ConeGeometry(2.2, 6.5, 4);
    disposables.push(stoneWallMat, royalRoofMat, goldTrimMat, towerGeo, keepGeo, spireGeo, mainSpireGeo, flagGeo);
    const keep = new THREE.Mesh(keepGeo, stoneWallMat);
    keep.position.y = 17;
    castle.add(keep);
    for (const [tx, tz, th] of [[-24, -18, 1], [24, -18, 1.05], [-24, 18, 0.92], [24, 18, 1.15]]) {
      const tw = new THREE.Mesh(towerGeo, stoneWallMat);
      tw.position.set(tx, 24 * th, tz);
      tw.scale.y = th;
      const sp = new THREE.Mesh(spireGeo, royalRoofMat);
      sp.position.set(tx, 48 * th + 15, tz);
      const fl = new THREE.Mesh(flagGeo, goldTrimMat);
      fl.position.set(tx, 48 * th + 32, tz);
      castle.add(tw, sp, fl);
    }
    const centerTower = new THREE.Mesh(towerGeo, stoneWallMat);
    centerTower.position.set(0, 44, 0);
    centerTower.scale.set(1.25, 1.5, 1.25);
    const centerSpire = new THREE.Mesh(mainSpireGeo, royalRoofMat);
    centerSpire.position.set(0, 102, 0);
    const finial = new THREE.Mesh(flagGeo, goldTrimMat);
    finial.position.set(0, 130, 0);
    castle.add(centerTower, centerSpire, finial);
    castle.position.set(centerX - 180, 12, centerZ - 260);
    castle.scale.setScalar(1.35);
    group.add(castle);
  } else if (trackId === 'coastal') {
    // Lush emerald/turquoise stylized coastal trees + gracefully curved wind-swaying palms
    populateStylizedTrees(
      115,
      9.0,
      58,
      '#9c6b43',
      ['#0d9488', '#059669', '#0891b2'],
      ['#10d97d', '#14b8a6', '#22c55e'],
      ['#6ee7b7', '#a3e635', '#5eead4'],
      'coastal'
    );
    populateRockClusters(72, '#c29f7e', '#6f8799');

    const palmCount = 130;
    const pTrunkGeo = createCurvedTrunkGeo(11.2, 1.85, 0.75, 0.36);
    const frondGeo = new THREE.BoxGeometry(0.85, 0.12, 5.2);
    frondGeo.translate(0, 0, 2.4);
    const pBarkTex = createOrganicSurfaceTextures('bark', '#b87a4b', maxAnisotropy, 1, 3);
    const pFrondTex = createOrganicSurfaceTextures('foliage', '#16db65', maxAnisotropy, 1, 2);
    disposables.push(pBarkTex, pFrondTex);
    const pTrunkMat = new THREE.MeshStandardMaterial({
      map: pBarkTex.map,
      roughnessMap: pBarkTex.roughnessMap,
      bumpMap: pBarkTex.bumpMap,
      bumpScale: 0.25,
      roughness: 0.92,
    });
    const frondMat = new THREE.MeshStandardMaterial({
      map: pFrondTex.map,
      roughnessMap: pFrondTex.roughnessMap,
      bumpMap: pFrondTex.bumpMap,
      bumpScale: 0.22,
      roughness: 0.78,
    });
    applyFoliageWindSway(frondMat, 'coastal_palm', 0.44, 0.2, 4.9, 'z');
    disposables.push(pTrunkGeo, frondGeo, pTrunkMat, frondMat);

    const trunks = new THREE.InstancedMesh(pTrunkGeo, pTrunkMat, palmCount);
    const fronds = new THREE.InstancedMesh(frondGeo, frondMat, palmCount * 7);
    trunks.castShadow = false;
    fronds.castShadow = false;
    const coconutGeo = new THREE.SphereGeometry(0.32, 8, 6);
    const coconutMat = new THREE.MeshStandardMaterial({ color: '#78350f', roughness: 0.6 });
    const coconuts = new THREE.InstancedMesh(coconutGeo, coconutMat, palmCount * 2);

    let placed = 0;
    let fIdx = 0;
    let cIdx = 0;
    for (let i = 0; i < SAMPLES && placed < palmCount; i += 3) {
      const s = samples[i];
      const side = rand() > 0.4 ? -1 : 1;
      const dist = halfW + 5 + rand() * 24;
      const x = s.pos.x + s.right.x * side * dist;
      const z = s.pos.z + s.right.z * side * dist;
      if (!isClearOfTrack(x, z, halfW + 4)) continue;

      const sc = 0.85 + rand() * 0.42;
      const leanX = (rand() - 0.5) * 0.22;
      const leanZ = (rand() - 0.5) * 0.22;
      dummy.position.set(x, s.pos.y - 0.6, z);
      dummy.rotation.set(leanX, rand() * Math.PI * 2, leanZ);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);

      const topY = s.pos.y - 0.6 + 11.2 * sc;
      for (let f = 0; f < 7; f++) {
        dummy.position.set(x + leanZ * 2.2, topY, z - leanX * 2.2);
        dummy.rotation.set(0.24 + (f % 2) * 0.24 + rand() * 0.12, (f / 7) * Math.PI * 2 + rand() * 0.25, 0);
        dummy.scale.set(sc * 1.12, sc, sc * 1.12);
        dummy.updateMatrix();
        fronds.setMatrixAt(fIdx++, dummy.matrix);
      }
      for (let ci = 0; ci < 2; ci++) {
        dummy.position.set(x + leanZ * 2.2 + (ci === 0 ? 0.35 : -0.35), topY - 0.35, z - leanX * 2.2);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        coconuts.setMatrixAt(cIdx++, dummy.matrix);
      }
      placed++;
    }
    trunks.count = placed;
    fronds.count = fIdx;
    coconuts.count = cIdx;
    trunks.instanceMatrix.needsUpdate = true;
    fronds.instanceMatrix.needsUpdate = true;
    coconuts.instanceMatrix.needsUpdate = true;
    trunks.computeBoundingSphere();
    fronds.computeBoundingSphere();
    disposables.push(coconutGeo, coconutMat);
    group.add(trunks, fronds, coconuts);

    // Coastal cliffside luxury villas on inland side
    const villaTex = createBuildingFacadeTexture(false, '#fff8e7', maxAnisotropy);
    const villaGeo = new THREE.BoxGeometry(16, 12, 12);
    const roofGeo = new THREE.BoxGeometry(17.5, 1.4, 13.5);
    const roofTex = createOrganicSurfaceTextures('roof', '#ff4d6d', maxAnisotropy, 2, 2);
    disposables.push(roofTex);
    const villaMat = new THREE.MeshStandardMaterial({ map: villaTex, roughness: 0.72 });
    applyWorldNoiseBreakup(villaMat, 'coastal_villa', {
      macroScale: 0.04,
      midScale: 0.2,
      grainScale: 1.4,
      strength: 0.16,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      map: roofTex.map,
      roughnessMap: roofTex.roughnessMap,
      bumpMap: roofTex.bumpMap,
      bumpScale: 0.28,
      roughness: 0.88,
    });
    applyWorldNoiseBreakup(roofMat, 'coastal_roof', {
      macroScale: 0.05,
      midScale: 0.25,
      grainScale: 1.6,
      strength: 0.22,
    });
    disposables.push(villaTex, villaGeo, roofGeo, villaMat, roofMat);
    for (let vi = 0; vi < 18; vi++) {
      const s = samples[Math.floor((vi / 18) * SAMPLES)];
      const vx = s.pos.x - s.right.x * (halfW + 32 + rand() * 45);
      const vz = s.pos.z - s.right.z * (halfW + 32 + rand() * 45);
      if (!isClearOfTrack(vx, vz, halfW + 24) || vx > maxX - 50) continue;
      const sc = 0.85 + rand() * 0.55;
      const body = new THREE.Mesh(villaGeo, villaMat);
      body.position.set(vx, s.pos.y + 4 * sc, vz);
      body.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
      body.scale.set(sc, sc * (0.7 + rand() * 0.7), sc);
      body.castShadow = false;
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.castShadow = false;
      roof.position.set(vx, s.pos.y + (4 + 6 * (0.7 + rand() * 0.7)) * sc, vz);
      roof.rotation.y = body.rotation.y;
      roof.scale.set(sc, sc, sc);
      group.add(body, roof);
    }

    // Dramatic multi-tiered faceted coastal rock sea stacks rising from the ocean bay
    for (let si = 0; si < 9; si++) {
      const sGeo = buildStylizedCliffMassif(si * 2.9 + 5.1, 22 + rand() * 18, 62 + rand() * 65, 3, false, 0.32 + rand() * 0.18);
      disposables.push(sGeo);
      const stack = new THREE.Mesh(sGeo, stylizedCliffMat);
      stack.position.set(maxX + 95 + rand() * 185, -14, centerZ + (si - 4) * 125 + (rand() - 0.5) * 45);
      stack.rotation.y = rand() * Math.PI * 2;
      group.add(stack);
    }
    // Sweeping inland terraced cliff headlands & distant coastal peaks framing the bay
    for (let ci = 0; ci < 16; ci++) {
      const ang = Math.PI * 0.5 + (ci / 15) * Math.PI + (rand() - 0.5) * 0.14;
      const rad = 480 + rand() * 240;
      const cx = centerX + Math.cos(ang) * rad;
      const cz = centerZ + Math.sin(ang) * rad;
      const cGeo = buildStylizedCliffMassif(ci * 3.4 + 11.7, 115 + rand() * 55, 165 + rand() * 125, 4, true, 0.38 + rand() * 0.22);
      disposables.push(cGeo);
      const cliff = new THREE.Mesh(cGeo, stylizedCliffMat);
      cliff.position.set(cx, -18, cz);
      cliff.rotation.y = rand() * Math.PI * 2;
      group.add(cliff);
    }
  } else if (trackId === 'canyon') {
    // Stylized desert oasis trees + terraced rock clusters framing Red Rock Canyon
    populateStylizedTrees(
      95,
      9.5,
      62,
      '#8f5236',
      ['#0f766e', '#15803d', '#0d9488'],
      ['#22c55e', '#10b981', '#84cc16'],
      ['#fde047', '#a3e635', '#fbbf24'],
      'canyon'
    );
    populateRockClusters(112, '#c85a3b', '#874458');

    // Multi-tiered faceted sandstone mesas & distant cathedral plateaus
    const boulderGeo = new THREE.DodecahedronGeometry(4.2, 1);
    const mesaBandMat = new THREE.MeshStandardMaterial({ color: '#d96b43', roughness: 0.78, flatShading: true });
    disposables.push(mesaBandMat, boulderGeo);

    for (let mi = 0; mi < 18; mi++) {
      const ang = (mi / 18) * Math.PI * 2 + (rand() - 0.5) * 0.18;
      const dist = 305 + rand() * 240;
      const mx = centerX + Math.cos(ang) * dist;
      const mz = centerZ + Math.sin(ang) * dist;
      if (!isClearOfTrack(mx, mz, 95)) continue;
      const h = 92 + rand() * 110;
      const bGeo = buildStylizedCliffMassif(mi * 2.7 + 0.5, 68 + rand() * 38, h, 4, false, 0.56 + rand() * 0.18);
      disposables.push(bGeo);
      const butte = new THREE.Mesh(bGeo, stylizedCliffMat);
      butte.position.set(mx, -14, mz);
      butte.rotation.y = rand() * Math.PI * 2;
      group.add(butte);
    }
    for (let dmi = 0; dmi < 14; dmi++) {
      const ang = (dmi / 14) * Math.PI * 2 + 0.22 + (rand() - 0.5) * 0.12;
      const dist = 620 + rand() * 210;
      const mx = centerX + Math.cos(ang) * dist;
      const mz = centerZ + Math.sin(ang) * dist;
      const bGeo = buildStylizedCliffMassif(dmi * 4.3 + 27.1, 130 + rand() * 58, 180 + rand() * 135, 5, true, 0.44 + rand() * 0.22);
      disposables.push(bGeo);
      const ridge = new THREE.Mesh(bGeo, stylizedCliffMat);
      ridge.position.set(mx, -20, mz);
      ridge.rotation.y = rand() * Math.PI * 2;
      group.add(ridge);
    }

    // Desert boulders along shoulders
    const boulderCount = 110;
    const boulders = new THREE.InstancedMesh(boulderGeo, mesaBandMat, boulderCount);
    boulders.castShadow = false;
    boulders.receiveShadow = true;
    let bPlaced = 0;
    for (let i = 0; i < 400 && bPlaced < boulderCount; i++) {
      const s = samples[Math.floor(rand() * SAMPLES)];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = halfW + 10 + rand() * 70;
      const x = s.pos.x + s.right.x * side * dist;
      const z = s.pos.z + s.right.z * side * dist;
      if (!isClearOfTrack(x, z, halfW + 8)) continue;
      const sc = 0.45 + rand() * 1.25;
      dummy.position.set(x, s.pos.y - 1.0, z);
      dummy.rotation.set(rand(), rand() * Math.PI, rand());
      dummy.scale.set(sc * (0.8 + rand() * 0.5), sc * 0.7, sc);
      dummy.updateMatrix();
      boulders.setMatrixAt(bPlaced++, dummy.matrix);
    }
    boulders.count = bPlaced;
    boulders.instanceMatrix.needsUpdate = true;
    boulders.computeBoundingSphere();
    group.add(boulders);

    // Stylized vibrant saguaro cacti framing Sunset Kingdom mesas!
    const cactusCount = 46;
    const cStemGeo = new THREE.CylinderGeometry(0.45, 0.55, 6.2, 8);
    cStemGeo.translate(0, 3.1, 0);
    const cArmGeo = new THREE.CylinderGeometry(0.32, 0.38, 2.2, 7);
    const cactusMat = new THREE.MeshStandardMaterial({ color: '#10b981', roughness: 0.72, flatShading: true });
    const cStems = new THREE.InstancedMesh(cStemGeo, cactusMat, cactusCount);
    const cArms = new THREE.InstancedMesh(cArmGeo, cactusMat, cactusCount * 2);
    let cp = 0;
    let ap = 0;
    for (let i = 0; i < 240 && cp < cactusCount; i++) {
      const s = samples[Math.floor(rand() * SAMPLES)];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = halfW + 7.5 + rand() * 34;
      const x = s.pos.x + s.right.x * side * dist;
      const z = s.pos.z + s.right.z * side * dist;
      if (!isClearOfTrack(x, z, halfW + 6)) continue;
      const sc = 0.7 + rand() * 0.6;
      const yaw = rand() * Math.PI * 2;
      dummy.position.set(x, s.pos.y - 0.6, z);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      cStems.setMatrixAt(cp++, dummy.matrix);

      for (const armS of [-1, 1]) {
        dummy.position.set(x + Math.cos(yaw) * armS * 0.85 * sc, s.pos.y + (armS > 0 ? 2.6 : 2.1) * sc, z - Math.sin(yaw) * armS * 0.85 * sc);
        dummy.rotation.set(0, yaw, armS * 0.32);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        cArms.setMatrixAt(ap++, dummy.matrix);
      }
    }
    cStems.count = cp;
    cArms.count = ap;
    cStems.instanceMatrix.needsUpdate = true;
    cArms.instanceMatrix.needsUpdate = true;
    disposables.push(cStemGeo, cArmGeo, cactusMat);
    group.add(cStems, cArms);
  } else {
    // --- Midnight Tokyo Bay: Neon twilight stylized trees, distant cliffs, skyline & rain! ---
    populateStylizedTrees(
      110,
      8.5,
      54,
      '#312e81',
      ['#0f766e', '#1e40af', '#6b21a8'],
      ['#06b6d4', '#10b981', '#a855f7'],
      ['#67e8f9', '#f472b6', '#6ee7b7'],
      'midnight',
      ['#ff2ec4', '#00e5ff'],
      0.34
    );
    populateRockClusters(64, '#2a224d', '#3e3368');

    for (let nmi = 0; nmi < 14; nmi++) {
      const ang = (nmi / 14) * Math.PI * 2 + (rand() - 0.5) * 0.16;
      const rad = 600 + rand() * 240;
      const nx = centerX + Math.cos(ang) * rad;
      const nz = centerZ + Math.sin(ang) * rad;
      const nGeo = buildStylizedCliffMassif(nmi * 3.8 + 41.2, 130 + rand() * 62, 150 + rand() * 125, 4, true, 0.34 + rand() * 0.22);
      disposables.push(nGeo);
      const mtn = new THREE.Mesh(nGeo, stylizedCliffMat);
      mtn.position.set(nx, -22, nz);
      mtn.rotation.y = rand() * Math.PI * 2;
      group.add(mtn);
    }
    const facade1 = createBuildingFacadeTexture(true, '#0f172a', maxAnisotropy);
    const bMat = new THREE.MeshStandardMaterial({
      map: facade1,
      emissive: '#ffffff',
      emissiveMap: facade1,
      emissiveIntensity: 0.92,
      roughness: 0.20,
      metalness: 0.68,
      envMapIntensity: 1.55,
    });
    const towerGeo = new THREE.BoxGeometry(24, 1, 24);
    towerGeo.translate(0, 0.5, 0);
    disposables.push(facade1, bMat, towerGeo);

    const towerCount = 96;
    const towers = new THREE.InstancedMesh(towerGeo, bMat, towerCount);
    const tint = new THREE.Color();
    let tPlaced = 0;
    for (let attempt = 0; attempt < 420 && tPlaced < towerCount; attempt++) {
      const s = samples[Math.floor(rand() * SAMPLES)];
      const side = rand() > 0.5 ? 1 : -1;
      const dist = halfW + 26 + rand() * 125;
      const x = s.pos.x + s.right.x * side * dist;
      const z = s.pos.z + s.right.z * side * dist;
      if (!isClearOfTrack(x, z, halfW + 22)) continue;
      const w = 0.75 + rand() * 1.1;
      const h = 42 + rand() * 145;
      dummy.position.set(x, -2, z);
      dummy.rotation.set(0, rand() * 0.4 + Math.atan2(s.tangent.x, s.tangent.z), 0);
      dummy.scale.set(w, h, w);
      dummy.updateMatrix();
      towers.setMatrixAt(tPlaced, dummy.matrix);
      tint.setHSL(0.58 + (rand() - 0.5) * 0.08, 0.28, 0.75 + rand() * 0.25);
      towers.setColorAt(tPlaced, tint);
      tPlaced++;
    }
    towers.count = tPlaced;
    towers.instanceMatrix.needsUpdate = true;
    if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
    towers.computeBoundingSphere();
    group.add(towers);

    // Overhead illuminated expressway steel bridge arches
    const archGeo = new THREE.TorusGeometry(spec.roadWidth * 0.68, 0.72, 8, 28, Math.PI);
    const archSurface = createOrganicSurfaceTextures('metal', '#283548', maxAnisotropy, 3, 1);
    disposables.push(archSurface);
    const archMat = new THREE.MeshStandardMaterial({
      map: archSurface.map,
      roughnessMap: archSurface.roughnessMap,
      bumpMap: archSurface.bumpMap,
      bumpScale: 0.08,
      metalness: 0.78,
      roughness: 1.0,
    });
    applyWorldNoiseBreakup(archMat, 'tokyo_arch', {
      macroScale: 0.05,
      midScale: 0.25,
      grainScale: 1.8,
      strength: 0.22,
    });
    const archGlowMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const archGlowGeo = new THREE.TorusGeometry(spec.roadWidth * 0.65, 0.14, 6, 28, Math.PI);
    disposables.push(archGeo, archMat, archGlowMat, archGlowGeo);

    for (const frac of [0.16, 0.44, 0.72]) {
      const s = samples[Math.floor(frac * SAMPLES)];
      const arch = new THREE.Mesh(archGeo, archMat);
      arch.castShadow = false;
      arch.receiveShadow = true;
      arch.position.copy(s.pos).addScaledVector(s.up, -0.5);
      arch.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
      const glow = new THREE.Mesh(archGlowGeo, archGlowMat);
      glow.position.copy(arch.position);
      glow.rotation.copy(arch.rotation);
      group.add(arch, glow);
    }

    // Highway streetlamps along both sides (InstancedMesh poles + glowing luminaire heads)
    const lampStep = 8;
    const lampCount = Math.floor(SAMPLES / lampStep) * 2;
    const lPoleGeo = new THREE.CylinderGeometry(0.14, 0.2, 8.8, 6);
    lPoleGeo.translate(0, 4.4, 0);
    const lHeadGeo = new THREE.BoxGeometry(1.6, 0.22, 0.45);
    const lPoleMat = new THREE.MeshStandardMaterial({
      map: archSurface.map,
      roughnessMap: archSurface.roughnessMap,
      bumpMap: archSurface.bumpMap,
      bumpScale: 0.06,
      metalness: 0.76,
      roughness: 1.0,
    });
    const lHeadMat = new THREE.MeshBasicMaterial({ color: '#fde68a' });
    disposables.push(lPoleGeo, lHeadGeo, lPoleMat, lHeadMat);

    const poles = new THREE.InstancedMesh(lPoleGeo, lPoleMat, lampCount);
    poles.castShadow = false;
    const heads = new THREE.InstancedMesh(lHeadGeo, lHeadMat, lampCount);
    let lIdx = 0;
    for (let i = 0; i < SAMPLES; i += lampStep) {
      const s = samples[i];
      for (const side of [-1, 1]) {
        if (lIdx >= lampCount) break;
        const yaw = Math.atan2(s.tangent.x, s.tangent.z);
        dummy.position.copy(s.pos).addScaledVector(s.right, side * (barrierDist + 0.6));
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poles.setMatrixAt(lIdx, dummy.matrix);

        dummy.position.copy(s.pos).addScaledVector(s.right, side * (barrierDist - 0.55)).addScaledVector(s.up, 8.6);
        dummy.updateMatrix();
        heads.setMatrixAt(lIdx, dummy.matrix);
        lIdx++;
      }
    }
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere();
    heads.computeBoundingSphere();
    group.add(poles, heads);

    // Vivid glowing cyberpunk neon billboards reflecting straight into the wet asphalt
    const neonColors = isOpenTraffic
      ? [
          { bg: '#0c2461', fg: '#38bdf8', text: 'TOKYO BAY' },
          { bg: '#0f172a', fg: '#60a5fa', text: 'EXPRESSWAY' },
          { bg: '#064e3b', fg: '#34d399', text: 'OPEN ROAD' },
          { bg: '#1e1b4b', fg: '#a78bfa', text: 'METRO DRIVE' },
        ]
      : [
          { bg: '#0c2461', fg: '#38bdf8', text: 'SPEEDSTORM' },
          { bg: '#4a044e', fg: '#ff4dd2', text: 'STAR BOOST' },
          { bg: '#064e3b', fg: '#34d399', text: 'POWER ORB' },
          { bg: '#451a03', fg: '#fbbf24', text: 'TURBO CUP' },
        ];
    const billGeo = new THREE.PlaneGeometry(11.5, 4.4);
    const frameGeo = new THREE.BoxGeometry(12.0, 4.9, 0.35);
    const frameMat = new THREE.MeshStandardMaterial({ color: '#0f172a', metalness: 0.85, roughness: 0.35 });
    disposables.push(billGeo, frameGeo, frameMat);
    const billMats = neonColors.map((cfg) => {
      const cnv = document.createElement('canvas');
      cnv.width = 512;
      cnv.height = 192;
      const ctx = cnv.getContext('2d')!;
      ctx.fillStyle = cfg.bg;
      ctx.fillRect(0, 0, 512, 192);
      ctx.strokeStyle = cfg.fg;
      ctx.lineWidth = 10;
      ctx.strokeRect(12, 12, 488, 168);
      ctx.fillStyle = cfg.fg;
      ctx.font = 'bold 62px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cfg.text, 256, 98);
      const tex = new THREE.CanvasTexture(cnv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color('#ffffff').multiplyScalar(1.45) });
      disposables.push(tex, mat);
      return mat;
    });
    for (let bi = 0; bi < 10; bi++) {
      const s = samples[Math.floor(((bi + 0.5) / 10) * SAMPLES)];
      const side = bi % 2 === 0 ? -1 : 1;
      const bPos = s.pos.clone().addScaledVector(s.right, side * (barrierDist + 6.5)).addScaledVector(s.up, 7.2);
      const holder = new THREE.Group();
      const frame = new THREE.Mesh(frameGeo, frameMat);
      const face = new THREE.Mesh(billGeo, billMats[bi % billMats.length]);
      face.position.z = 0.2;
      const back = new THREE.Mesh(billGeo, billMats[bi % billMats.length]);
      back.position.z = -0.2;
      back.rotation.y = Math.PI;
      holder.add(frame, face, back);
      holder.position.copy(bPos);
      holder.rotation.y = Math.atan2(s.tangent.x, s.tangent.z) + (side > 0 ? -0.42 : 0.42);
      group.add(holder);
    }
  }

  // --- 7B. Universal Disney Speedstorm Magic: Puffy Sky Clouds, Hot Air Balloons & Glowing Checkpoint Arches ---
  if (!spec.isNight) {
    const cloudMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.90 });
    const puffGeo = new THREE.SphereGeometry(1, 10, 8);
    disposables.push(cloudMat, puffGeo);
    for (let ci = 0; ci < 18; ci++) {
      const ang = (ci / 18) * Math.PI * 2 + rand() * 0.25;
      const rad = 240 + rand() * 280;
      const cloud = new THREE.Group();
      const baseScale = 14 + rand() * 14;
      for (let pi = 0; pi < 5; pi++) {
        const pf = new THREE.Mesh(puffGeo, cloudMat);
        const sx = baseScale * (0.75 + rand() * 0.65);
        pf.position.set((pi - 2) * baseScale * 0.72, (pi === 2 ? 0.45 : rand() * 0.25) * baseScale, (rand() - 0.5) * baseScale * 0.5);
        pf.scale.set(sx * 1.25, sx * 0.72, sx * 0.95);
        cloud.add(pf);
      }
      cloud.position.set(centerX + Math.cos(ang) * rad, 125 + rand() * 55, centerZ + Math.sin(ang) * rad);
      group.add(cloud);
    }
  }

  // Colorful Festival Hot Air Balloons floating above every track
  const balloonColors = ['#ff2e63', '#00d2ff', '#ffbe0b', '#8338ec', '#06d6a0', '#ff7b00'];
  const balloonGeo = new THREE.SphereGeometry(9.5, 16, 12);
  balloonGeo.scale(1, 1.28, 1);
  const basketGeo = new THREE.BoxGeometry(3.2, 2.6, 3.2);
  const basketMat = new THREE.MeshStandardMaterial({ color: '#78350f', roughness: 0.9 });
  disposables.push(balloonGeo, basketGeo, basketMat);
  for (let bi = 0; bi < 10; bi++) {
    const bAng = (bi / 10) * Math.PI * 2 + 0.18;
    const bRad = 150 + rand() * 230;
    const bCol = balloonColors[bi % balloonColors.length];
    const bMat = new THREE.MeshStandardMaterial({
      color: bCol,
      roughness: 0.25,
      metalness: 0.12,
      emissive: bCol,
      emissiveIntensity: spec.isNight ? 0.55 : 0.12,
    });
    disposables.push(bMat);
    const bal = new THREE.Group();
    const env = new THREE.Mesh(balloonGeo, bMat);
    const bsk = new THREE.Mesh(basketGeo, basketMat);
    bsk.position.y = -15.5;
    bal.add(env, bsk);
    bal.position.set(centerX + Math.cos(bAng) * bRad, 58 + (bi % 4) * 16, centerZ + Math.sin(bAng) * bRad);
    group.add(bal);
  }

  // Bold Glowing Disney Speedstorm Overhead Energy Arches framing key curves!
  const archSpan = spec.roadWidth + 3.4;
  const archGeo = new THREE.TorusGeometry(archSpan * 0.52, 0.42, 10, 28, Math.PI);
  const archGlowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(spec.accentColor).multiplyScalar(spec.isNight ? 2.4 : 1.7),
  });
  const archPillarGeo = new THREE.CylinderGeometry(0.46, 0.62, 5.2, 10);
  const archPillarMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', metalness: 0.55, roughness: 0.22 });
  disposables.push(archGeo, archGlowMat, archPillarGeo, archPillarMat);
  for (const at of [0.16, 0.38, 0.62, 0.84]) {
    const s = samples[Math.floor(at * SAMPLES) % SAMPLES];
    const archGrp = new THREE.Group();
    const torus = new THREE.Mesh(archGeo, archGlowMat);
    torus.position.y = 4.6;
    const pL = new THREE.Mesh(archPillarGeo, archPillarMat);
    pL.position.set(-archSpan * 0.52, 2.3, 0);
    const pR = new THREE.Mesh(archPillarGeo, archPillarMat);
    pR.position.set(archSpan * 0.52, 2.3, 0);
    archGrp.add(torus, pL, pR);
    archGrp.position.copy(s.pos);
    archGrp.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
    group.add(archGrp);
  }

  // --- 8. Atmospheric Rain Streaks (subtle so visibility stays crisp; skipped on ultra-wide Traffic/Pursuit maps) ---
  let rainPoints: THREE.Points | null = null;
  if (spec.isWet && !roadWidthOverride) {
    const rainCount = 260;
    const rainPositions = new Float32Array(rainCount * 3);
    for (let i = 0; i < rainCount; i++) {
      rainPositions[i * 3] = (Math.random() - 0.5) * 90;
      rainPositions[i * 3 + 1] = Math.random() * 45;
      rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 90;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.PointsMaterial({
      color: '#bae6fd',
      size: 0.18,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    });
    disposables.push(rainGeo, rainMat);
    rainPoints = new THREE.Points(rainGeo, rainMat);
    rainPoints.frustumCulled = false;
    group.add(rainPoints);
  }

  // Sky gradient texture
  const skyTexture = createSkyGradientTexture(spec.skyTop, spec.skyHorizon, spec.fogColor, spec.isNight);
  disposables.push(skyTexture);

  // Fast nearest-point track projection
  const projectOntoTrack = (x: number, z: number, hintIndex?: number) => {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    if (hintIndex !== undefined && hintIndex >= 0) {
      const window = 28;
      for (let off = -window; off <= window; off++) {
        const idx = (hintIndex + off + SAMPLES) % SAMPLES;
        const sp = samples[idx].pos;
        const dx = x - sp.x;
        const dz = z - sp.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
      // If far off-track from hint, fall back to full scan
      if (bestDistSq > 1600) {
        bestDistSq = Infinity;
        for (let idx = 0; idx < SAMPLES; idx++) {
          const sp = samples[idx].pos;
          const dx = x - sp.x;
          const dz = z - sp.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = idx;
          }
        }
      }
    } else {
      for (let idx = 0; idx < SAMPLES; idx++) {
        const sp = samples[idx].pos;
        const dx = x - sp.x;
        const dz = z - sp.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
    }

    const sample = samples[bestIdx];
    const lateral = (x - sample.pos.x) * sample.right.x + (z - sample.pos.z) * sample.right.z;
    return { index: bestIdx, sample, lateral, distSq: bestDistSq };
  };

  const sampleAtT = (t: number): TrackSample => {
    const wrapped = ((t % 1) + 1) % 1;
    const idx = Math.floor(wrapped * SAMPLES) % SAMPLES;
    return samples[idx];
  };

  const spectacle = buildWorldSpectacle(trackId, samples, spec.roadWidth, centerX, centerZ, isOpenTraffic);
  group.add(spectacle.group);
  disposables.push(spectacle);

  const update = (time: number, dt: number, playerPos?: THREE.Vector3) => {
    // Scroll glowing boost & directional road lane chevrons forward
    boostTexture.offset.y = -(time * 1.4) % 1;
    chevronStripTex.offset.y = -(time * 2.25) % 1;
    holoBarrierUniforms.uTime.value = time;
    if (playerPos) {
      holoBarrierUniforms.uPlayerPos.value.copy(playerPos);
    }
    spectacle.update(dt, time);

    // Subtle rain animation centered around player
    if (rainPoints && playerPos) {
      rainPoints.position.set(playerPos.x, playerPos.y - 4, playerPos.z);
      const attr = rainPoints.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < attr.count; i++) {
        let ry = attr.getY(i) - dt * 52;
        if (ry < 0) ry += 45;
        attr.setY(i, ry);
      }
      attr.needsUpdate = true;
    }
  };

  const dispose = () => {
    isDisposed = true;
    disposables.forEach((d) => d.dispose());
  };

  return {
    spec,
    group,
    samples,
    totalLength,
    boostPads,
    bounds: { minX: minX - 40, maxX: maxX + 40, minZ: minZ - 40, maxZ: maxZ + 40 },
    skyTexture,
    boostTexture,
    waterMesh,
    roadMesh,
    rainPoints,
    startLightMeshes,
    projectOntoTrack,
    sampleAtT,
    update,
    dispose,
  };
}
