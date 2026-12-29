import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

export interface ScreenSpaceAOOptions {
  /** World-space sampling radius (meters). */
  radius?: number;
  /** Depth bias (meters) to eliminate self-occlusion acne on flat surfaces. */
  bias?: number;
  /** Contrast exponent for the occlusion factor. */
  intensity?: number;
  /** Distance (meters) where AO starts fading out cleanly into atmospheric fog. */
  fadeStart?: number;
  /** Distance (meters) where AO is fully faded to 1.0. */
  fadeEnd?: number;
  /** Resolution scale for AO & bilateral blur passes (0.5 = half-res). */
  resolutionScale?: number;
}

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const AO_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjection;
uniform mat4 uInverseProjection;
uniform vec2 uTexelSize;
uniform vec3 uKernel[16];
uniform float uRadius;
uniform float uBias;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform vec3 uSunDirView;

varying vec2 vUv;

float interleavedGradientNoise(vec2 px) {
  return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
}

vec3 getViewPos(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 vp = uInverseProjection * ndc;
  return vp.xyz / vp.w;
}

// 4-tap smallest-depth-difference derivative normal reconstruction.
// Avoids silhouette halos across car fenders, wheel arches, and curbs.
vec3 reconstructNormal(vec2 uv, vec3 posC) {
  vec2 tx = vec2(uTexelSize.x, 0.0);
  vec2 ty = vec2(0.0, uTexelSize.y);

  float dL = texture2D(tDepth, uv - tx).x;
  float dR = texture2D(tDepth, uv + tx).x;
  float dD = texture2D(tDepth, uv - ty).x;
  float dU = texture2D(tDepth, uv + ty).x;

  vec3 pL = getViewPos(uv - tx, dL);
  vec3 pR = getViewPos(uv + tx, dR);
  vec3 pD = getViewPos(uv - ty, dD);
  vec3 pU = getViewPos(uv + ty, dU);

  vec3 dx = (abs(pR.z - posC.z) < abs(pL.z - posC.z)) ? (pR - posC) : (posC - pL);
  vec3 dy = (abs(pU.z - posC.z) < abs(pD.z - posC.z)) ? (pU - posC) : (posC - pD);

  vec3 n = cross(dx, dy);
  float lenSq = dot(n, n);
  if (lenSq < 1e-10) return vec3(0.0, 0.0, 1.0);
  n *= inversesqrt(lenSq);
  if (dot(n, -posC) < 0.0) n = -n;
  return n;
}

