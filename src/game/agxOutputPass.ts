import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Downsample HDR frame to compute smooth retinal auto-exposure adaptation luminance
const LUMA_FRAG = /* glsl */ `
uniform sampler2D tSource;
varying vec2 vUv;

void main() {
  float sum = 0.0;
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      vec2 uv = (vec2(float(x), float(y)) + 0.5) * 0.25;
      vec3 c = texture2D(tSource, uv).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      sum += log2(clamp(l, 0.04, 16.0));
    }
  }
  float avgLuma = exp2(sum / 16.0);
  gl_FragColor = vec4(clamp(avgLuma * 0.25, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;

// Final AgX Filmic Punchy tone-mapping + subtle edge chromatic aberration + retinal exposure + sRGB OETF
const AGX_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tHistory;
uniform float uHasHistory;
uniform float uExposure;
uniform float uAdaptedExposure;
uniform float uChromaticAmt;
uniform float uTaauBlend;
uniform float uSpeedNorm;
uniform float uBoost;
uniform float uSuperBoost;
uniform float uFreezeTint;
uniform float uGrainSeed;

varying vec2 vUv;

float agxFilmGrain(vec2 uv, float seed) {
  return fract(sin(dot(uv * 913.7 + seed, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
}

vec3 customAgxContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5     * x4 * x2
         - 40.14    * x4 * x
         + 31.96    * x4
         - 6.868    * x2 * x
         + 0.4298   * x2
         + 0.1191   * x
         - 0.00232;
}

// AgX inset/outset gamut matrices preserve saturated golden sun, cyan plasma & crimson paint without clipping
vec3 agxFilmicPunchy(vec3 color) {
  const mat3 agxMat = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 agxMatInv = mat3(
     1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );

  const float minEv = -12.47393;
  const float maxEv = 4.026069;

  color = max(color, vec3(0.0));
  color = agxMat * color;
  color = max(color, vec3(1e-10));
  color = log2(color);
  color = (color - minEv) / (maxEv - minEv);
  color = clamp(color, 0.0, 1.0);
  color = customAgxContrastApprox(color);

  // Crisp eye-comfortable motorsport grading (clear road/sky separation, bright midtones, zero haze)
  const vec3 lw = vec3(0.2126, 0.7152, 0.0722);
  color = pow(max(color, vec3(0.0)), vec3(0.98));
  float luma = dot(color, lw);
  color = mix(vec3(luma), color, 1.18);
  // Subtle natural warmth in sunlit peaks and grounded slate-blue shadows
  color += vec3(0.010, 0.008, -0.002) * smoothstep(0.45, 0.92, luma);
  color += vec3(-0.003, 0.003, 0.008) * (1.0 - smoothstep(0.04, 0.36, luma));

  color = agxMatInv * color;
  return clamp(color, 0.0, 1.0);
}

vec3 linearToSrgb(vec3 lin) {
  vec3 lo = lin * 12.92;
  vec3 hi = 1.055 * pow(max(lin, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), lin));
}

void main() {
  vec2 offset = vUv - 0.5;
  float dist = length(offset);
  float edge = clamp(dot(offset, offset) * 2.6, 0.0, 1.0);

  // Subtle chromatic aberration strictly around screen edges ONLY during Super-Boost / Ultimate
  vec2 caShift = offset * edge * uChromaticAmt * uSuperBoost;

  vec3 hdr;
  if (uSuperBoost > 0.01) {
    // Radial edge motion-blur vignette (zero at center so car & apex stay razor sharp)
    vec2 radialStep = offset * edge * (0.014 * uSuperBoost);
    vec3 acc = vec3(0.0);
    acc += texture2D(tDiffuse, clamp(vUv - radialStep * 0.5, 0.001, 0.999)).rgb * 0.25;
    acc += texture2D(tDiffuse, clamp(vUv - radialStep * 1.1, 0.001, 0.999)).rgb * 0.20;
    acc += texture2D(tDiffuse, clamp(vUv - radialStep * 1.8, 0.001, 0.999)).rgb * 0.15;
    vec3 caCol;
    caCol.r = texture2D(tDiffuse, clamp(vUv + caShift, 0.001, 0.999)).r;
    caCol.g = texture2D(tDiffuse, vUv).g;
    caCol.b = texture2D(tDiffuse, clamp(vUv - caShift, 0.001, 0.999)).b;
    hdr = mix(caCol, acc * 1.6667, clamp(edge * uSuperBoost * 0.72, 0.0, 0.65));
  } else {
    vec3 center = texture2D(tDiffuse, vUv).rgb;
    // Lightweight clarity sharpen so lane lines, cars, and curbs pop sharply
    vec2 px = vec2(0.00085, 0.00145);
    vec3 nbr = (
      texture2D(tDiffuse, clamp(vUv + vec2(px.x, 0.0), 0.001, 0.999)).rgb +
      texture2D(tDiffuse, clamp(vUv - vec2(px.x, 0.0), 0.001, 0.999)).rgb +
      texture2D(tDiffuse, clamp(vUv + vec2(0.0, px.y), 0.001, 0.999)).rgb +
      texture2D(tDiffuse, clamp(vUv - vec2(0.0, px.y), 0.001, 0.999)).rgb
    ) * 0.25;
    hdr = max(vec3(0.0), center + (center - nbr) * 0.28);
  }

  // Apply exposure strictly before AgX filmic curve
  float totalExposure = uExposure * uAdaptedExposure;
  vec3 mapped = agxFilmicPunchy(hdr * totalExposure);
  vec3 srgb = linearToSrgb(mapped);

  // Lightweight temporal smoothing without expensive multi-sample stall
  if (uHasHistory > 0.5 && uTaauBlend > 0.01) {
    vec3 hist = texture2D(tHistory, vUv).rgb;
    vec3 delta = clamp(hist - srgb, vec3(-0.08), vec3(0.08));
    srgb = clamp(srgb + delta * uTaauBlend, 0.0, 1.0);
  }

  // Ultra-clean minimal vignette so edges and side lanes stay completely clear
  float vigDist = length(offset * vec2(1.18, 1.0));
  float vigAmt = smoothstep(0.56, 1.02, vigDist);
  float vigStrength = 0.02 + uSpeedNorm * 0.05 + uBoost * 0.06 + uSuperBoost * 0.14;
  srgb *= 1.0 - vigAmt * vigStrength;
  // Vibrant electric-cyan/magenta edge warp shimmer during Super-Boost / Ultimate
  srgb += vec3(0.10, 0.28, 0.42) * vigAmt * uBoost * 0.16;
  srgb += vec3(0.32, 0.14, 0.44) * vigAmt * uSuperBoost * 0.28;
  // Crisp icy overlay when Freeze Time superpower is active
  if (uFreezeTint > 0.005) {
    vec3 ice = vec3(0.42, 0.80, 1.0);
    srgb = mix(srgb, srgb * vec3(0.76, 0.95, 1.18) + ice * 0.08, uFreezeTint * 0.55);
    srgb += ice * vigAmt * uFreezeTint * 0.24;
  }

  // Subtle cinematic micro film grain (breaks sky/gradient banding with zero extra GPU passes)
  srgb = clamp(srgb + agxFilmGrain(vUv, uGrainSeed) * 0.014, 0.0, 1.0);

  gl_FragColor = vec4(srgb, 1.0);
}
`;

