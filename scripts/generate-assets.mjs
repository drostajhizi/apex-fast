import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const TEX_DIR = path.join(ROOT, 'public/assets/textures');
const TRACK_DIR = path.join(ROOT, 'public/assets/tracks');
const AUDIO_DIR = path.join(ROOT, 'public/assets/audio');

for (const dir of [TEX_DIR, TRACK_DIR, AUDIO_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// --- Pure Node PNG Encoder (CRC32 + deflateSync, RGB 8-bit) ---
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const body = Buffer.concat([t, data]);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}
function writePngRGB(filePath, w, h, rgbBuffer) {
  const stride = w * 3;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOut = y * (stride + 1);
    const rowIn = y * stride;
    raw[rowOut] = 1; // Sub filter for dramatically better lossless compression
    for (let x = 0; x < stride; x++) {
      const cur = rgbBuffer[rowIn + x];
      const left = x >= 3 ? rgbBuffer[rowIn + x - 3] : 0;
      raw[rowOut + 1 + x] = (cur - left) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
  return png.length;
}

// --- Noise helpers (periodic seamless) ---
function hashP(ix, iy, px, py, seed) {
  const wx = ((ix % px) + px) % px;
  const wy = ((iy % py) + py) % py;
  let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function smooth(t) { return t * t * (3 - 2 * t); }
function vNoise(u, v, px, py, seed) {
  const x = u * px, y = v * py;
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = smooth(x - ix), fy = smooth(y - iy);
  const a = hashP(ix, iy, px, py, seed);
  const b = hashP(ix + 1, iy, px, py, seed);
  const c = hashP(ix, iy + 1, px, py, seed);
  const d = hashP(ix + 1, iy + 1, px, py, seed);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}
function fbm(u, v, px, py, oct, seed) {
  let sum = 0, amp = 0.5, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vNoise(u, v, px << i, py << i, seed + i * 31);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}
function clampB(v) { return v < 0 ? 0 : v > 255 ? 255 : v | 0; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// --- 1. Generate 1024x1024 Realistic Motorsport Road PBR Albedo + Normal Maps ---
const roadConfigs = {
  alpine: { base: [31, 35, 44], edge: [232, 238, 246], center: [56, 189, 248], seed: 11 },
  coastal: { base: [34, 39, 47], edge: [238, 245, 242], center: [56, 189, 248], seed: 22 },
  canyon: { base: [44, 38, 39], edge: [245, 212, 160], center: [245, 148, 48], seed: 33 },
  midnight: { base: [21, 25, 36], edge: [0, 229, 255], center: [255, 58, 200], seed: 44 },
};

let totalBytes = 0;
for (const [id, cfg] of Object.entries(roadConfigs)) {
  const S = 1024;
  const rgb = Buffer.alloc(S * S * 3);
  const height = new Float32Array(S * S);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = (y * S + x) * 3;
      const macro = fbm(u, v, 4, 8, 3, cfg.seed);
      const mid = fbm(u, v, 16, 32, 2, cfg.seed + 101);
      const grain = (hashP(x, y, S, S, cfg.seed + 211) - 0.5) * 0.22;
      const sparkle = hashP(x, y, S, S, cfg.seed + 509) > 0.986 ? 26 : 0;

      // Pronounced twin rubber tire-wear lanes in each half of the track
      const d1 = Math.exp(-Math.pow((u - 0.24) / 0.062, 2));
      const d2 = Math.exp(-Math.pow((u - 0.37) / 0.062, 2));
      const d3 = Math.exp(-Math.pow((u - 0.63) / 0.062, 2));
      const d4 = Math.exp(-Math.pow((u - 0.76) / 0.062, 2));
      const wear = Math.min(1, d1 + d2 + d3 + d4);
      const shade = (macro - 0.5) * 14 + (mid - 0.5) * 10 + grain * 18 + sparkle - wear * 11;

      let r = cfg.base[0] + shade;
      let g = cfg.base[1] + shade;
      let b = cfg.base[2] + shade * 1.15;

      let h = 0.52 + (macro - 0.5) * 0.16 + (mid - 0.5) * 0.22 + grain * 0.36 - wear * 0.09;

      // Clean outer asphalt shoulders (3D rumble curbs sit directly outside this ribbon)
      if (u < 0.045 || u > 0.955) {
        r -= 4; g -= 4; b -= 3;
        h += 0.06;
      }

      // Crisp edge speed lines
      if ((u >= 0.056 && u <= 0.072) || (u >= 0.928 && u <= 0.944)) {
        r = cfg.edge[0]; g = cfg.edge[1]; b = cfg.edge[2];
        h = 0.62;
      }

      // Center vibrant dashed stripe
      if (Math.abs(u - 0.5) < 0.008 && ((v * 4) % 1) < 0.60) {
        r = cfg.center[0]; g = cfg.center[1]; b = cfg.center[2];
        h = 0.60;
      }

      // Crisp 4-lane dashed markers
      if ((Math.abs(u - 0.25) < 0.0038 || Math.abs(u - 0.75) < 0.0038) && ((v * 8) % 1) < 0.42) {
        r = lerp(r, 232, 0.48);
        g = lerp(g, 238, 0.48);
        b = lerp(b, 246, 0.48);
      }

      rgb[idx] = clampB(r);
      rgb[idx + 1] = clampB(g);
      rgb[idx + 2] = clampB(b);
      height[y * S + x] = h;
    }
  }
  totalBytes += writePngRGB(path.join(TEX_DIR, `road_${id}.png`), S, S, rgb);

  // Tangent-space normal map (256x256 RGB) derived from heightfield
  const N = 256;
  const nRgb = Buffer.alloc(N * N * 3);
  const step = S / N;
  for (let y = 0; y < N; y++) {
    const sy = y * step;
    const sym = (sy - step + S) % S;
    const syp = (sy + step) % S;
    for (let x = 0; x < N; x++) {
      const sx = x * step;
      const sxm = (sx - step + S) % S;
      const sxp = (sx + step) % S;
      const gx = (height[sy * S + sxp] - height[sy * S + sxm]) * 4.8;
      const gy = (height[syp * S + sx] - height[sym * S + sx]) * 4.8;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const idx = (y * N + x) * 3;
      nRgb[idx] = clampB((-gx * inv * 0.5 + 0.5) * 255);
      nRgb[idx + 1] = clampB((-gy * inv * 0.5 + 0.5) * 255);
      nRgb[idx + 2] = clampB((inv * 0.5 + 0.5) * 255);
    }
  }
  totalBytes += writePngRGB(path.join(TEX_DIR, `road_${id}_normal.png`), N, N, nRgb);
}

// --- 2. Generate 384x384 Vibrant Stylized Biome Terrain Textures (paired with elevation vertex colors) ---
const terrainDefs = {
  alpine: { c1: [164, 224, 186], c2: [212, 246, 218], accent: [198, 228, 214], seed: 61 },
  coastal: { c1: [186, 232, 206], c2: [228, 248, 226], accent: [244, 232, 198], seed: 72 },
  canyon: { c1: [218, 178, 148], c2: [246, 214, 172], accent: [188, 132, 118], seed: 83 },
  midnight: { c1: [120, 134, 176], c2: [164, 178, 218], accent: [122, 202, 236], seed: 94 },
};
for (const [id, td] of Object.entries(terrainDefs)) {
  const S = 384;
  const rgb = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = (y * S + x) * 3;
      const f = fbm(u, v, 4, 4, 4, td.seed);
      const blade = Math.sin(u * 120 + f * 6) * Math.cos(v * 110 + f * 5) * 6;
      const micro = (hashP(x, y, S, S, td.seed + 99) - 0.5) * 10;
      let r = lerp(td.c1[0], td.c2[0], f) + micro + blade * 0.7;
      let g = lerp(td.c1[1], td.c2[1], f) + micro + blade * 1.1;
      let b = lerp(td.c1[2], td.c2[2], f) + micro + blade * 0.8;

      if (id === 'midnight') {
        const seam = ((u * 8) % 1 < 0.025) || ((v * 8) % 1 < 0.025);
        if (seam) { r = lerp(r, td.accent[0], 0.45); g = lerp(g, td.accent[1], 0.45); b = lerp(b, td.accent[2], 0.45); }
      } else if (id === 'alpine') {
        const rockPatch = smoothstep(0.68, 0.85, fbm(u, v, 6, 6, 3, 405));
        const chisel = Math.sin(v * Math.PI * 24 + f * 5) * 8;
        r = lerp(r, td.accent[0] + chisel, rockPatch * 0.45);
        g = lerp(g, td.accent[1] + chisel, rockPatch * 0.45);
        b = lerp(b, td.accent[2] + chisel, rockPatch * 0.45);
      } else if (id === 'canyon') {
        const band = Math.sin(v * Math.PI * 22 + f * 5) * 0.5 + 0.5;
        r = lerp(r, td.accent[0], band * 0.34);
        g = lerp(g, td.accent[1], band * 0.30);
        b = lerp(b, td.accent[2], band * 0.28);
      }
      rgb[idx] = clampB(r); rgb[idx + 1] = clampB(g); rgb[idx + 2] = clampB(b);
    }
  }
  totalBytes += writePngRGB(path.join(TEX_DIR, `terrain_${id}.png`), S, S, rgb);
}

