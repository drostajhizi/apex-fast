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
  /** Enable fast tar-snakes, thermodynamic wetness & wind ripples */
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
 * Lightweight world-space triplanar breakup, rock strata, road tar-snakes,
 * wet puddle roughness modulation, water ripples, and roughness-convolved
 * planar reflections engineered for zero GPU stalls on desktop, mobile & web.
 */
export function applyWorldNoiseBreakup(
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  _cacheKey: string,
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
    `wnb3_fast_${strataStrength > 0 ? 's' : 'p'}_${isRoadMode ? 'rd' : 'nr'}_${planarReflection ? 'r' : 'n'}`;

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
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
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

// Fast 2-octave rotated FBM (~6x cheaper than Simplex + Worley stacks)
float wnbFbm2(vec2 p) {
  float a = wnbValueNoise(p);
  float b = wnbValueNoise(mat2(0.80, -0.60, 0.60, 0.80) * p * 2.11 + vec2(17.1, 31.7));
  return a * 0.65 + b * 0.35;
}

// Single-pass dominant-axis triplanar blend (zero stretching on steep cliffs)
float wnbTriplanarFast(vec3 wp, vec3 wn, float scale) {
  vec3 aw = abs(wn);
  vec2 uv = (aw.y >= aw.x && aw.y >= aw.z) ? wp.xz : (aw.x >= aw.z ? wp.zy : wp.xy);
  return wnbFbm2(uv * scale);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec3 wnbN = normalize(vWnbWorldNormal);
float wnbMacro = wnbTriplanarFast(vWnbWorldPos, wnbN, uWnbMacroScale) - 0.5;
float wnbMid   = wnbValueNoise(vWnbWorldPos.xz * uWnbMidScale + vWnbWorldPos.y * 0.07) - 0.5;
float wnbGrain = wnbValueNoise(vWnbWorldPos.xz * uWnbGrainScale) - 0.5;

float wnbCombined = wnbMacro * 0.58 + wnbMid * 0.28 + wnbGrain * 0.18;
float wnbTarSnake = 0.0;
float wnbDrainPuddle = 0.0;

if (uWnbIsRoad > 0.5) {
  // Analytical winding asphalt tar-snakes (zero expensive 3x3 Worley loops)
  float tx = vWnbWorldPos.x * 0.28 + sin(vWnbWorldPos.z * 0.19) * 0.85 + wnbMid * 1.4;
  float tz = vWnbWorldPos.z * 0.24 + cos(vWnbWorldPos.x * 0.17) * 0.85 - wnbMacro * 1.2;
  float seam = min(abs(fract(tx) - 0.5), abs(fract(tz) - 0.5));
  float tarBand = 1.0 - smoothstep(0.008, 0.028, seam);
  float tarPresence = smoothstep(0.08, 0.34, wnbMacro + 0.16);
  wnbTarSnake = tarBand * tarPresence;

  // Height-map drainage mask pooling water in low-lying asphalt depressions
  float drainHeight = wnbFbm2(vWnbWorldPos.xz * 0.055 + vec2(3.7, -9.2));
  wnbDrainPuddle = smoothstep(0.56, 0.34, drainHeight) * clamp(uWnbWetness, 0.0, 1.0);

  // Darken porous asphalt when wet + deepen glossy tar-snake seals
  diffuseColor.rgb *= mix(1.0, 0.56, clamp(uWnbWetness * 0.70 + wnbDrainPuddle * 0.45, 0.0, 0.85));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.38, wnbTarSnake * 0.72);
} else if (uWnbStrata > 0.001) {
  // Crisp horizontal sedimentary strata bands with natural fracture darkening
  float warpedY = vWnbWorldPos.y * uWnbStrataFreq + wnbMacro * 2.6 + wnbMid * 0.8;
  float band = sin(warpedY * 6.28318) * 0.55 + sin(warpedY * 14.3 + 1.7) * 0.28;
  float joint = smoothstep(0.42, 0.49, abs(fract(warpedY * 1.9 + wnbGrain * 0.18) - 0.5));
  wnbCombined += band * uWnbStrata * 0.56 - joint * 0.26;
}

diffuseColor.rgb *= clamp(1.0 + wnbCombined * uWnbStrength * 1.85, 0.44, 1.52);

vec3 wnbTintShift = mix(vec3(-0.55, -0.1, 0.75), vec3(0.85, 0.34, -0.48), wnbMacro + 0.5);
diffuseColor.rgb += diffuseColor.rgb * wnbTintShift * uWnbTint * (0.65 + abs(wnbMid));`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
float wnbRMod = wnbMacro * 0.65 + wnbGrain * 0.22;
float wnbPuddleProtect = smoothstep(0.06, 0.28, roughnessFactor);
roughnessFactor = clamp(roughnessFactor + wnbRMod * uWnbRough * 1.9 * wnbPuddleProtect, 0.02, 0.99);
if (uWnbIsRoad > 0.5) {
  roughnessFactor = mix(roughnessFactor, 0.18, wnbTarSnake * 0.80);
  float wetFilm = clamp(uWnbWetness * 0.55, 0.0, 0.85);
  roughnessFactor = mix(roughnessFactor, 0.20, wetFilm * smoothstep(0.18, 0.85, roughnessFactor));
  roughnessFactor = mix(roughnessFactor, 0.02, wnbDrainPuddle);
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
if (uWnbIsRoad > 0.5 && uWnbWetness > 0.05) {
  float rpMask = smoothstep(0.16, 0.02, roughnessFactor) * clamp(uWnbWetness * 1.2, 0.0, 1.0);
  if (rpMask > 0.02) {
    vec2 rpUv = vWnbWorldPos.xz;
    float rWind = sin(rpUv.x * 7.5 + rpUv.y * 4.2 + uWnbTime * 3.8) * 0.5
                + sin(rpUv.x * 13.0 - rpUv.y * 9.5 + uWnbTime * 5.6) * 0.35;
    normal = normalize(normal + vec3(rWind * 0.022, rWind * 0.018, 0.0) * rpMask);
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
    float rDistortAmt = 0.012 * smoothstep(0.02, 0.24, roughnessFactor) + 0.0025 * clamp(uWnbWetness, 0.0, 1.0);
    rUv += vec2(normal.x, normal.y - 0.35) * rDistortAmt;
    float rEdge = smoothstep(0.0, 0.05, rUv.x) * smoothstep(1.0, 0.95, rUv.x)
                * smoothstep(0.0, 0.05, rUv.y) * smoothstep(1.0, 0.95, rUv.y);
    rUv = clamp(rUv, vec2(0.002), vec2(0.998));

    vec3 rSharp = texture2D(tReflSharp, rUv).rgb;
    vec3 rBlur = texture2D(tReflBlur, rUv).rgb;
    vec3 rCol = mix(rSharp, rBlur, smoothstep(0.025, 0.24, roughnessFactor));

    float rNoV = clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);
    float rFresnelWater = 0.02 + 0.98 * pow(1.0 - rNoV, 5.0);
    float rFresnel = mix(0.04 + 0.96 * pow(1.0 - rNoV, 4.0), rFresnelWater, smoothstep(0.08, 0.015, roughnessFactor));
    float rPuddle = 1.0 - smoothstep(0.02, 0.10, roughnessFactor);
    float rWet = 1.0 - smoothstep(0.10, 0.45, roughnessFactor);
    float rGloss = mix(0.05, 0.92, pow(1.0 - clamp(roughnessFactor, 0.0, 1.0), 1.65));
    float rWeight = clamp((mix(rGloss * rFresnel, max(rGloss * rFresnel, 0.56 + 0.34 * rFresnel), rPuddle) + rWet * 0.14) * uReflStrength * rEdge, 0.0, 0.90);
    outgoingLight = mix(outgoingLight, rCol, rWeight);
  }
}
#include <opaque_fragment>`
        );
    }
  };

  material.needsUpdate = true;
}
