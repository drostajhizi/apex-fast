import * as THREE from 'three';
import { TrackId } from './types';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1,
  wrap: THREE.Wrapping = THREE.RepeatWrapping
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

const roadTexCache = new Map<string, RoadTextureSet>();
const curbTexCache = new Map<string, SurfaceTextureSet>();
const terrainTexCache = new Map<string, SurfaceTextureSet>();
const organicTexCache = new Map<string, SurfaceTextureSet>();
const rawCanvasTexCache = new Map<string, THREE.CanvasTexture>();

function pinTexture(tex: THREE.CanvasTexture): THREE.CanvasTexture {
  tex.dispose = () => {
    // Cached texture kept warm across map & mode switches
  };
  return tex;
}

function pinSurfaceSet<T extends SurfaceTextureSet>(set: T): T {
  return {
    ...set,
    dispose: () => {
      // Cached PBR texture set kept warm across map & mode switches
    },
  };
}

// --- Seamless Periodic 2D Value Noise & FBM (Zero visible tiling seams!) ---
function hashPeriodic(ix: number, iy: number, periodX: number, periodY: number, seed: number): number {
  const wx = ((ix % periodX) + periodX) % periodX;
  const wy = ((iy % periodY) + periodY) % periodY;
  let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function smoothstep01(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoisePeriodic(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const x = u * periodX;
  const y = v * periodY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep01(x - ix);
  const fy = smoothstep01(y - iy);

  const a = hashPeriodic(ix, iy, periodX, periodY, seed);
  const b = hashPeriodic(ix + 1, iy, periodX, periodY, seed);
  const c = hashPeriodic(ix, iy + 1, periodX, periodY, seed);
  const d = hashPeriodic(ix + 1, iy + 1, periodX, periodY, seed);

  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

/**
 * Tileable multi-octave periodic FBM combining big soft patches and fine grain.
 * Guaranteed exact edge match when wrapS = wrapT = RepeatWrapping.
 */
function fbmPeriodic(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriodX;
  let py = basePeriodY;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoisePeriodic(u, v, px, py, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    px *= 2;
    py *= 2;
  }
  return sum / norm;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  dispose: () => void;
}

export interface SurfaceTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Seamless periodic Voronoi fracture field returning edge distance (F2 - F1).
 * Values near 0 form sharp natural rock/asphalt cracks that wrap cleanly at tile edges.
 */
function voronoiCrackPeriodic(
  u: number,
  v: number,
  cellsX: number,
  cellsY: number,
  seed: number
): number {
  const gx = u * cellsX;
  const gy = v * cellsY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);

  let f1 = 99;
  let f2 = 99;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const jx = hashPeriodic(cx, cy, cellsX, cellsY, seed);
      const jy = hashPeriodic(cx, cy, cellsX, cellsY, seed + 7919);
      const px = cx + 0.14 + jx * 0.72;
      const py = cy + 0.14 + jy * 0.72;
      const dx = px - gx;
      const dy = py - gy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return f2 - f1;
}

/**
 * Converts a tileable scalar heightfield (0..1) into an OpenGL linear tangent-space
 * RGB normal map using seamless 3x3 Sobel gradients so crack walls catch grazing light sharply.
 */
function heightFieldToNormalTexture(
  height: Float32Array,
  W: number,
  H: number,
  strength: number,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);

  const sample = (x: number, y: number): number => {
    const wx = ((x % W) + W) % W;
    const wy = ((y % H) + H) % H;
    return height[wy * W + wx];
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const tl = sample(x - 1, y - 1);
      const tc = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const ml = sample(x - 1, y);
      const mr = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const bc = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      // Sobel X / Y derivatives (OpenGL +Y up convention: flip vertical delta)
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      let nx = -dx;
      let ny = dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * W + x) * 4;
      img.data[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      img.data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      img.data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // Linear NoColorSpace is mandatory for tangent-space normal maps!
  return finalizeTexture(canvas, false, maxAnisotropy, repeatX, repeatY);
}

/**
 * Generates high-detail seamless asphalt road albedo, roughness, and bump maps
 * with large weathered tonal patches, tire wear tracks, fine aggregate grain,
 * crisp lane markings, and wet puddles for night mode.
 */
export function createRoadTextures(isWet: boolean, trackId: TrackId, maxAnisotropy: number): RoadTextureSet {
  const cacheKey = `${isWet ? 1 : 0}_${trackId}`;
  const cached = roadTexCache.get(cacheKey);
  if (cached) return cached;
  const W = 512;
  const H = 512;
  const [cMap, ctx] = makeCanvas(W, H);
  const [cRough, rCtx] = makeCanvas(W, H);
  const [cBump, bCtx] = makeCanvas(W, H);

  const imgMap = ctx.createImageData(W, H);
  const imgRough = rCtx.createImageData(W, H);
  const imgBump = bCtx.createImageData(W, H);
  const height = new Float32Array(W * H);

  const seed = trackId === 'alpine' ? 11 : trackId === 'coastal' ? 23 : trackId === 'canyon' ? 37 : 53;
  // Dark-slate AAA arcade asphalt palette with strong road-to-sky contrast
  const baseR = isWet ? 24 : trackId === 'canyon' ? 46 : trackId === 'coastal' ? 36 : 33;
  const baseG = isWet ? 27 : trackId === 'canyon' ? 40 : trackId === 'coastal' ? 41 : 38;
  const baseB = isWet ? 38 : trackId === 'canyon' ? 41 : trackId === 'coastal' ? 49 : 48;

  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const pIdx = y * W + x;
      const idx = pIdx * 4;

      // Big soft weathered asphalt patches + medium wear + crisp fine aggregate grain
      const macro = fbmPeriodic(u, v, 3, 3, 3, seed) - 0.5;
      const streak = fbmPeriodic(u, v, 10, 2, 3, seed + 101) - 0.5;
      const fine = fbmPeriodic(u, v, 24, 24, 2, seed + 211) - 0.5;
      const microGrain = (hashPeriodic(x, y, W, H, seed + 307) - 0.5) * 0.9;

      // Domain-warped periodic asphalt cracks (concentrated in weathered patches)
      const wu = u + macro * 0.08 + fine * 0.025;
      const wv = v + streak * 0.06 + fine * 0.025;
      const vEdge = voronoiCrackPeriodic(wu, wv, 5, 6, seed + 613);
      const crackMask = Math.max(0, 1 - vEdge / 0.045);
      // Secondary finer hairline cracks near main seams
      const vEdge2 = voronoiCrackPeriodic(wu, wv, 11, 13, seed + 727);
      const crack2 = Math.max(0, 1 - vEdge2 / 0.032) * Math.max(0, macro + 0.25);
      const crackDepth = Math.min(1, crackMask * 0.95 + crack2 * 0.65);

      // Transverse expansion joint seam across tile
      const jointDist = Math.min(v, 1 - v, Math.abs(v - 0.5));
      const jointDepth = jointDist < 0.008 ? (1 - jointDist / 0.008) * 0.75 : 0;

      // Tire wear grooves down lanes
      const d1 = Math.exp(-Math.pow((u - 0.24) / 0.065, 2));
      const d2 = Math.exp(-Math.pow((u - 0.37) / 0.065, 2));
      const d3 = Math.exp(-Math.pow((u - 0.63) / 0.065, 2));
      const d4 = Math.exp(-Math.pow((u - 0.76) / 0.065, 2));
      const wear = Math.min(1, d1 + d2 + d3 + d4);

      // Shoulders subtly warmer/grittier
      const isShoulder = u < 0.065 || u > 0.935 ? 1 : 0;
      const shoulderLift = isShoulder * (trackId === 'canyon' ? 28 : 16);
      const shoulderR = isShoulder && trackId === 'canyon' ? 18 : 0;
      const shoulderB = isShoulder && trackId === 'canyon' ? -12 : 0;

      // Standing water puddle mask on wet roads (0 = damp tarmac, 1 = deep mirror puddle)
      let puddleMask = 0;
      if (isWet) {
        const puddleRaw = fbmPeriodic(u + macro * 0.06, v + streak * 0.04, 3, 2, 3, seed + 409);
        const pNorm = Math.max(0, Math.min(1, (puddleRaw - 0.48) / 0.12));
        puddleMask = pNorm * pNorm * (3 - 2 * pNorm); // smoothstep into sharp puddle shoreline
      }

      // Fine aggregate sparkle specks + weathered tire-track darkening
      const mineralSpeck = hashPeriodic(x, y, W, H, seed + 911) > 0.965 ? 16 : 0;
      const creviceDarken = (crackDepth * 7 + jointDepth * 5) * (1 - puddleMask * 0.65);
      const puddleDarken = puddleMask * 7;
      const tonal = macro * 13 + streak * 9 + fine * 6 + microGrain * 8 + mineralSpeck - wear * (isWet ? 9 : 11) - creviceDarken - puddleDarken;

      imgMap.data[idx] = clampByte(baseR + tonal + shoulderLift + shoulderR);
      imgMap.data[idx + 1] = clampByte(baseG + tonal + shoulderLift + (trackId === 'canyon' ? macro * 6 : 0));
      imgMap.data[idx + 2] = clampByte(baseB + tonal + shoulderLift + shoulderB + (isWet ? macro * 14 + puddleMask * 14 : 6));
      imgMap.data[idx + 3] = 255;

      // High-contrast roughness: glossy specular tire-wear lanes vs matte grained shoulders
      let roughFloat: number;
      if (isWet) {
        const wetShoulder = 0.44 + macro * 0.06 + fine * 0.05;
        const wetTrack = 0.11 + fine * 0.025;
        const wetBase = wetShoulder * (1 - wear * 0.92) + wetTrack * (wear * 0.92);
        const puddleRough = 0.015 + Math.max(0, fine) * 0.008;
        roughFloat = wetBase * (1 - puddleMask) + puddleRough * puddleMask;
      } else {
        const dryMatte = 0.86 + macro * 0.05 + fine * 0.04 + microGrain * 0.04 + isShoulder * 0.06;
        const tireGloss = 0.24 + fine * 0.03;
        roughFloat = dryMatte * (1 - wear * 0.85) + tireGloss * (wear * 0.85);
        // Subtle specular mica flecks in aggregate
        if (mineralSpeck > 0) roughFloat *= 0.6;
      }
      const rb = clampByte(Math.max(0.015, Math.min(0.98, roughFloat)) * 255);
      imgRough.data[idx] = rb;
      imgRough.data[idx + 1] = rb;
      imgRough.data[idx + 2] = rb;
      imgRough.data[idx + 3] = 255;

      // Combined scalar heightfield (0..1) for crisp tangent-space normal map
      // Flatten height smoothly inside puddles so standing water reflects like a glass mirror!
      const rawHeight = 0.62
        + macro * 0.08
        + fine * 0.14
        + microGrain * 0.16
        - wear * 0.06
        - crackDepth * 0.42
        - jointDepth * 0.34;
      const flatWaterLevel = 0.56;
      height[pIdx] = Math.max(0, Math.min(1, rawHeight * (1 - puddleMask * 0.96) + flatWaterLevel * (puddleMask * 0.96)));

      const bb = clampByte(height[pIdx] * 255);
      imgBump.data[idx] = bb;
      imgBump.data[idx + 1] = bb;
      imgBump.data[idx + 2] = bb;
      imgBump.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgMap, 0, 0);
  rCtx.putImageData(imgRough, 0, 0);
  bCtx.putImageData(imgBump, 0, 0);

  // Crisp painted edge & center lane markings (animated chevrons rendered as a dedicated scrolling layer)
  const shoulderW = Math.round(W * 0.055);
  ctx.fillStyle = trackId === 'midnight'
    ? '#00e5ff'
    : trackId === 'canyon'
      ? '#f5b041'
      : trackId === 'coastal'
        ? '#e8f5f0'
        : '#f1f5f9';
  ctx.fillRect(shoulderW + 4, 0, 10, H);
  ctx.fillRect(W - shoulderW - 14, 0, 10, H);

  // Subtle glossy roughness on painted lines
  rCtx.fillStyle = 'rgb(90,90,90)';
  rCtx.fillRect(shoulderW + 4, 0, 10, H);
  rCtx.fillRect(W - shoulderW - 14, 0, 10, H);

  const centerColor = trackId === 'midnight'
    ? '#ff3bc8'
    : trackId === 'canyon'
      ? '#ff8c2b'
      : '#38bdf8';
  ctx.fillStyle = centerColor;
  const dashH = 82;
  const gapH = 46;
  for (let y = 12; y < H; y += dashH + gapH) {
    ctx.fillRect(W * 0.5 - 4, y, 8, dashH);
    rCtx.fillRect(W * 0.5 - 4, y, 8, dashH);
  }

  // Crisp subtle 4-lane dashed markers
  ctx.fillStyle = 'rgba(226, 232, 240, 0.36)';
  for (let y = 20; y < H; y += 104) {
    ctx.fillRect(W * 0.25 - 2, y, 4, 42);
    ctx.fillRect(W * 0.75 - 2, y, 4, 42);
  }

  const map = finalizeTexture(cMap, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(cRough, false, maxAnisotropy);
  const bumpMap = finalizeTexture(cBump, false, maxAnisotropy);
  const normalMap = heightFieldToNormalTexture(height, W, H, isWet ? 2.8 : 3.4, maxAnisotropy);

  const result: RoadTextureSet = pinSurfaceSet({
    map,
    roughnessMap,
    bumpMap,
    normalMap,
    dispose: () => {},
  });
  roadTexCache.set(cacheKey, result);
  return result;
}

/** Seamless alternating red-and-white (day) or glowing cyan-and-magenta (night) racing rumble curb texture */
export function createCurbTexture(trackId: TrackId, maxAnisotropy: number): SurfaceTextureSet {
  const cacheKey = `${trackId}`;
  const cached = curbTexCache.get(cacheKey);
  if (cached) return cached;
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [rC, rCtx] = makeCanvas(S, S);
  const [bC, bCtx] = makeCanvas(S, S);
  const [eC, eCtx] = makeCanvas(S, S);

  const img = ctx.createImageData(S, S);
  const rImg = rCtx.createImageData(S, S);
  const bImg = bCtx.createImageData(S, S);
  const eImg = eCtx.createImageData(S, S);
  const height = new Float32Array(S * S);

  const isNeonCurb = trackId === 'midnight';
  // Motorsport red-and-white curbs on day tracks; glowing cyan-and-magenta curbs on midnight
  const cA = isNeonCurb ? [255, 34, 198] : [230, 30, 44];
  const cB = isNeonCurb ? [0, 238, 255] : [248, 250, 252];

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      // Subtle forward-angled diagonal racing curb stripe
      const bandPhase = (v * 4 + u * 0.35) % 4;
      const isA = Math.floor(bandPhase) % 2 === 0;
      const col = isA ? cA : cB;
      const pIdx = y * S + x;
      const idx = pIdx * 4;
      const macro = fbmPeriodic(u, v, 3, 3, 2, 77) - 0.5;
      const grain = (hashPeriodic(x, y, S, S, 91) - 0.5) * 0.35;
      const rubberScuff = Math.max(0, 1 - u / 0.18) * 0.18 * (0.6 + Math.abs(macro));
      const d = macro * 12 + grain * 8;
      img.data[idx] = clampByte(col[0] * (1 - rubberScuff) + d);
      img.data[idx + 1] = clampByte(col[1] * (1 - rubberScuff) + d);
      img.data[idx + 2] = clampByte(col[2] * (1 - rubberScuff) + d);
      img.data[idx + 3] = 255;

      // Emissive map: bright glowing edges on neon curbs; crisp subtle outer accent strip on day curbs
      const outerStrip = u > 0.80 ? 1.0 : 0.0;
      if (isNeonCurb) {
        const edgeBoost = 0.68 + 0.32 * Math.sin(Math.min(1, u) * Math.PI);
        eImg.data[idx] = clampByte(col[0] * edgeBoost);
        eImg.data[idx + 1] = clampByte(col[1] * edgeBoost);
        eImg.data[idx + 2] = clampByte(col[2] * edgeBoost);
      } else {
        const em = outerStrip * 0.25;
        eImg.data[idx] = clampByte(col[0] * em);
        eImg.data[idx + 1] = clampByte(col[1] * em);
        eImg.data[idx + 2] = clampByte(col[2] * em);
      }
      eImg.data[idx + 3] = 255;

      const rv = clampByte((isNeonCurb ? 56 : 128) + macro * 28 + rubberScuff * 95);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      // Crisp sculpted sawtooth rumble ridges
      const ridge = Math.sin(v * Math.PI * 32) * 0.28 + (u > 0.15 && u < 0.88 ? 0.12 : 0);
      height[pIdx] = Math.max(0, Math.min(1, 0.56 + ridge + grain * 0.12 + macro * 0.05));
      const bv = clampByte(height[pIdx] * 255);
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);
  eCtx.putImageData(eImg, 0, 0);

  const map = finalizeTexture(c, true, maxAnisotropy);
  const roughnessMap = finalizeTexture(rC, false, maxAnisotropy);
  const bumpMap = finalizeTexture(bC, false, maxAnisotropy);
  const emissiveMap = finalizeTexture(eC, true, maxAnisotropy);
  const normalMap = heightFieldToNormalTexture(height, S, S, 3.8, maxAnisotropy);
  const result = pinSurfaceSet({
    map, roughnessMap, bumpMap, normalMap, emissiveMap,
    dispose: () => {},
  });
  curbTexCache.set(cacheKey, result);
  return result;
}

/**
 * Seamless layered terrain albedo + roughness + bump textures tailored per biome.
 * Blends big soft geological/organic patches with fine soil/grass/sand grain.
 */
export function createTerrainTexture(trackId: TrackId, maxAnisotropy: number): SurfaceTextureSet {
  const cacheKey = `${trackId}`;
  const cached = terrainTexCache.get(cacheKey);
  if (cached) return cached;
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [rC, rCtx] = makeCanvas(S, S);
  const [bC, bCtx] = makeCanvas(S, S);

  const img = ctx.createImageData(S, S);
  const rImg = rCtx.createImageData(S, S);
  const bImg = bCtx.createImageData(S, S);
  const height = new Float32Array(S * S);
  const seed = trackId === 'alpine' ? 301 : trackId === 'coastal' ? 401 : trackId === 'canyon' ? 501 : 601;

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const pIdx = y * S + x;
      const idx = pIdx * 4;

      const patch = fbmPeriodic(u, v, 3, 3, 4, seed);            // big soft patches
      const mottling = fbmPeriodic(u, v, 8, 8, 3, seed + 55);     // medium clumps
      const grain = (hashPeriodic(x, y, S, S, seed + 131) - 0.5); // fine grit
      const crack = Math.max(0, 1 - voronoiCrackPeriodic(u + (patch - 0.5) * 0.08, v + (mottling - 0.5) * 0.08, 6, 6, seed + 251) / 0.075);

      let r = 80, g = 80, b = 80, rough = 225, bump = 128;

      if (trackId === 'alpine') {
        // Bright neutral-emerald stylized grass blades so terrain vertex colors pop vibrantly!
        const p = patch * 0.65 + mottling * 0.35;
        const blade = Math.sin(u * 64 + patch * 4.5) * Math.cos(v * 56 + mottling * 3.8) * 12;
        r = 165 + p * 68 + blade * 0.6;
        g = 222 + p * 32 + blade;
        b = 188 + p * 48 + blade * 0.7;
        rough = 175 + (mottling - 0.5) * 28;
        height[pIdx] = Math.max(0, Math.min(1, 0.56 + (mottling - 0.5) * 0.16 + grain * 0.08));
        bump = height[pIdx] * 255;
      } else if (trackId === 'coastal') {
        // Sunlit turquoise-emerald turf + warm cream sand ripples (vertex colors steer biome blend)
        const ripple = Math.sin((u * 12 + v * 3 + mottling * 2.2) * Math.PI * 2) * 0.06;
        const p = patch * 0.65 + mottling * 0.35 + ripple;
        r = 198 + (p - 0.5) * 44;
        g = 232 + (p - 0.5) * 28;
        b = 208 + (p - 0.5) * 38;
        rough = 165 + (patch - 0.5) * 32;
        height[pIdx] = Math.max(0, Math.min(1, 0.56 + ripple * 0.9 + (mottling - 0.5) * 0.14));
        bump = height[pIdx] * 255;
      } else if (trackId === 'canyon') {
        // Radiant Disney Sunset Kingdom coral-amber-gold desert!
        const p = patch * 0.65 + mottling * 0.35;
        r = 240 + (p - 0.5) * 44;
        g = 128 + (p - 0.5) * 58;
        b = 84 + (p - 0.5) * 42;
        rough = 185 + (mottling - 0.5) * 28;
        height[pIdx] = Math.max(0, Math.min(1, 0.62 + (mottling - 0.5) * 0.18));
        bump = height[pIdx] * 255;
      } else {
        // Glossy Starlight Arcade royal-indigo festival grid!
        const grid = (u * 8 % 1 < 0.04 || v * 8 % 1 < 0.04) ? 1 : 0;
        const p = patch * 0.6 + mottling * 0.4;
        r = 46 + (p - 0.5) * 28 + grid * 78;
        g = 24 + (p - 0.5) * 22 + grid * 155;
        b = 98 + (p - 0.5) * 42 + grid * 145;
        rough = grid ? 45 : 95 + (patch - 0.5) * 42;
        height[pIdx] = Math.max(0, Math.min(1, 0.60 + (mottling - 0.5) * 0.12));
        bump = height[pIdx] * 255;
      }

      const gScale = 22;
      img.data[idx] = clampByte(r + grain * gScale);
      img.data[idx + 1] = clampByte(g + grain * gScale * 0.95);
      img.data[idx + 2] = clampByte(b + grain * gScale * 0.9);
      img.data[idx + 3] = 255;

      const rv = clampByte(rough + grain * 18);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const bv = clampByte(bump);
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = finalizeTexture(c, true, maxAnisotropy, 18, 18);
  const roughnessMap = finalizeTexture(rC, false, maxAnisotropy, 18, 18);
  const bumpMap = finalizeTexture(bC, false, maxAnisotropy, 18, 18);
  const normalMap = heightFieldToNormalTexture(
    height,
    S,
    S,
    trackId === 'canyon' ? 4.4 : trackId === 'alpine' ? 3.2 : 2.4,
    maxAnisotropy,
    18,
    18
  );

  const result = pinSurfaceSet({
    map, roughnessMap, bumpMap, normalMap,
    dispose: () => {},
  });
  terrainTexCache.set(cacheKey, result);
  return result;
}

/**
 * Seamless generic natural surface noise texture set (rock, bark, foliage, snow, brushed metal, carbon).
 * Used to eliminate every flat untextured solid colour in the scene.
 */
export function createOrganicSurfaceTextures(
  kind: 'rock' | 'sandstone' | 'bark' | 'foliage' | 'snow' | 'metal' | 'carbon' | 'rubber' | 'flake' | 'roof',
  baseHex: string,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1
): SurfaceTextureSet {
  const cacheKey = `${kind}_${baseHex}_${repeatX}_${repeatY}`;
  const cached = organicTexCache.get(cacheKey);
  if (cached) return cached;
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [rC, rCtx] = makeCanvas(S, S);
  const [bC, bCtx] = makeCanvas(S, S);

  const img = ctx.createImageData(S, S);
  const rImg = rCtx.createImageData(S, S);
  const bImg = bCtx.createImageData(S, S);
  const height = new Float32Array(S * S);

  const base = new THREE.Color(baseHex);
  const br = base.r * 255;
  const bg = base.g * 255;
  const bb = base.b * 255;
  const seed = kind.charCodeAt(0) * 19 + kind.charCodeAt(kind.length - 1) * 43;

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const pIdx = y * S + x;
      const idx = pIdx * 4;

      const macro = fbmPeriodic(u, v, 3, 3, 3, seed) - 0.5;
      const fine = fbmPeriodic(u, v, 12, 12, 2, seed + 59) - 0.5;
      const grain = hashPeriodic(x, y, S, S, seed + 193) - 0.5;

      let r = br, g = bg, b = bb, rough = 180, bump = 128;

      if (kind === 'rock') {
        const wu = u + macro * 0.08 + fine * 0.02;
        const wv = v + macro * 0.07 + fine * 0.02;
        const c1 = Math.max(0, 1 - voronoiCrackPeriodic(wu, wv, 4, 4, seed + 317) / 0.085);
        const c2 = Math.max(0, 1 - voronoiCrackPeriodic(wu, wv, 9, 9, seed + 419) / 0.06);
        const fracture = Math.min(1, c1 * 0.95 + c2 * 0.5);

        const d = macro * 68 + fine * 34 + grain * 26 - fracture * 58;
        r += d; g += d * 0.96; b += d * 0.92;
        rough = 228 + macro * 42 + grain * 22 + fracture * 26;
        height[pIdx] = Math.max(0, Math.min(1, 0.72 + macro * 0.24 + fine * 0.16 + grain * 0.1 - fracture * 0.62));
        bump = height[pIdx] * 255;
      } else if (kind === 'sandstone') {
        const wu = u + macro * 0.07;
        const wv = v + macro * 0.05;
        const strata = Math.sin((v * 9 + macro * 1.45) * Math.PI * 2) * 0.5
          + Math.sin((v * 23 + fine * 0.8) * Math.PI * 2) * 0.25;
        const beddingCrack = Math.pow(Math.max(0, -Math.sin((v * 9 + macro * 1.45) * Math.PI * 2)), 4.0);
        const vertCrack = Math.max(0, 1 - voronoiCrackPeriodic(wu, wv, 5, 3, seed + 521) / 0.075);
        const fracture = Math.min(1, beddingCrack * 0.85 + vertCrack * 0.72);

        r += strata * 34 + macro * 44 + grain * 22 - fracture * 52;
        g += strata * 22 + macro * 28 + grain * 18 - fracture * 34;
        b += strata * 12 + macro * 18 + grain * 14 - fracture * 22;
        rough = 224 + strata * 26 + grain * 22 + fracture * 24;
        height[pIdx] = Math.max(0, Math.min(1, 0.68 + strata * 0.2 + fine * 0.12 + grain * 0.1 - fracture * 0.58));
        bump = height[pIdx] * 255;
      } else if (kind === 'bark') {
        const ridge = fbmPeriodic(u, v, 12, 2, 3, seed + 13) - 0.5;
        const d = ridge * 64 + macro * 28 + grain * 20;
        r += d * 1.1; g += d * 0.85; b += d * 0.68;
        rough = 232 + ridge * 30;
        bump = 128 + ridge * 110 + grain * 32;
        height[pIdx] = bump / 255;
      } else if (kind === 'foliage') {
        const d = macro * 54 + fine * 38 + grain * 20;
        r += d * 0.72 + (macro > 0.1 ? 8 : 0);
        g += d * 1.18;
        b += d * 0.65;
        rough = 205 + macro * 48 + fine * 28;
        bump = 128 + fine * 76 + grain * 42;
        height[pIdx] = bump / 255;
      } else if (kind === 'snow') {
        const drift = macro * 28 + fine * 14;
        r += drift * 0.88 + grain * 10;
        g += drift * 0.94 + grain * 10;
        b += drift * 1.05 + grain * 12;
        const sparkle = grain > 0.44 ? -75 : 0;
        rough = 172 + macro * 48 + sparkle;
        bump = 128 + macro * 56 + fine * 34 + grain * 18;
        height[pIdx] = bump / 255;
      } else if (kind === 'metal') {
        const brush = fbmPeriodic(u, v, 3, 28, 2, seed + 7) - 0.5;
        const grime = macro * 32;
        const d = brush * 26 + grime + grain * 12;
        r += d; g += d; b += d * 1.02;
        rough = 92 + Math.abs(macro) * 78 + brush * 34;
        bump = 128 + brush * 46 + grain * 16;
        height[pIdx] = bump / 255;
      } else if (kind === 'carbon') {
        const cell = ((Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0) ? 1 : -1;
        const subX = (x % 4) / 4;
        const subY = (y % 4) / 4;
        const strand = cell > 0 ? Math.sin(subX * Math.PI) : Math.sin(subY * Math.PI);
        const wv = (strand - 0.5) * 26 + macro * 14;
        r += wv; g += wv; b += wv * 1.08;
        rough = 86 + (1 - strand) * 58 + macro * 26;
        bump = 128 + (strand - 0.5) * 68;
        height[pIdx] = bump / 255;
      } else if (kind === 'rubber') {
        const d = macro * 16 + fine * 14 + grain * 20;
        r += d; g += d; b += d;
        rough = 212 + macro * 30 + grain * 22;
        bump = 128 + fine * 42 + grain * 58;
        height[pIdx] = bump / 255;
      } else if (kind === 'flake') {
        const flake = hashPeriodic(x, y, S, S, seed + 503) > 0.7 ? 14 : -4;
        const soft = macro * 10;
        r += soft + flake * 0.55;
        g += soft + flake * 0.55;
        b += soft + flake * 0.55;
        rough = 52 + macro * 22 + (flake > 0 ? -18 : 10);
        bump = 128 + flake * 1.4 + grain * 10;
        height[pIdx] = bump / 255;
      } else if (kind === 'roof') {
        const tileY = Math.sin(v * Math.PI * 16) * 0.4;
        const tileX = Math.sin(u * Math.PI * 12) * 0.25;
        const d = (tileY + tileX) * 32 + macro * 42 + grain * 20;
        r += d * 1.1; g += d * 0.8; b += d * 0.65;
        rough = 214 + macro * 42;
        bump = 128 + (tileY + tileX) * 72 + grain * 26;
        height[pIdx] = bump / 255;
      }

      img.data[idx] = clampByte(r);
      img.data[idx + 1] = clampByte(g);
      img.data[idx + 2] = clampByte(b);
      img.data[idx + 3] = 255;

      const rv = clampByte(rough);
      rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      const bv = clampByte(bump);
      bImg.data[idx] = bImg.data[idx + 1] = bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = finalizeTexture(c, true, maxAnisotropy, repeatX, repeatY);
  const roughnessMap = finalizeTexture(rC, false, maxAnisotropy, repeatX, repeatY);
  const bumpMap = finalizeTexture(bC, false, maxAnisotropy, repeatX, repeatY);
  const nStrength = kind === 'rock' || kind === 'sandstone' ? 4.8 : kind === 'bark' ? 3.0 : kind === 'carbon' ? 2.2 : 1.8;
  const normalMap = heightFieldToNormalTexture(height, S, S, nStrength, maxAnisotropy, repeatX, repeatY);
  const result = pinSurfaceSet({
    map, roughnessMap, bumpMap, normalMap,
    dispose: () => {},
  });
  organicTexCache.set(cacheKey, result);
  return result;
}

/** Building window facade texture with weathered cladding noise & warm/cool interiors */
export function createBuildingFacadeTexture(isNight: boolean, tintHex: string, maxAnisotropy: number): THREE.CanvasTexture {
  const cacheKey = `facade_${isNight ? 1 : 0}_${tintHex}`;
  const cached = rawCanvasTexCache.get(cacheKey);
  if (cached) return cached;
  const [c, ctx] = makeCanvas(256, 512);
  const base = new THREE.Color(isNight ? '#0e1422' : tintHex);
  const img = ctx.createImageData(256, 512);
  for (let y = 0; y < 512; y++) {
    const v = y / 512;
    const heightShade = isNight ? (1 - v) * 8 : (v - 0.5) * 18;
    for (let x = 0; x < 256; x++) {
      const u = x / 256;
      const idx = (y * 256 + x) * 4;
      const m = (fbmPeriodic(u, v, 3, 6, 3, 181) - 0.5) * 32;
      const g = (hashPeriodic(x, y, 256, 512, 223) - 0.5) * 16;
      img.data[idx] = clampByte(base.r * 255 + m + g + heightShade);
      img.data[idx + 1] = clampByte(base.g * 255 + m + g + heightShade);
      img.data[idx + 2] = clampByte(base.b * 255 + m + g + heightShade);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const cols = 8;
  const rows = 24;
  const cellW = 256 / cols;
  const cellH = 512 / rows;

  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const lit = hashPeriodic(col, r, cols, rows, 491);
      const jitter = (hashPeriodic(col, r, cols, rows, 509) - 0.5) * 28;
      if (isNight) {
        if (lit > 0.42) {
          ctx.fillStyle = lit > 0.88
            ? `rgb(${clampByte(125 + jitter)},${clampByte(211 + jitter)},252)`
            : lit > 0.68
              ? `rgb(253,${clampByte(226 + jitter)},${clampByte(142 + jitter)})`
              : `rgb(${clampByte(242 + jitter)},${clampByte(206 + jitter)},${clampByte(158 + jitter)})`;
        } else {
          ctx.fillStyle = `rgb(${clampByte(24 + jitter * 0.4)},${clampByte(33 + jitter * 0.4)},${clampByte(52 + jitter * 0.5)})`;
        }
      } else {
        const shade = lit > 0.5 ? 205 : 122;
        ctx.fillStyle = `rgba(${clampByte(shade + jitter)},${clampByte(shade + 22 + jitter)},${clampByte(shade + 40 + jitter)},0.68)`;
      }
      ctx.fillRect(col * cellW + 4, r * cellH + 4, cellW - 8, cellH - 8);
    }
  }
  const tex = pinTexture(finalizeTexture(c, true, maxAnisotropy, 1, 1, THREE.ClampToEdgeWrapping));
  rawCanvasTexCache.set(cacheKey, tex);
  return tex;
}

/** Overhead checkered start/finish gantry banner with subtle weathered matte texture */
export function createStartBannerTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const cacheKey = 'start_banner';
  const cached = rawCanvasTexCache.get(cacheKey);
  if (cached) return cached;
  const [c, ctx] = makeCanvas(1024, 192);
  ctx.fillStyle = '#0d1118';
  ctx.fillRect(0, 0, 1024, 192);

  // Subtle metallic panel grain across banner
  for (let i = 0; i < 6500; i++) {
    const a = 0.03 + Math.random() * 0.05;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a * 1.4})`;
    ctx.fillRect(Math.random() * 1024, Math.random() * 192, 2 + Math.random() * 8, 1);
  }

  // Checkered strips on left and right edges
  const size = 24;
  for (let y = 0; y < 192; y += size) {
    for (let x = 0; x < 168; x += size) {
      const isWhite = (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0;
      ctx.fillStyle = isWhite ? '#f1f5f9' : '#111827';
      ctx.fillRect(x, y, size, size);
      ctx.fillRect(1024 - 168 + x, y, size, size);
    }
  }

  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(168, 0, 688, 12);
  ctx.fillRect(168, 180, 688, 12);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 68px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('APEX OVERDRIVE', 512, 92);

  ctx.fillStyle = '#f59e0b';
  ctx.font = '600 22px "Chakra Petch", sans-serif';
  ctx.fillText('START  /  FINISH', 512, 148);

  const tex = pinTexture(finalizeTexture(c, true, maxAnisotropy, 1, 1, THREE.ClampToEdgeWrapping));
  rawCanvasTexCache.set(cacheKey, tex);
  return tex;
}

/** Glowing chevron boost pad texture */
export function createBoostPadTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const cacheKey = 'boost_pad';
  const cached = rawCanvasTexCache.get(cacheKey);
  if (cached) return cached;
  const [c, ctx] = makeCanvas(256, 512);
  ctx.fillStyle = 'rgba(6, 20, 38, 0.9)';
  ctx.fillRect(0, 0, 256, 512);

  // Fine energy scan grain
  for (let i = 0; i < 1600; i++) {
    ctx.fillStyle = `rgba(56,189,248,${Math.random() * 0.14})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 512, 1 + Math.random() * 6, 1.5);
  }

  ctx.fillStyle = '#06b6d4';
  ctx.fillRect(0, 0, 14, 512);
  ctx.fillRect(242, 0, 14, 512);

  for (let i = 0; i < 4; i++) {
    const y = 70 + i * 124;
    const grad = ctx.createLinearGradient(0, y - 40, 0, y + 40);
    grad.addColorStop(0, '#67e8f9');
    grad.addColorStop(0.5, '#06b6d4');
    grad.addColorStop(1, '#f59e0b');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 26;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(40, y + 44);
    ctx.lineTo(128, y - 28);
    ctx.lineTo(216, y + 44);
    ctx.stroke();
  }

  const tex = pinTexture(finalizeTexture(c, true, maxAnisotropy, 1, 1, THREE.RepeatWrapping));
  rawCanvasTexCache.set(cacheKey, tex);
  return tex;
}