// --- 3. Generate 4 Rich Painted Stylized Track Banner Artwork Cards (800x450) ---
const banners = {
  alpine: { skyTop: [2, 128, 212], skyHor: [186, 236, 255], sun: [255, 246, 196], sunX: 0.72, sunY: 0.28, mtnFar: [64, 128, 224], mtnNear: [38, 92, 188], snow: true, ground: [34, 196, 104], road: [58, 82, 134], curb: [255, 46, 99], glow: [56, 200, 255], water: false, city: false, castle: true },
  coastal: { skyTop: [0, 148, 228], skyHor: [254, 244, 152], sun: [255, 250, 206], sunX: 0.28, sunY: 0.26, mtnFar: [58, 178, 242], mtnNear: [22, 156, 204], snow: false, ground: [252, 216, 118], road: [44, 102, 134], curb: [0, 214, 143], glow: [0, 248, 212], water: true, city: false, castle: false },
  canyon: { skyTop: [108, 40, 216], skyHor: [255, 178, 112], sun: [255, 232, 128], sunX: 0.50, sunY: 0.34, mtnFar: [198, 56, 132], mtnNear: [244, 118, 44], snow: false, ground: [248, 142, 68], road: [108, 72, 108], curb: [255, 122, 0], glow: [255, 212, 0], water: false, city: false, castle: false },
  midnight: { skyTop: [24, 18, 78], skyHor: [174, 34, 188], sun: [244, 176, 255], sunX: 0.52, sunY: 0.26, mtnFar: [56, 24, 122], mtnNear: [38, 18, 92], snow: false, ground: [34, 22, 92], road: [42, 34, 98], curb: [255, 54, 196], glow: [0, 229, 255], water: false, city: true, castle: false },
};
for (const [id, b] of Object.entries(banners)) {
  const W = 800, H = 450;
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    const ny = y / H;
    for (let x = 0; x < W; x++) {
      const nx = x / W;
      const idx = (y * W + x) * 3;
      // Sky gradient + sun glow
      const tSky = Math.pow(Math.min(1, ny / 0.62), 0.85);
      let r = lerp(b.skyTop[0], b.skyHor[0], tSky);
      let g = lerp(b.skyTop[1], b.skyHor[1], tSky);
      let bl = lerp(b.skyTop[2], b.skyHor[2], tSky);
      const sd = Math.hypot((nx - b.sunX) * 1.77, ny - b.sunY);
      const halo = Math.exp(-sd * 4.5) * 0.72 + Math.exp(-sd * 22.0) * 1.1;
      r += b.sun[0] * halo * 0.65; g += b.sun[1] * halo * 0.65; bl += b.sun[2] * halo * 0.65;

      // Fluffy bright clouds (daytime)
      if (!b.city && ny < 0.48) {
        const cn = fbm(nx, ny * 2.2, 4, 2, 3, id.charCodeAt(0));
        if (cn > 0.60) {
          const cm = smoothstep(0.60, 0.74, cn) * (1 - ny / 0.48);
          r = lerp(r, 255, cm * 0.85); g = lerp(g, 252, cm * 0.85); bl = lerp(bl, 255, cm * 0.85);
        }
      }

      // Far stylized mountain ridge / skyline
      const ridge1 = 0.44 - Math.abs(Math.sin(nx * 7.2 + 0.6)) * 0.14 - Math.sin(nx * 19.0) * 0.03;
      if (ny > ridge1 && ny < 0.62) {
        r = b.mtnFar[0]; g = b.mtnFar[1]; bl = b.mtnFar[2];
        if (b.snow && ny < ridge1 + 0.065) { r = 250; g = 252; bl = 255; }
      }

      // Near sculpted mountains / neon city towers
      if (b.city) {
        const col = Math.floor(nx * 24);
        const hTower = 0.20 + hashP(col, 1, 24, 2, 55) * 0.28;
        if (ny > 0.58 - hTower && ny < 0.60) {
          const wx = (nx * 24) % 1;
          const wy = (ny * 42) % 1;
          const lit = wx > 0.18 && wx < 0.82 && wy > 0.22 && wy < 0.72 && hashP(col, Math.floor(ny * 42), 24, 42, 71) > 0.35;
          if (lit) {
            const winC = col % 2 === 0 ? [0, 229, 255] : [255, 77, 210];
            r = winC[0]; g = winC[1]; bl = winC[2];
          } else {
            r = b.mtnNear[0]; g = b.mtnNear[1]; bl = b.mtnNear[2];
          }
        }
      } else {
        const ridge2 = 0.50 - Math.abs(Math.sin(nx * 5.2 + 2.1)) * 0.11 - Math.cos(nx * 13.0) * 0.025;
        if (ny > ridge2 && ny < 0.63) {
          r = b.mtnNear[0]; g = b.mtnNear[1]; bl = b.mtnNear[2];
          if (b.snow && ny < ridge2 + 0.05) { r = 255; g = 255; bl = 255; }
        }
      }

      // Storybook castle silhouette on Alpine
      if (b.castle && ny > 0.24 && ny < 0.52) {
        const dx = Math.abs(nx - 0.32);
        if (dx < 0.055) {
          const spireH = 0.50 - (0.055 - dx) * 3.8;
          if (ny > spireH) {
            r = ny < spireH + 0.08 ? 2 : 242;
            g = ny < spireH + 0.08 ? 132 : 247;
            bl = ny < spireH + 0.08 ? 199 : 255;
          }
        }
      }

      // Foreground ground or sparkling turquoise ocean
      if (ny >= 0.57) {
        const gn = (ny - 0.57) / 0.43;
        if (b.water && nx > 0.58) {
          const wave = Math.sin(ny * 120 + nx * 18) * 14;
          r = 0 + wave * 0.4; g = 198 + wave; bl = 248 + wave * 0.2;
        } else {
          r = lerp(b.ground[0], b.ground[0] * 0.85, gn);
          g = lerp(b.ground[1], b.ground[1] * 0.88, gn);
          bl = lerp(b.ground[2], b.ground[2] * 0.9, gn);
        }

        // Sweeping Speedstorm perspective racetrack leading into horizon!
        const roadCenter = 0.5 + Math.sin(gn * 2.2) * 0.14;
        const halfRoad = 0.03 + gn * 0.34;
        const rd = Math.abs(nx - roadCenter);
        if (rd < halfRoad) {
          r = b.road[0]; g = b.road[1]; bl = b.road[2];
          // Glowing center dash
          if (rd < 0.008 + gn * 0.012 && ((gn * 10) % 1) < 0.55) {
            r = b.glow[0]; g = b.glow[1]; bl = b.glow[2];
          }
          // Candy curbs
          if (rd > halfRoad * 0.88) {
            const stripe = Math.floor(gn * 18) % 2 === 0;
            r = stripe ? b.curb[0] : 255;
            g = stripe ? b.curb[1] : 255;
            bl = stripe ? b.curb[2] : 255;
          }
        }
      }

      // Floating hot air balloons for Disney festival charm
      if (!b.city) {
        for (const [bx, by, br, bc] of [[0.18, 0.24, 0.022, [255, 64, 148]], [0.84, 0.20, 0.018, [255, 208, 0]]]) {
          const d = Math.hypot((nx - bx) * 1.77, ny - by);
          if (d < br) { r = bc[0]; g = bc[1]; bl = bc[2]; }
        }
      }

      rgb[idx] = clampB(r); rgb[idx + 1] = clampB(g); rgb[idx + 2] = clampB(bl);
    }
  }
  totalBytes += writePngRGB(path.join(TRACK_DIR, `${id}.png`), W, H, rgb);
}