void main() {
  float depth = texture2D(tDepth, vUv).x;
  if (depth >= 0.9999) {
    gl_FragColor = vec4(1.0, 1600.0, 0.0, 1.0);
    return;
  }

  vec3 posC = getViewPos(vUv, depth);
  float viewDist = -posC.z;
  if (viewDist >= uFadeEnd) {
    gl_FragColor = vec4(1.0, viewDist, 0.0, 1.0);
    return;
  }

  vec3 normal = reconstructNormal(vUv, posC);

  // Per-pixel orthonormal tangent frame rotated by interleaved gradient noise
  float angle = 6.2831853 * interleavedGradientNoise(gl_FragCoord.xy);
  vec3 rvec = vec3(cos(angle), sin(angle), 0.0);
  vec3 tangent = rvec - normal * dot(rvec, normal);
  float tLenSq = dot(tangent, tangent);
  if (tLenSq < 1e-6) {
    vec3 fallback = abs(normal.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    tangent = fallback - normal * dot(fallback, normal);
  }
  tangent = normalize(tangent);
  vec3 bitangent = cross(normal, tangent);
  mat3 tbn = mat3(tangent, bitangent, normal);

  // Gently widen kernel radius with distance so both close wheel arches and
  // midground curb/guardrail/rock crevices stay grounded.
  float radius = uRadius * mix(0.85, 1.65, clamp((viewDist - 4.0) / 36.0, 0.0, 1.0));
  float bias = uBias + viewDist * 0.0022;

  float occlusion = 0.0;
  for (int i = 0; i < 16; i++) {
    vec3 sampleDir = tbn * uKernel[i];
    vec3 samplePos = posC + sampleDir * radius;

    vec4 clip = uProjection * vec4(samplePos, 1.0);
    if (clip.w <= 0.0001) continue;
    vec2 sUv = clip.xy / clip.w * 0.5 + 0.5;
    if (sUv.x < 0.0 || sUv.x > 1.0 || sUv.y < 0.0 || sUv.y > 1.0) continue;

    float sDepth = texture2D(tDepth, sUv).x;
    if (sDepth >= 0.9999) continue;

    vec3 occPos = getViewPos(sUv, sDepth);
    float depthDelta = abs(posC.z - occPos.z);
    float rangeCheck = smoothstep(radius * 2.2, radius * 0.25, depthDelta);
    // In right-handed view space (-Z forward), closer geometry has larger (less negative) z.
    float isOccluded = step(samplePos.z + bias, occPos.z);
    // Slight weighting toward grazing/close contact crevices
    float closeness = clamp(1.0 - depthDelta / (radius * 2.2), 0.25, 1.0);
    occlusion += isOccluded * rangeCheck * closeness;
  }

  float ao = clamp(1.0 - (occlusion / 16.0) * 1.48, 0.0, 1.0);
  // Multi-bounce GTAO energy compensation keeps sunlit crevices naturally luminous
  ao = ao / (1.0 + (1.0 - ao) * -0.32);

  // Short-range screen-space ray-marched contact shadows toward the 11-deg sun
  // Anchors tire contact patches, low splitters & calipers with razor precision
  float contactShadow = 1.0;
  if (viewDist < 42.0) {
    vec3 rayPos = posC + normal * 0.03;
    vec3 rayStep = uSunDirView * (0.28 + viewDist * 0.014);
    for (int s = 0; s < 5; s++) {
      rayPos += rayStep;
      vec4 cClip = uProjection * vec4(rayPos, 1.0);
      if (cClip.w <= 0.0001) break;
      vec2 cUv = cClip.xy / cClip.w * 0.5 + 0.5;
      if (cUv.x < 0.0 || cUv.x > 1.0 || cUv.y < 0.0 || cUv.y > 1.0) break;
      float cd = texture2D(tDepth, cUv).x;
      if (cd >= 0.9999) continue;
      vec3 cPos = getViewPos(cUv, cd);
      float diff = cPos.z - rayPos.z;
      if (diff > 0.04 && diff < 0.65) {
        contactShadow = 0.42;
        break;
      }
    }
    contactShadow = mix(contactShadow, 1.0, smoothstep(22.0, 42.0, viewDist));
  }

  ao = clamp(ao * contactShadow, 0.0, 1.0);
  float distFade = smoothstep(uFadeStart, uFadeEnd, viewDist);
  ao = mix(ao, 1.0, distFade);

  gl_FragColor = vec4(ao, viewDist, 0.0, 1.0);
}
`;

const BLUR_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tAo;
uniform vec2 uDirection;
uniform float uDepthSigma;

varying vec2 vUv;

void main() {
  vec2 center = texture2D(tAo, vUv).rg;
  float centerAo = center.r;
  float centerDepth = center.g;

  if (centerDepth >= 1599.0) {
    gl_FragColor = vec4(1.0, centerDepth, 0.0, 1.0);
    return;
  }

  // Edge-preserving separable bilateral filter (5-tap each direction)
  float sigma = max(uDepthSigma, centerDepth * 0.04);
  float invSigmaSq = 1.0 / (2.0 * sigma * sigma);

  float sumAo = centerAo * 0.227027;
  float sumW = 0.227027;

  float offsets[4];
  offsets[0] = 1.0;
  offsets[1] = -1.0;
  offsets[2] = 2.5;
  offsets[3] = -2.5;

  float weights[4];
  weights[0] = 0.1945946;
  weights[1] = 0.1945946;
  weights[2] = 0.1216216;
  weights[3] = 0.1216216;

  for (int i = 0; i < 4; i++) {
    vec2 sampleData = texture2D(tAo, vUv + uDirection * offsets[i]).rg;
    float dz = sampleData.g - centerDepth;
    float w = weights[i] * exp(-dz * dz * invSigmaSq);
    sumAo += sampleData.r * w;
    sumW += w;
  }

  gl_FragColor = vec4(sumAo / max(sumW, 1e-4), centerDepth, 0.0, 1.0);
}
`;

const COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tAo;
uniform float uIntensity;
uniform vec3 uOcclusionTint;

varying vec2 vUv;

void main() {
  vec4 color = texture2D(tColor, vUv);
  float rawAo = texture2D(tAo, vUv).r;
  float ao = pow(clamp(rawAo, 0.0, 1.0), uIntensity);

  // Preserve bright HDR highlights, emissives (tail lights, headlights, boost flame),
  // and sharp puddle sky reflections so occlusion darkens crevices without muddying glow.
  float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
  float highlightKeep = smoothstep(0.65, 2.4, luma);
  float effectiveAo = mix(ao, 1.0, highlightKeep * 0.72);

  vec3 aoColor = mix(uOcclusionTint, vec3(1.0), effectiveAo);
  gl_FragColor = vec4(color.rgb * aoColor, color.a);
}
`;

function createHemisphereKernel(count: number): THREE.Vector3[] {
  const kernel: THREE.Vector3[] = [];
  let seed = 133791;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < count; i++) {
    // Stratified cosine-weighted hemisphere with quadratic radial bias
    // toward closer contact crevices (wheel arches, curbs, corners).
    const u1 = (i + 0.5) / count;
    const theta = i * 2.39996323; // golden angle
    const rDisk = Math.sqrt(u1);
    const x = Math.cos(theta) * rDisk;
    const y = Math.sin(theta) * rDisk;
    const z = Math.max(0.12, Math.sqrt(Math.max(0.0, 1.0 - rDisk * rDisk)));

    const v = new THREE.Vector3(x, y, z).normalize();
    const scaleNorm = (i + 1) / count;
    const scale = 0.14 + 0.86 * (scaleNorm * scaleNorm);
    v.multiplyScalar(scale * (0.85 + rand() * 0.3));
    kernel.push(v);
  }
  return kernel;
}

/**
 * Self-contained WebGL2 Screen-Space Ambient Occlusion pass compatible with
 * Three.js 0.188+ EffectComposer (which removed legacy SSAOPass).
 * Renders the main scene once into an internal HDR HalfFloat buffer with a
 * hardware DepthTexture, runs half-resolution oriented-hemisphere SSAO +
 * separable depth-aware bilateral blur, then composites crevice darkening.
 */
export class ScreenSpaceAOPass extends Pass {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private resolutionScale: number;

  private sceneRT: THREE.WebGLRenderTarget;
  private aoRT: THREE.WebGLRenderTarget;
  private blurHRT: THREE.WebGLRenderTarget;
  private blurVRT: THREE.WebGLRenderTarget;

  private aoMaterial: THREE.ShaderMaterial;
  private blurMaterial: THREE.ShaderMaterial;
  private compositeMaterial: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;

  private _width = 1;
  private _height = 1;
  private _invProj = new THREE.Matrix4();

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number,
    options: ScreenSpaceAOOptions = {},
  ) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = true;
    this.resolutionScale = options.resolutionScale ?? 0.5;

    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const aw = Math.max(1, Math.floor(w * this.resolutionScale));
    const ah = Math.max(1, Math.floor(h * this.resolutionScale));
    this._width = w;
    this._height = h;

    const depthTex = new THREE.DepthTexture(w, h);
    depthTex.format = THREE.DepthFormat;
    depthTex.type = THREE.UnsignedIntType;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.wrapS = THREE.ClampToEdgeWrapping;
    depthTex.wrapT = THREE.ClampToEdgeWrapping;

    this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex,
    });

    const aoOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.aoRT = new THREE.WebGLRenderTarget(aw, ah, aoOpts);
    this.blurHRT = new THREE.WebGLRenderTarget(aw, ah, aoOpts);
    this.blurVRT = new THREE.WebGLRenderTarget(aw, ah, aoOpts);

    this.aoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTex },
        uProjection: { value: this.camera.projectionMatrix },
        uInverseProjection: { value: this._invProj },
        uTexelSize: { value: new THREE.Vector2(1 / w, 1 / h) },
        uKernel: { value: createHemisphereKernel(16) },
        uRadius: { value: options.radius ?? 1.15 },
        uBias: { value: options.bias ?? 0.045 },
        uFadeStart: { value: options.fadeStart ?? 70 },
        uFadeEnd: { value: options.fadeEnd ?? 150 },
        uSunDirView: { value: new THREE.Vector3(0.5, 0.25, 0.8).normalize() },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: AO_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });

    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tAo: { value: this.aoRT.texture },
        uDirection: { value: new THREE.Vector2(1 / aw, 0) },
        uDepthSigma: { value: 0.45 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.sceneRT.texture },
        tAo: { value: this.blurVRT.texture },
        uIntensity: { value: options.intensity ?? 1.45 },
        uOcclusionTint: { value: new THREE.Color(0.08, 0.095, 0.14) },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: COMPOSITE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new FullScreenQuad(this.aoMaterial);
  }

  public getDepthTexture(): THREE.DepthTexture | null {
    return this.sceneRT.depthTexture;
  }

  private _sunWorldDir = new THREE.Vector3(0.596, 0.1908, 0.7802).normalize();
  private _sunViewDir = new THREE.Vector3();

  public setSunDirection(dir: [number, number, number]): void {
    this._sunWorldDir.set(dir[0], dir[1], dir[2]).normalize();
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this._width && h === this._height) return;
    this._width = w;
    this._height = h;

    const aw = Math.max(1, Math.floor(w * this.resolutionScale));
    const ah = Math.max(1, Math.floor(h * this.resolutionScale));

    this.sceneRT.setSize(w, h);
    this.aoRT.setSize(aw, ah);
    this.blurHRT.setSize(aw, ah);
    this.blurVRT.setSize(aw, ah);

    this.aoMaterial.uniforms.uTexelSize.value.set(1 / w, 1 / h);
    if (this.sceneRT.depthTexture) {
      this.sceneRT.depthTexture.image.width = w;
      this.sceneRT.depthTexture.image.height = h;
      this.sceneRT.depthTexture.needsUpdate = true;
      this.aoMaterial.uniforms.tDepth.value = this.sceneRT.depthTexture;
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
  ): void {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;

    // 1. Render main HDR scene + hardware depth buffer once
    renderer.setRenderTarget(this.sceneRT);
    renderer.clear(true, true, false);
    renderer.render(this.scene, this.camera);

    // Update inverse projection from live camera (FOV surges dynamically with speed/NOS)
    this._invProj.copy(this.camera.projectionMatrixInverse);
    this.aoMaterial.uniforms.uProjection.value = this.camera.projectionMatrix;
    this.aoMaterial.uniforms.uInverseProjection.value = this._invProj;
    this._sunViewDir.copy(this._sunWorldDir).transformDirection(this.camera.matrixWorldInverse).normalize();
    this.aoMaterial.uniforms.uSunDirView.value.copy(this._sunViewDir);

    const aw = this.aoRT.width;
    const ah = this.aoRT.height;

    // 2. Half-res oriented hemisphere SSAO
    this.fsQuad.material = this.aoMaterial;
    renderer.setRenderTarget(this.aoRT);
    renderer.clear(true, false, false);
    this.fsQuad.render(renderer);

    // 3. Separable depth-aware bilateral blur (H -> V)
    this.fsQuad.material = this.blurMaterial;
    this.blurMaterial.uniforms.tAo.value = this.aoRT.texture;
    this.blurMaterial.uniforms.uDirection.value.set(1 / aw, 0);
    renderer.setRenderTarget(this.blurHRT);
    this.fsQuad.render(renderer);

    this.blurMaterial.uniforms.tAo.value = this.blurHRT.texture;
    this.blurMaterial.uniforms.uDirection.value.set(0, 1 / ah);
    renderer.setRenderTarget(this.blurVRT);
    this.fsQuad.render(renderer);

    // 4. Composite AO onto linear HDR color buffer
    this.fsQuad.material = this.compositeMaterial;
    this.compositeMaterial.uniforms.tColor.value = this.sceneRT.texture;
    this.compositeMaterial.uniforms.tAo.value = this.blurVRT.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  public override dispose(): void {
    this.sceneRT.depthTexture?.dispose();
    this.sceneRT.dispose();
    this.aoRT.dispose();
    this.blurHRT.dispose();
    this.blurVRT.dispose();
    this.aoMaterial.dispose();
    this.blurMaterial.dispose();
    this.compositeMaterial.dispose();
    // Note: Do not call this.fsQuad.dispose() — Pass.js shares one module-level
    // fullscreen triangle geometry across instances (safe under StrictMode remounts).
  }
}
