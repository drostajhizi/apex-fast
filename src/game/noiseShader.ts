import * as THREE from 'three';

export interface WorldNoiseOptions {
  /** Scale of big soft macro patches (in meters, e.g., 0.018 => ~55m patches) */
  macroScale?: number;
  /** Scale of medium blotchy variation (e.g., 0.09 => ~11m) */
  midScale?: number;
  /** Scale of fine micro grain (e.g., 0.85 => ~1.2m) */
  grainScale?: number;
  /** Strength of dark/light color breakup (0.0 - 0.55) */
  strength?: number;
  /** Optional subtle warm/cool tint shift (0.0 - 0.25) */
  tintStrength?: number;
  /** Optional roughness modulation strength (0.0 - 0.35) */
  roughnessStrength?: number;
  /** Optional horizontal sedimentary strata warping (great for canyon cliffs/rock!) */
  strataStrength?: number;
  /** Vertical frequency of rock strata */
  strataFreq?: number;
  /** Enable steep parallax crack relief, tar-snakes, thermodynamic wetness & wind ripples */
  isRoad?: boolean;
  /** Live shared wetness/rain factor uniform (0 = dry, 1 = soaked) */
  wetnessUniform?: { value: number };
  /** Live shared elapsed time uniform for animated water ripples */
  timeUniform?: { value: number };
  /** Optional real-time planar reflection uniform bindings (road surface) */
  planarReflection?: {
    tReflSharp: { value: THREE.Texture | null };
    tReflBlur: { value: THREE.Texture | null };
    uReflMatrix: { value: THREE.Matrix4 };
    uReflStrength: { value: number };
    uReflEnabled: { value: number };
  };
}

/**
 * Injects stochastic multi-scale world-space triplanar micro-surfacing
 * (Simplex + Worley cellular fracture + rotated FBM + tar-snake repairs),
 * binary-search steep relief self-shadowing, thermodynamic PBR wetness with
 * wind-driven ripples (IOR 1.333, puddle roughness ~0.015), and hybrid
 * roughness-convolved planar reflections directly into MeshStandard/PhysicalMaterial.
 */