const COPY_FRAG = /* glsl */ `
uniform sampler2D tSource;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(tSource, vUv);
}
`;

/**
 * Final AgX Filmic Punchy color pipeline with Temporal Anti-Aliasing (TAAU),
 * subtle optical edge chromatic aberration, retinal auto-exposure adaptation,
 * and linear-to-sRGB OETF conversion applied strictly LAST.
 */
export class AgXOutputPass extends Pass {
  private lumaRT: THREE.WebGLRenderTarget;
  private historyRT: THREE.WebGLRenderTarget;
  private lumaMat: THREE.ShaderMaterial;
  private agxMat: THREE.ShaderMaterial;
  private copyMat: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;
  private outRT: THREE.WebGLRenderTarget;
  private _width = 2;
  private _height = 2;
  private hasHistory = false;
  private adaptedExposure = 1.0;
  private targetAutoExposure = 1.0;
  private pixelBuf = new Uint8Array(4);
  private lumaFrameCounter = 0;

  constructor(width: number, height: number) {
    super();
    this.needsSwap = false;
    this.renderToScreen = true;

    const w = Math.max(4, Math.floor(width));
    const h = Math.max(4, Math.floor(height));
    this._width = w;
    this._height = h;

    this.lumaRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.historyRT = new THREE.WebGLRenderTarget(w, h, rtOpts);
    this.outRT = new THREE.WebGLRenderTarget(w, h, rtOpts);

    this.lumaMat = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: LUMA_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.agxMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tHistory: { value: this.historyRT.texture },
        uHasHistory: { value: 0.0 },
        uExposure: { value: 1.05 },
        uAdaptedExposure: { value: 1.0 },
        uChromaticAmt: { value: 0.0055 },
        uTaauBlend: { value: 0.0 },
        uSpeedNorm: { value: 0.0 },
        uBoost: { value: 0.0 },
        uSuperBoost: { value: 0.0 },
        uFreezeTint: { value: 0.0 },
        uGrainSeed: { value: 0.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: AGX_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COPY_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new FullScreenQuad(this.agxMat);
  }

  public setMotionState(speedNorm: number, boosting: boolean, dt: number, superBoost = false): void {
    const targetSuper = superBoost ? 1.0 : 0.0;
    const prevSuper = this.agxMat.uniforms.uSuperBoost.value as number;
    const superRate = 1 - Math.exp(-(superBoost ? 10.0 : 6.0) * Math.min(0.05, Math.max(0.004, dt)));
    const curSuper = prevSuper + (targetSuper - prevSuper) * superRate;
    this.agxMat.uniforms.uSuperBoost.value = curSuper;
    this.agxMat.uniforms.uChromaticAmt.value = 0.0062;
    this.agxMat.uniforms.uSpeedNorm.value = speedNorm;
    this.agxMat.uniforms.uBoost.value = boosting ? 1.0 : 0.0;
    // Zero temporal smear for razor-sharp road, lane markings, and approaching traffic
    this.agxMat.uniforms.uTaauBlend.value = 0.0;
    // Smooth exposure balance without stalling GPU via readRenderTargetPixels
    const targetExp = superBoost ? 1.06 : boosting ? 1.03 : 1.0;
    const rate = 1 - Math.exp(-3.5 * Math.min(0.05, Math.max(0.004, dt)));
    this.adaptedExposure += (targetExp - this.adaptedExposure) * rate;
    this.agxMat.uniforms.uAdaptedExposure.value = this.adaptedExposure;
  }

  public setFreezeTint(amount: number): void {
    this.agxMat.uniforms.uFreezeTint.value = Math.max(0, Math.min(1, amount));
  }

  public resetHistory(): void {
    this.hasHistory = false;
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(4, Math.floor(width));
    const h = Math.max(4, Math.floor(height));
    if (w === this._width && h === this._height) return;
    this._width = w;
    this._height = h;
    this.historyRT.setSize(w, h);
    this.outRT.setSize(w, h);
    this.hasHistory = false;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    // Zero-stall pipeline: skipped synchronous readRenderTargetPixels GPU flush to eliminate micro-freezes
    void this.lumaFrameCounter;
    void this.pixelBuf;
    void this.targetAutoExposure;

    // 1. Render AgX + chromatic aberration + TAAU into outRT
    this.agxMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.agxMat.uniforms.tHistory.value = this.historyRT.texture;
    this.agxMat.uniforms.uHasHistory.value = this.hasHistory ? 1.0 : 0.0;
    this.agxMat.uniforms.uExposure.value = renderer.toneMappingExposure;
    this.agxMat.uniforms.uAdaptedExposure.value = this.adaptedExposure;
    this.agxMat.uniforms.uGrainSeed.value = ((this.agxMat.uniforms.uGrainSeed.value as number) + 1.37) % 97.0;

    this.fsQuad.material = this.agxMat;
    if ((this.agxMat.uniforms.uTaauBlend.value as number) > 0.001) {
      renderer.setRenderTarget(this.outRT);
      renderer.clear(true, false, false);
      this.fsQuad.render(renderer);

      this.copyMat.uniforms.tSource.value = this.outRT.texture;
      this.fsQuad.material = this.copyMat;
      renderer.setRenderTarget(this.renderToScreen ? null : _writeBuffer);
      this.fsQuad.render(renderer);

      renderer.setRenderTarget(this.historyRT);
      this.fsQuad.render(renderer);
      this.hasHistory = true;
    } else {
      renderer.setRenderTarget(this.renderToScreen ? null : _writeBuffer);
      renderer.clear(true, false, false);
      this.fsQuad.render(renderer);
      this.hasHistory = false;
    }

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  public override dispose(): void {
    this.lumaRT.dispose();
    this.historyRT.dispose();
    this.outRT.dispose();
    this.lumaMat.dispose();
    this.agxMat.dispose();
    this.copyMat.dispose();
    // Do not dispose this.fsQuad — Pass.js shares one module-level triangle geometry
  }
}