/** High-visibility turn chevron warning sign with weathered surface grain */
export function createChevronSignTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const cacheKey = 'chevron_sign';
  const cached = rawCanvasTexCache.get(cacheKey);
  if (cached) return cached;
  const [c, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 22;
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(32, 22);
  ctx.lineTo(88, 64);
  ctx.lineTo(32, 106);
  ctx.stroke();
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.12)';
    ctx.fillRect(Math.random() * 128, Math.random() * 128, 2, 2);
  }
  const tex = pinTexture(finalizeTexture(c, true, maxAnisotropy, 1, 1, THREE.ClampToEdgeWrapping));
  rawCanvasTexCache.set(cacheKey, tex);
  return tex;
}

/** Dark soft-edged chassis contact shadow with four anchored tire patches */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);

  // Outer soft ambient penumbra around vehicle footprint
  const outer = ctx.createRadialGradient(128, 128, 36, 128, 128, 124);
  outer.addColorStop(0.0, 'rgba(0,0,0,0.92)');
  outer.addColorStop(0.55, 'rgba(0,0,0,0.72)');
  outer.addColorStop(0.82, 'rgba(0,0,0,0.28)');
  outer.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, 256, 256);

  // Tight dark underbody occlusion rectangle (keeps under-chassis firmly planted)
  ctx.save();
  ctx.filter = 'blur(12px)';
  ctx.fillStyle = 'rgba(0,0,0,0.96)';
  ctx.beginPath();
  ctx.roundRect(48, 30, 160, 196, 36);
  ctx.fill();
  ctx.restore();

  // Four extra-dark corner tire contact patches so wheels weld directly to asphalt
  ctx.save();
  ctx.filter = 'blur(6px)';
  ctx.fillStyle = 'rgba(0,0,0,1.0)';
  for (const [tx, ty] of [[54, 62], [202, 62], [54, 194], [202, 194]]) {
    ctx.beginPath();
    ctx.ellipse(tx, ty, 22, 34, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Soft linear contact shadow strip texture for roadside guardrails & barriers */
export function createBarrierShadowTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(64, 64);
  const g = ctx.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0.0, 'rgba(0,0,0,0)');
  g.addColorStop(0.28, 'rgba(0,0,0,0.45)');
  g.addColorStop(0.5, 'rgba(0,0,0,0.82)');
  g.addColorStop(0.72, 'rgba(0,0,0,0.45)');
  g.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** Soft circular smoke/puff texture with internal cloud mottling */
export function createSmokeTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  const img = ctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const dx = (x - 64) / 60;
      const dy = (y - 64) / 60;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const falloff = Math.max(0, 1 - dist);
      const cloud = fbmPeriodic(x / 128, y / 128, 3, 3, 3, 811);
      const alpha = Math.pow(falloff, 1.5) * (0.65 + cloud * 0.55);
      const idx = (y * 128 + x) * 4;
      img.data[idx] = 248;
      img.data[idx + 1] = 250;
      img.data[idx + 2] = 252;
      img.data[idx + 3] = clampByte(alpha * 225);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Layered seamless FBM equirectangular sky dome with natural soft clouds & haze */
export function createSkyGradientTexture(topHex: string, horizonHex: string, bottomHex: string, isNight: boolean): THREE.CanvasTexture {
  const cacheKey = `sky_${topHex}_${horizonHex}_${bottomHex}_${isNight ? 1 : 0}`;
  const cached = rawCanvasTexCache.get(cacheKey);
  if (cached) return cached;
  const W = 256;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);
  const img = ctx.createImageData(W, H);

  const cTop = new THREE.Color(topHex);
  const cHor = new THREE.Color(horizonHex);
  const cBot = new THREE.Color(bottomHex);

  for (let y = 0; y < H; y++) {
    const v = y / H;
    let r = 0, g = 0, b = 0;
    if (v < 0.5) {
      const t = Math.pow(v / 0.5, 1.15);
      r = THREE.MathUtils.lerp(cTop.r, cHor.r, t) * 255;
      g = THREE.MathUtils.lerp(cTop.g, cHor.g, t) * 255;
      b = THREE.MathUtils.lerp(cTop.b, cHor.b, t) * 255;
    } else {
      const t = Math.min(1, (v - 0.5) / 0.14);
      r = THREE.MathUtils.lerp(cHor.r, cBot.r, t) * 255;
      g = THREE.MathUtils.lerp(cHor.g, cBot.g, t) * 255;
      b = THREE.MathUtils.lerp(cHor.b, cBot.b, t) * 255;
    }

    const altitudeFade = !isNight && v > 0.05 && v < 0.52 ? Math.sin(((v - 0.05) / 0.47) * Math.PI) : 0;
    const horBand = !isNight ? Math.exp(-Math.pow((v - 0.50) * 11.0, 2)) : 0;
    const urbanBand = isNight && v < 0.52 ? Math.exp(-Math.pow((v - 0.48) * 9.5, 2)) : 0;

    for (let x = 0; x < W; x++) {
      const u = x / W;
      const idx = (y * W + x) * 4;
      const dither = (hashPeriodic(x, y, W, H, 991) - 0.5) * 3.5;

      let cr = r + dither;
      let cg = g + dither;
      let cb = b + dither;

      if (!isNight && v > 0.05 && v < 0.52) {
        const cloudField = fbmPeriodic(u, v * 1.45, 5, 3, 3, 709);
        const density = Math.max(0, cloudField - 0.45) * 2.35 * altitudeFade;
        const alpha = Math.min(0.76, density);
        if (alpha > 0.01) {
          const sunOffset = valueNoisePeriodic(u, Math.max(0.02, v - 0.032) * 1.45, 5, 3, 709);
          const litEdge = THREE.MathUtils.clamp((cloudField - sunOffset) * 3.6 + 0.55, 0.0, 1.0);
          const sunMix = Math.pow(v / 0.52, 1.45);
          const baseR = THREE.MathUtils.lerp(cTop.r * 195 + 48, cHor.r * 220 + 26, sunMix);
          const baseG = THREE.MathUtils.lerp(cTop.g * 205 + 50, cHor.g * 214 + 18, sunMix);
          const baseB = THREE.MathUtils.lerp(cTop.b * 218 + 52, cHor.b * 210 + 14, sunMix);
          const topR = THREE.MathUtils.lerp(255, Math.min(255, cHor.r * 255 + 32), sunMix * 0.65);
          const topG = THREE.MathUtils.lerp(252, Math.min(255, cHor.g * 255 + 18), sunMix * 0.65);
          const topB = THREE.MathUtils.lerp(246, Math.min(255, cHor.b * 255 + 8), sunMix * 0.55);
          cr = THREE.MathUtils.lerp(cr, THREE.MathUtils.lerp(baseR, topR, litEdge), alpha);
          cg = THREE.MathUtils.lerp(cg, THREE.MathUtils.lerp(baseG, topG, litEdge), alpha);
          cb = THREE.MathUtils.lerp(cb, THREE.MathUtils.lerp(baseB, topB, litEdge), alpha);
        }
        cr = THREE.MathUtils.lerp(cr, cHor.r * 255 + 14, horBand * 0.30);
        cg = THREE.MathUtils.lerp(cg, cHor.g * 255 + 10, horBand * 0.28);
        cb = THREE.MathUtils.lerp(cb, cHor.b * 255 + 6, horBand * 0.22);
      } else if (isNight && v < 0.52) {
        const haze = (fbmPeriodic(u, v * 1.2, 5, 3, 2, 829) - 0.48) * 26;
        cr += haze * 0.7 + urbanBand * 26;
        cg += haze * 0.9 + urbanBand * 18;
        cb += haze * 1.4 + urbanBand * 38;
      }

      img.data[idx] = clampByte(cr);
      img.data[idx + 1] = clampByte(cg);
      img.data[idx + 2] = clampByte(cb);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  if (isNight) {
    // Color-temperature varied crisp starfield (cool blue-white, neutral, faint warm gold)
    const starPalette = ['226,240,255', '196,222,255', '255,244,220', '255,255,255'];
    for (let i = 0; i < 420; i++) {
      const rx = hashPeriodic(i, 17, 1024, 1024, 313);
      const ry = hashPeriodic(i, 53, 1024, 1024, 617);
      const x = rx * W;
      const y = Math.pow(ry, 1.35) * H * 0.43;
      const alpha = 0.20 + hashPeriodic(i, 91, 1024, 1024, 809) * 0.75;
      const col = starPalette[i % starPalette.length];
      ctx.fillStyle = `rgba(${col},${alpha})`;
      const s = i % 11 === 0 ? 1.85 : 1;
      ctx.fillRect(x, y, s, s);
    }
  }

  const tex = pinTexture(new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  rawCanvasTexCache.set(cacheKey, tex);
  return tex;
}

/**
 * Generates high-anisotropy seamless radial racing tire tread PBR maps
 * (circumferential rain channels, diagonal chevron sipes, shoulder blocks & satin sidewall bands)
 * mapped cleanly to LatheGeometry UVs (u = around wheel, v = bead -> tread crown -> bead).
 */
export function createTireTreadTexture(maxAnisotropy = 8): SurfaceTextureSet {
  const cacheKey = 'tire_tread_pbr_v1';
  const cached = organicTexCache.get(cacheKey);
  if (cached) return cached;

  const W = 256;
  const H = 256;
  const [cMap, ctx] = makeCanvas(W, H);
  const [cRough, rCtx] = makeCanvas(W, H);
  const [cBump, bCtx] = makeCanvas(W, H);
  const imgMap = ctx.createImageData(W, H);
  const imgRough = rCtx.createImageData(W, H);
  const imgBump = bCtx.createImageData(W, H);
  const heightField = new Float32Array(W * H);

  for (let y = 0; y < H; y++) {
    const v = y / H; // 0 & 1 = inner/outer bead sidewalls, 0.5 = tread centerline
    const distFromCenter = Math.abs(v - 0.5);
    const inTread = distFromCenter < 0.285;
    const inShoulder = distFromCenter >= 0.215 && distFromCenter < 0.285;

    for (let x = 0; x < W; x++) {
      const u = x / W;
      const idx = (y * W + x) * 4;
      const micro = hashPeriodic(x, y, W, H, 511);

      let h = 0.72 + (micro - 0.5) * 0.08;
      let lum = 22 + micro * 9;
      let rough = 212 + micro * 22;

      if (inTread) {
        // 4 crisp circumferential rain grooves across tread crown
        const g1 = Math.abs(distFromCenter - 0.048);
        const g2 = Math.abs(distFromCenter - 0.132);
        const isMainGroove = g1 < 0.015 || g2 < 0.013;

        // Seamless diagonal chevron tread sipes wrapping cleanly 8 times around tire
        const chevron = (u * 8.0 + distFromCenter * 5.2) % 1.0;
        const isSipe = (chevron < 0.14 || (inShoulder && chevron > 0.48 && chevron < 0.60));

        if (isMainGroove) {
          h = 0.14;
          lum = 10;
          rough = 246;
        } else if (isSipe) {
          h = inShoulder ? 0.24 : 0.34;
          lum = 13;
          rough = 240;
        } else {
          // Slightly scrubbed racing slick grip sheen on raised tread blocks
          h = 0.86 + (micro - 0.5) * 0.07;
          lum = 26 + micro * 10;
          rough = 192 + micro * 22;
        }
      } else {
        // Sidewall concentric molding rib + satin tire dressing contrast
        const rib = Math.abs(distFromCenter - 0.345) < 0.008 || Math.abs(distFromCenter - 0.39) < 0.006;
        // Subtle periodic sidewall block notches
        const dash = ((u * 24.0) % 1.0) < 0.55 && distFromCenter > 0.305 && distFromCenter < 0.335;
        if (rib) {
          h = 0.82;
          lum = 30;
          rough = 166;
        } else if (dash) {
          h = 0.78;
          lum = 32;
          rough = 178;
        } else {
          h = 0.56 + (micro - 0.5) * 0.05;
          lum = 19 + micro * 7;
          rough = 162 + micro * 26;
        }
      }

      heightField[y * W + x] = h;
      imgMap.data[idx] = clampByte(lum);
      imgMap.data[idx + 1] = clampByte(lum + 1);
      imgMap.data[idx + 2] = clampByte(lum + 3);
      imgMap.data[idx + 3] = 255;

      const rv = clampByte(rough);
      imgRough.data[idx] = rv;
      imgRough.data[idx + 1] = rv;
      imgRough.data[idx + 2] = rv;
      imgRough.data[idx + 3] = 255;

      const bv = clampByte(h * 255);
      imgBump.data[idx] = bv;
      imgBump.data[idx + 1] = bv;
      imgBump.data[idx + 2] = bv;
      imgBump.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgMap, 0, 0);
  rCtx.putImageData(imgRough, 0, 0);
  bCtx.putImageData(imgBump, 0, 0);

  const map = finalizeTexture(cMap, true, maxAnisotropy, 1, 1);
  const roughnessMap = finalizeTexture(cRough, false, maxAnisotropy, 1, 1);
  const bumpMap = finalizeTexture(cBump, false, maxAnisotropy, 1, 1);
  const normalMap = heightFieldToNormalTexture(heightField, W, H, 2.8, maxAnisotropy, 1, 1);

  const set = pinSurfaceSet({ map, roughnessMap, bumpMap, normalMap, dispose: () => {} });
  organicTexCache.set(cacheKey, set);
  return set;
}

/**
 * Generates radial brushed carbon-steel cross-drilled brake rotor PBR maps
 * aligned to CylinderGeometry cap UVs centered at (0.5, 0.5).
 */
export function createBrakeRotorTexture(maxAnisotropy = 8): SurfaceTextureSet {
  const cacheKey = 'brake_rotor_pbr_v1';
  const cached = organicTexCache.get(cacheKey);
  if (cached) return cached;

  const W = 256;
  const H = 256;
  const [cMap, ctx] = makeCanvas(W, H);
  const [cRough, rCtx] = makeCanvas(W, H);
  const [cBump, bCtx] = makeCanvas(W, H);
  const imgMap = ctx.createImageData(W, H);
  const imgRough = rCtx.createImageData(W, H);
  const imgBump = bCtx.createImageData(W, H);
  const heightField = new Float32Array(W * H);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const dx = x / W - 0.5;
      const dy = y / H - 0.5;
      const r = Math.hypot(dx, dy) * 2.0; // 0 = center, 1 = outer edge
      const ang = Math.atan2(dy, dx);

      let lum = 152;
      let rough = 86;
      let h = 0.78;

      if (r < 0.44) {
        // Dark anodized forged aluminum rotor hat
        lum = 34 + Math.sin(r * 90) * 4;
        rough = 148;
        h = 0.65;
      } else if (r < 0.96) {
        // Concentric pad-swept brushed steel grooves
        const ring = Math.sin(r * 190.0) * 0.5 + 0.5;
        const fine = Math.sin(r * 410.0) * 0.5 + 0.5;
        lum = 128 + ring * 44 + fine * 18;
        rough = 62 + (1 - ring) * 38;
        h = 0.74 + ring * 0.14;

        // Spiral cross-drilled cooling vents (12 curved arrays x 3 radial holes)
        let isHole = false;
        const sectors = 12;
        const secAngle = ((ang + Math.PI * 3) % (Math.PI * 2)) / (Math.PI * 2) * sectors;
        const frac = secAngle - Math.floor(secAngle);
        for (const hr of [0.56, 0.70, 0.84]) {
          const targetFrac = 0.25 + (hr - 0.56) * 1.15;
          const ad = (frac - targetFrac) * (Math.PI * 2 / sectors) * r;
          const rd = r - hr;
          if (ad * ad + rd * rd < 0.00145) {
            isHole = true;
            break;
          }
        }
        // 6 machined cooling slots between drilled arcs
        const slotDist = Math.abs(frac - 0.78 - (r - 0.70) * 0.95);
        const isSlot = slotDist < 0.04 && r > 0.52 && r < 0.90;

        if (isHole || isSlot) {
          lum = 14;
          rough = 235;
          h = 0.12;
        }
      } else {
        lum = 72;
        rough = 120;
        h = 0.5;
      }

      heightField[y * W + x] = h;
      imgMap.data[idx] = clampByte(lum);
      imgMap.data[idx + 1] = clampByte(lum + 3);
      imgMap.data[idx + 2] = clampByte(lum + 8);
      imgMap.data[idx + 3] = 255;

      const rv = clampByte(rough);
      imgRough.data[idx] = rv;
      imgRough.data[idx + 1] = rv;
      imgRough.data[idx + 2] = rv;
      imgRough.data[idx + 3] = 255;

      const bv = clampByte(h * 255);
      imgBump.data[idx] = bv;
      imgBump.data[idx + 1] = bv;
      imgBump.data[idx + 2] = bv;
      imgBump.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgMap, 0, 0);
  rCtx.putImageData(imgRough, 0, 0);
  bCtx.putImageData(imgBump, 0, 0);

  const map = finalizeTexture(cMap, true, maxAnisotropy, 1, 1);
  const roughnessMap = finalizeTexture(cRough, false, maxAnisotropy, 1, 1);
  const bumpMap = finalizeTexture(cBump, false, maxAnisotropy, 1, 1);
  const normalMap = heightFieldToNormalTexture(heightField, W, H, 3.2, maxAnisotropy, 1, 1);

  const set = pinSurfaceSet({ map, roughnessMap, bumpMap, normalMap, dispose: () => {} });
  organicTexCache.set(cacheKey, set);
  return set;
}