// --- 4. Generate Real Stereo 16-bit WAV Audio Assets (Upbeat Arcade Music + Stadium Cheer + Turbo Whoosh) ---
function writeWavStereo(filePath, sampleRate, left, right) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // stereo
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
  return buf.length;
}

// Upbeat 128 BPM Disney-Arcade Synthwave Loop (~15 seconds stereo @ 22050 Hz ≈ 1.32 MB)
const SR = 22050;
const bpm = 128;
const beatSec = 60 / bpm;
const loopSec = beatSec * 32; // 8 bars = 15s seamless loop
const nMusic = Math.floor(SR * loopSec);
const mL = new Float32Array(nMusic);
const mR = new Float32Array(nMusic);
const bassNotes = [110, 110, 146.83, 130.81, 98, 98, 123.47, 130.81]; // A2 D3 C3 G2...
const arpNotes = [440, 523.25, 659.25, 880, 587.33, 698.46, 880, 1046.5];

for (let i = 0; i < nMusic; i++) {
  const t = i / SR;
  const beat = t / beatSec;
  const beatFrac = beat % 1;
  const bar = Math.floor(beat / 4) % 8;
  const step = Math.floor(beat * 4) % 8;
  const stepFrac = (beat * 4) % 1;

  // Punchy kick drum
  const kickEnv = Math.exp(-beatFrac * 18);
  const kickFreq = 52 + 120 * Math.exp(-beatFrac * 30);
  const kick = Math.sin(2 * Math.PI * kickFreq * beatFrac * beatSec) * kickEnv * 0.42;

  // Snare on 2 & 4
  const snareBeat = (Math.floor(beat) % 2 === 1);
  const snareNoise = ((hashP(i, 1, 99991, 1, 7) - 0.5) * 2) * Math.exp(-beatFrac * 14) * (snareBeat ? 0.16 : 0);

  // Bright hi-hat on 8ths
  const hatFrac = (beat * 2) % 1;
  const hat = ((hashP(i, 2, 99991, 2, 13) - 0.5) * 2) * Math.exp(-hatFrac * 28) * 0.06;

  // Driving saw bassline
  const bf = bassNotes[bar];
  const bassWave = (((t * bf) % 1) * 2 - 1) * Math.exp(-((beat * 2) % 1) * 4.5) * 0.16;

  // Sparkling stereo arpeggiator melody
  const af = arpNotes[step] * (bar % 2 === 0 ? 1 : 0.8909);
  const arpEnv = Math.exp(-stepFrac * 5.2);
  const arpL = Math.sin(2 * Math.PI * af * t) * arpEnv * 0.11;
  const arpR = Math.sin(2 * Math.PI * af * 1.004 * t + 0.5) * arpEnv * 0.11;

  // Warm euphoric pad chord
  const pad = (Math.sin(2 * Math.PI * bf * 2 * t) + Math.sin(2 * Math.PI * bf * 3 * t) * 0.6) * 0.05;

  mL[i] = Math.tanh(kick + snareNoise + hat + bassWave + arpL + pad);
  mR[i] = Math.tanh(kick + snareNoise + hat + bassWave + arpR + pad);
}
totalBytes += writeWavStereo(path.join(AUDIO_DIR, 'race_theme.wav'), SR, mL, mR);