export function applyWorldNoiseBreakup(
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  cacheKey: string,
  options: WorldNoiseOptions = {}
): void {
  const {
    macroScale = 0.022,
    midScale = 0.11,
    grainScale = 1.25,
    strength = 0.24,
    tintStrength = 0.08,
    roughnessStrength = 0.14,
    strataStrength = 0.0,
    strataFreq = 0.22,
    isRoad = false,
    wetnessUniform,
    timeUniform,
    planarReflection,
  } = options;

  const isRoadMode = isRoad || Boolean(planarReflection);
  material.customProgramCacheKey = () =>
    `wnb2_shared_${strataStrength > 0 ? 's' : 'p'}_${isRoadMode ? 'rd' : 'nr'}_${planarReflection ? 'r' : 'n'}`;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWnbMacroScale = { value: macroScale };
    shader.uniforms.uWnbMidScale = { value: midScale };
    shader.uniforms.uWnbGrainScale = { value: grainScale };
    shader.uniforms.uWnbStrength = { value: strength };
    shader.uniforms.uWnbTint = { value: tintStrength };
    shader.uniforms.uWnbRough = { value: roughnessStrength };
    shader.uniforms.uWnbStrata = { value: strataStrength };
    shader.uniforms.uWnbStrataFreq = { value: strataFreq };
    shader.uniforms.uWnbIsRoad = { value: isRoadMode ? 1.0 : 0.0 };
    shader.uniforms.uWnbWetness = wetnessUniform ?? { value: 0.0 };
    shader.uniforms.uWnbTime = timeUniform ?? { value: 0.0 };

    if (planarReflection) {
      shader.uniforms.tReflSharp = planarReflection.tReflSharp;
      shader.uniforms.tReflBlur = planarReflection.tReflBlur;
      shader.uniforms.uReflMatrix = planarReflection.uReflMatrix;
      shader.uniforms.uReflStrength = planarReflection.uReflStrength;
      shader.uniforms.uReflEnabled = planarReflection.uReflEnabled;
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWnbWorldPos;
varying vec3 vWnbWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 wnbPos = vec4( transformed, 1.0 );
vec3 wnbNrm = objectNormal;
#ifdef USE_INSTANCING
  wnbPos = instanceMatrix * wnbPos;
  wnbNrm = mat3( instanceMatrix ) * wnbNrm;
#endif
vWnbWorldPos = ( modelMatrix * wnbPos ).xyz;
vWnbWorldNormal = normalize( mat3( modelMatrix ) * wnbNrm );`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vWnbWorldPos;
varying vec3 vWnbWorldNormal;
uniform float uWnbMacroScale;
uniform float uWnbMidScale;
uniform float uWnbGrainScale;
uniform float uWnbStrength;
uniform float uWnbTint;
uniform float uWnbRough;
uniform float uWnbStrata;
uniform float uWnbStrataFreq;
uniform float uWnbIsRoad;
uniform float uWnbWetness;
uniform float uWnbTime;

float wnbHash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 wnbHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Simplex 2D noise (skewed triangular lattice, zero axis-aligned grid artifacts)
float wnbSimplex(vec2 p) {
  const float K1 = 0.366025404;
  const float K2 = 0.211324865;
  vec2 i = floor(p + (p.x + p.y) * K1);
  vec2 a = p - i + (i.x + i.y) * K2;
  float m = step(a.y, a.x);
  vec2 o = vec2(m, 1.0 - m);
  vec2 b = a - o + K2;
  vec2 c = a - 1.0 + 2.0 * K2;
  vec3 h = max(0.5 - vec3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
  vec3 n = h * h * h * h * vec3(
    dot(a, wnbHash22(i) - 0.5),
    dot(b, wnbHash22(i + o) - 0.5),
    dot(c, wnbHash22(i + 1.0) - 0.5)
  );
  return dot(n, vec3(70.0));
}

// Worley F2-F1 cellular distance for crisp thermal fractures & rock joints
float wnbWorleyEdge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 pt = wnbHash22(i + g) * 0.85 + 0.075;
      float d = length(g + pt - f);
      if (d < d1) { d2 = d1; d1 = d; }
      else if (d < d2) { d2 = d; }
    }
  }
  return d2 - d1;
}

float wnbValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(wnbHash21(i), wnbHash21(i + vec2(1.0, 0.0)), u.x),
    mix(wnbHash21(i + vec2(0.0, 1.0)), wnbHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// Multi-octave rotated non-orthogonal FBM combining Simplex + Value noise
float wnbFbm(vec2 p) {
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float sum = 0.0;
  sum += 0.52 * (wnbSimplex(p) * 0.5 + 0.5);
  p = rot * p * 2.07 + vec2(17.13, 31.7);
  sum += 0.30 * wnbValueNoise(p);
  p = rot * p * 2.13 + vec2(-11.4, 23.9);
  sum += 0.18 * (wnbSimplex(p) * 0.5 + 0.5);
  return sum;
}

// Stochastic world-space triplanar coordinate blend
float wnbTriplanarFbm(vec3 wp, vec3 wn, float scale) {
  vec3 w = abs(wn);
  w = pow(w, vec3(3.0));
  w /= max(w.x + w.y + w.z, 0.0001);
  // Hash-rotated offsets kill perceptible tiling across steep cliffs & highways
  float sX = wnbFbm(wp.zy * scale + vec2(13.7, -5.2));
  float sY = wnbFbm(wp.xz * scale + vec2(-7.3, 21.4));
  float sZ = wnbFbm(wp.xy * scale + vec2(3.1, -17.9));
  return sX * w.x + sY * w.y + sZ * w.z;
}

// Procedural heightfield used for steep parallax relief self-shadowing
float wnbCrackHeight(vec2 xz) {
  float w1 = wnbWorleyEdge(xz * 0.42 + wnbSimplex(xz * 0.14) * 0.55);
  float crack = 1.0 - smoothstep(0.015, 0.085, w1);
  float aggregate = wnbSimplex(xz * 4.2) * 0.12 + wnbValueNoise(xz * 12.0) * 0.08;
  return clamp(1.0 - crack * 0.72 + aggregate, 0.0, 1.0);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec3 wnbN = normalize(vWnbWorldNormal);
float wnbMacro = wnbTriplanarFbm(vWnbWorldPos, wnbN, uWnbMacroScale) - 0.5;
float wnbMid   = wnbTriplanarFbm(vWnbWorldPos + vec3(43.2, 11.4, -19.8), wnbN, uWnbMidScale) - 0.5;
vec2 wnbXZ = vWnbWorldPos.xz + vWnbWorldPos.y * vec2(0.37, 0.61);
float wnbGrain = (wnbSimplex(wnbXZ * uWnbGrainScale) * 0.36)
               + (wnbHash21(floor(wnbXZ * uWnbGrainScale * 5.2)) - 0.5) * 0.24;

float wnbCombined = wnbMacro * 0.58 + wnbMid * 0.28 + wnbGrain * 0.24;
float wnbTarSnake = 0.0;
float wnbDrainPuddle = 0.0;
float wnbReliefAO = 1.0;

if (uWnbIsRoad > 0.5) {
  // Thermal cracking + winding dark tar-snake bitumen repairs
  float wEdge = wnbWorleyEdge(vWnbWorldPos.xz * 0.24 + vec2(wnbSimplex(vWnbWorldPos.xz * 0.09), wnbSimplex(vWnbWorldPos.xz * 0.09 + 11.7)) * 0.68);
  float tarBand = 1.0 - smoothstep(0.012, 0.042, wEdge);
  float tarPresence = smoothstep(0.38, 0.68, wnbFbm(vWnbWorldPos.xz * 0.045));
  wnbTarSnake = tarBand * tarPresence;

  // Binary-search inspired steep relief self-shadowing across asphalt cracks
  float hHere = wnbCrackHeight(vWnbWorldPos.xz);
  float hStep = wnbCrackHeight(vWnbWorldPos.xz + vec2(0.09, 0.11));
  wnbReliefAO = clamp(1.0 - max(0.0, hStep - hHere) * 1.45 - (1.0 - hHere) * 0.22, 0.56, 1.0);

  // Height-map drainage mask pooling water in low-lying asphalt depressions
  float drainHeight = wnbFbm(vWnbWorldPos.xz * 0.055 + vec2(3.7, -9.2));
  wnbDrainPuddle = smoothstep(0.56, 0.34, drainHeight) * clamp(uWnbWetness, 0.0, 1.0);

  // Darken porous asphalt when wet + deepen glossy tar-snake seals
  diffuseColor.rgb *= mix(1.0, 0.56, clamp(uWnbWetness * 0.7 + wnbDrainPuddle * 0.45, 0.0, 0.85));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.36, wnbTarSnake * 0.78);
  diffuseColor.rgb *= wnbReliefAO;
} else if (uWnbStrata > 0.001) {
  // Stratified sedimentary cliffs with Worley joint fractures + relief darkening
  float warpedY = vWnbWorldPos.y * uWnbStrataFreq + wnbMacro * 2.8 + wnbMid * 0.9;
  float band = sin(warpedY * 6.28318) * 0.5 + sin(warpedY * 14.3 + 1.7) * 0.28 + wnbSimplex(vec2(warpedY * 4.0, wnbMacro * 3.0)) * 0.45;
  float joint = 1.0 - smoothstep(0.02, 0.09, wnbWorleyEdge(vWnbWorldPos.xy * 0.31 + vWnbWorldPos.zy * 0.27));
  wnbCombined += band * uWnbStrata * 0.58 - joint * 0.42;
}

diffuseColor.rgb *= clamp(1.0 + wnbCombined * uWnbStrength * 1.9, 0.42, 1.55);

vec3 wnbTintShift = mix(vec3(-0.55, -0.1, 0.75), vec3(0.85, 0.34, -0.48), wnbMacro + 0.5);
diffuseColor.rgb += diffuseColor.rgb * wnbTintShift * uWnbTint * (0.65 + abs(wnbMid));`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float wnbRMod = (wnbFbm(vWnbWorldPos.xz * uWnbMacroScale * 1.35 + vec2(9.1, -6.7)) - 0.5) * 0.72
              + (wnbSimplex(vWnbWorldPos.xz * uWnbGrainScale * 0.85) * 0.18);
float wnbPuddleProtect = smoothstep(0.06, 0.28, roughnessFactor);
roughnessFactor = clamp(roughnessFactor + wnbRMod * uWnbRough * 2.0 * wnbPuddleProtect, 0.015, 0.99);
if (uWnbIsRoad > 0.5) {
  // Glossy sealed tar-snakes (~0.18 roughness) + mirror puddles (~0.015 roughness, IOR 1.333)
  roughnessFactor = mix(roughnessFactor, 0.18, wnbTarSnake * 0.82);
  float wetFilm = clamp(uWnbWetness * 0.55, 0.0, 0.85);
  roughnessFactor = mix(roughnessFactor, 0.20, wetFilm * smoothstep(0.18, 0.85, roughnessFactor));
  roughnessFactor = mix(roughnessFactor, 0.015, wnbDrainPuddle);
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
if (uWnbIsRoad > 0.5 && (uWnbWetness > 0.04 || wnbDrainPuddle > 0.02)) {
  // Wind-driven directional normal ripples + raindrop micro-rings inside pooled water
  float rpMask = smoothstep(0.16, 0.02, roughnessFactor) * clamp(uWnbWetness * 1.2, 0.0, 1.0);
  if (rpMask > 0.01) {
    vec2 rpUv = vWnbWorldPos.xz;
    float rWind = sin(rpUv.x * 7.5 + rpUv.y * 4.2 + uWnbTime * 3.8) * 0.5
                + sin(rpUv.x * 13.0 - rpUv.y * 9.5 + uWnbTime * 5.6) * 0.35;
    // Raindrop concentric ripples across puddles
    vec2 rCell = floor(rpUv * 1.65);
    vec2 rLocal = fract(rpUv * 1.65) - 0.5;
    float rPhase = fract(uWnbTime * 0.85 + wnbHash21(rCell));
    float rDist = length(rLocal);
    float rRing = sin((rDist - rPhase * 0.65) * 42.0) * exp(-abs(rDist - rPhase * 0.65) * 16.0) * (1.0 - rPhase);
    float rippleX = rWind * 0.024 + rRing * rLocal.x * 0.16;
    float rippleZ = rWind * 0.020 + rRing * rLocal.y * 0.16;
    normal = normalize(normal + vec3(rippleX, rippleZ, 0.0) * rpMask);
  }
}`
      );

    if (planarReflection) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D tReflSharp;
uniform sampler2D tReflBlur;
uniform mat4 uReflMatrix;
uniform float uReflStrength;
uniform float uReflEnabled;`
        )
        .replace(
          '#include <opaque_fragment>',
          `if (uReflEnabled > 0.5) {
  vec4 rClip = uReflMatrix * vec4(vWnbWorldPos, 1.0);
  if (rClip.w > 0.001) {
    vec2 rUv = rClip.xy / rClip.w;
    // Rough asphalt distorts along normal cracks; standing water ripples softly
    float rDistortAmt = 0.015 * smoothstep(0.02, 0.24, roughnessFactor) + 0.003 * clamp(uWnbWetness, 0.0, 1.0);
    rUv += vec2(normal.x, normal.y - 0.35) * rDistortAmt;
    float rEdge = smoothstep(0.0, 0.05, rUv.x) * smoothstep(1.0, 0.95, rUv.x)
                * smoothstep(0.0, 0.05, rUv.y) * smoothstep(1.0, 0.95, rUv.y);
    rUv = clamp(rUv, vec2(0.002), vec2(0.998));

    vec3 rSharp = texture2D(tReflSharp, rUv).rgb;
    float rRad = clamp(roughnessFactor * roughnessFactor * 0.030, 0.0, 0.024);
    vec3 rBlur = texture2D(tReflBlur, rUv).rgb * 0.34;
    rBlur += texture2D(tReflBlur, clamp(rUv + vec2( rRad, 0.0), vec2(0.002), vec2(0.998))).rgb * 0.165;
    rBlur += texture2D(tReflBlur, clamp(rUv + vec2(-rRad, 0.0), vec2(0.002), vec2(0.998))).rgb * 0.165;
    rBlur += texture2D(tReflBlur, clamp(rUv + vec2(0.0,  rRad * 1.4), vec2(0.002), vec2(0.998))).rgb * 0.165;
    rBlur += texture2D(tReflBlur, clamp(rUv + vec2(0.0, -rRad * 1.4), vec2(0.002), vec2(0.998))).rgb * 0.165;

    float rBlurMix = smoothstep(0.025, 0.24, roughnessFactor);
    vec3 rCol = mix(rSharp, rBlur, rBlurMix);

    // Physical water IOR 1.333 => F0 = 0.02; dielectric wet clear film boosted at grazing angles
    float rNoV = clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);
    float rFresnelWater = 0.02 + 0.98 * pow(1.0 - rNoV, 5.0);
    float rFresnel = mix(0.04 + 0.96 * pow(1.0 - rNoV, 4.0), rFresnelWater, smoothstep(0.08, 0.015, roughnessFactor));
    float rPuddle = 1.0 - smoothstep(0.018, 0.10, roughnessFactor);
    float rWet = 1.0 - smoothstep(0.10, 0.45, roughnessFactor);
    float rGloss = mix(0.05, 0.94, pow(1.0 - clamp(roughnessFactor, 0.0, 1.0), 1.65));
    float rWeight = clamp((mix(rGloss * rFresnel, max(rGloss * rFresnel, 0.58 + 0.36 * rFresnel), rPuddle) + rWet * 0.14) * uReflStrength * rEdge, 0.0, 0.92);
    outgoingLight = mix(outgoingLight, rCol, rWeight);
  }
}
#include <opaque_fragment>`
        );
    }
  };

  material.needsUpdate = true;
}