// Stadium Crowd Cheer & Victory Brass Fanfare (3.6s stereo ≈ 317 KB)
const nCheer = Math.floor(SR * 3.6);
const cL = new Float32Array(nCheer);
const cR = new Float32Array(nCheer);
for (let i = 0; i < nCheer; i++) {
  const t = i / SR;
  const env = Math.min(1, t * 4) * Math.exp(-Math.max(0, t - 0.6) * 0.85);
  const fanfare = (
    Math.sin(2 * Math.PI * 523.25 * t) * 0.35 +
    Math.sin(2 * Math.PI * 659.25 * t) * 0.30 +
    Math.sin(2 * Math.PI * 783.99 * t) * 0.25
  ) * Math.exp(-Math.max(0, t - 0.2) * 1.15);
  const roarL = ((hashP(i, 3, 99991, 3, 21) - 0.5) * 2) * env * 0.26;
  const roarR = ((hashP(i, 4, 99991, 4, 29) - 0.5) * 2) * env * 0.26;
  cL[i] = Math.tanh(roarL + fanfare * 0.42);
  cR[i] = Math.tanh(roarR + fanfare * 0.42);
}
totalBytes += writeWavStereo(path.join(AUDIO_DIR, 'crowd_cheer.wav'), SR, cL, cR);

console.log(`Generated high-res assets total: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB`);
