import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Renders only registered HDR flame geometry against the shared scene depth buffer
// so flames occluded behind wings, diffusers, barriers, or rivals never bleed through.
const FLAME_CAPTURE_VERT = /* glsl */ `
uniform mat4 uViewProj;
uniform mat4 uModel;
uniform float uTime;
uniform float uIntensity;
uniform float uIsCore;
uniform float uNoiseSeed;

varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;

void main() {
  vUv = uv;
  // Subtle turbulent plasma flutter along the trailing plume matching the scene shader
  float along = clamp(uv.y, 0.0, 1.0);
  float flutter = sin(uTime * 54.0 + along * 14.0 + uNoiseSeed) * 0.032 * along * along * min(uIntensity, 1.4);
  float wobbleY = cos(uTime * 46.0 + along * 11.0 + uNoiseSeed * 1.7) * 0.024 * along * along * min(uIntensity, 1.4);
  vec3 displaced = position + vec3(flutter, wobbleY, 0.0);

  vec4 worldPos = uModel * vec4(displaced, 1.0);
  gl_Position = uViewProj * worldPos;
  vNormalView = normalize(mat3(uModel) * normal);
  vViewPos = worldPos.xyz;
}
`;

const FLAME_CAPTURE_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uResolution;
uniform vec3 uCoreColor;
uniform vec3 uEdgeColor;
uniform float uIntensity;
uniform float uTime;
uniform float uIsCore;
uniform float uNoiseSeed;

varying vec2 vUv;
varying vec3 vNormalView;
varying vec3 vViewPos;

void main() {
  vec2 screenUv = gl_FragCoord.xy / uResolution;
  float sceneDepth = texture2D(tDepth, screenUv).x;
  // Reject flame pixels occluded behind car bodywork, wing pylons, rivals, or terrain
  if (gl_FragCoord.z > sceneDepth + 0.0024) {
    discard;
  }

  float along = clamp(vUv.y, 0.0, 1.0);

  // Traveling plasma pulse bands + Mach shock diamonds along the flame jet
  float machWave = 0.78 + 0.22 * sin(along * 26.0 - uTime * 68.0 + uNoiseSeed * 2.0);
  float flicker = 0.86 + 0.14 * sin(uTime * 79.0 + uNoiseSeed * 3.1 + along * 8.0);

  // Smooth fade at nozzle root & feathered taper at trailing tip (zero hard polygon edge)
  float rootFade = smoothstep(0.0, 0.07, along);
  float tipPower = mix(1.45, 2.05, uIsCore);
  float tipFade = pow(max(0.0, 1.0 - along), tipPower);
  float envelope = rootFade * tipFade * machWave * flicker;

  // Color ramp from blistering HDR white-hot core to saturated plasma sheath
  float coreMix = pow(max(0.0, 1.0 - along), mix(2.2, 0.9, uIsCore));
  vec3 col = mix(uEdgeColor, uCoreColor, coreMix);

  // Boost energy strictly past 1.0 HDR linear so threshold bloom fires powerfully
  float power = clamp(uIntensity, 0.0, 1.6);
  vec3 hdr = col * envelope * mix(0.95, 1.45, uIsCore) * power;

  gl_FragColor = vec4(hdr, 1.0);
}
`;

// Strict HDR threshold extract: pixels <= 1.0 output exact zero so only
// brighter-than-white emissive flame pixels enter the bloom pyramid.
const THRESHOLD_FRAG = /* glsl */ `
uniform sampler2D tSource;
uniform float uThreshold;
uniform float uSoftKnee;
uniform float uMaxBrightness;

varying vec2 vUv;

void main() {
  vec3 c = texture2D(tSource, vUv).rgb;
  // Max channel preserves saturated electric-blue/cyan & molten-amber flame bloom
  float br = max(c.r, max(c.g, c.b));
  float knee = uThreshold * uSoftKnee + 1e-5;
  float soft = clamp(br - uThreshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee);
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);

  vec3 bloom = c * clamp(contrib, 0.0, 1.0);
  // Clamp extreme spikes to prevent HalfFloat fireflies or NaN propagation
  float bloomBr = max(bloom.r, max(bloom.g, bloom.b));
  if (bloomBr > uMaxBrightness) {
    bloom *= uMaxBrightness / bloomBr;
  }

  gl_FragColor = vec4(bloom, 1.0);
}
`;

// Smooth 4-tap bilinear box downsample to prevent shimmer on narrow distant flames
const DOWNSAMPLE_FRAG = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uTexelSize;

varying vec2 vUv;

void main() {
  vec3 sum = vec3(0.0);
  sum += texture2D(tSource, vUv + uTexelSize * vec2(-0.5, -0.5)).rgb;
  sum += texture2D(tSource, vUv + uTexelSize * vec2( 0.5, -0.5)).rgb;
  sum += texture2D(tSource, vUv + uTexelSize * vec2(-0.5,  0.5)).rgb;
  sum += texture2D(tSource, vUv + uTexelSize * vec2( 0.5,  0.5)).rgb;
  gl_FragColor = vec4(sum * 0.25, 1.0);
}
`;

// 9-tap separable Gaussian blur
const BLUR_FRAG = /* glsl */ `
uniform sampler2D tSource;
uniform vec2 uDirection;

varying vec2 vUv;

void main() {
  vec3 sum = texture2D(tSource, vUv).rgb * 0.22702703;
  vec2 o1 = uDirection * 1.38461538;
  vec2 o2 = uDirection * 3.23076923;
  sum += texture2D(tSource, vUv + o1).rgb * 0.31621622;
  sum += texture2D(tSource, vUv - o1).rgb * 0.31621622;
  sum += texture2D(tSource, vUv + o2).rgb * 0.07027027;
  sum += texture2D(tSource, vUv - o2).rgb * 0.07027027;
  gl_FragColor = vec4(sum, 1.0);
}
`;

// Additive HDR composite combining tight hot core + wide glow + anamorphic flare + lens dirt
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tMip0;
uniform sampler2D tMip1;
uniform sampler2D tMip2;
uniform sampler2D tMip3;
uniform float uStrength;

varying vec2 vUv;

float dirtHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.12);
  return fract(p.x * p.y);
}

float dirtNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(dirtHash(i), dirtHash(i + vec2(1.0, 0.0)), u.x),
    mix(dirtHash(i + vec2(0.0, 1.0)), dirtHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec3 m0 = texture2D(tMip0, vUv).rgb;
  vec3 m1 = texture2D(tMip1, vUv).rgb;
  vec3 m2 = texture2D(tMip2, vUv).rgb;
  vec3 m3 = texture2D(tMip3, vUv).rgb;

  vec3 bloom = m0 * 0.50 + m1 * 0.42 + m2 * 0.34 + m3 * 0.26;

  // Anamorphic horizontal streak (subtle cinema diffraction glare across blazing emitters)
  vec3 anamorphic = vec3(0.0);
  for (int i = -3; i <= 3; i++) {
    float xOff = float(i) * 0.022;
    float w = exp(-float(i * i) * 0.28);
    anamorphic += texture2D(tMip2, clamp(vec2(vUv.x + xOff, vUv.y), 0.001, 0.999)).rgb * w;
  }
  anamorphic *= 0.055 * vec3(0.85, 0.96, 1.18);

  // Subtle procedural optical lens dirt lit strictly by high-energy bloom halos
  float dVal = dirtNoise(vUv * 12.0) * 0.55 + dirtNoise(vUv * 29.0 + 7.3) * 0.45;
  float lensDirtMask = smoothstep(0.58, 0.92, dVal) * 0.22;
  vec3 lensDirt = (m2 + m3) * lensDirtMask;

  gl_FragColor = vec4((bloom + anamorphic + lensDirt) * uStrength, 1.0);
}
`;

const MIP_COUNT = 4;

/**
 * Threshold-only selective HDR Emissive Bloom pass.
 * Captures only registered brighter-than-white exhaust flame geometry against the
 * shared hardware DepthTexture, extracts luminance strictly > 1.0, blurs across
 * a 4-level HalfFloat Gaussian pyramid, and additively composites back into the
 * linear HDR scene buffer before ACESFilmic OutputPass. Zero bloom bleed on sky,
 * sun disc, clearcoat highlights, or wet asphalt puddles.
 */
export class EmissiveBloomPass extends Pass {
  private camera: THREE.PerspectiveCamera;
  private depthTexture: THREE.DepthTexture;
  private flameMeshes: THREE.Mesh[] = [];

  private emissiveRT: THREE.WebGLRenderTarget;
  private mipA: THREE.WebGLRenderTarget[] = [];
  private mipB: THREE.WebGLRenderTarget[] = [];

  private captureMat: THREE.ShaderMaterial;
  private thresholdMat: THREE.ShaderMaterial;
  private downsampleMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;
  private proxyMesh: THREE.Mesh;

  private viewProj = new THREE.Matrix4();
  private prevClearColor = new THREE.Color();
  private _width = 2;
  private _height = 2;

  constructor(
    camera: THREE.PerspectiveCamera,
    depthTexture: THREE.DepthTexture,
    width: number,
    height: number,
  ) {
    super();
    this.camera = camera;
    this.depthTexture = depthTexture;
    // Composite additively straight onto readBuffer — zero extra copy when no flames are active!
    this.needsSwap = false;

    const w = Math.max(4, Math.floor(width));
    const h = Math.max(4, Math.floor(height));
    this._width = w;
    this._height = h;

    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };

    const ew = Math.max(2, Math.floor(w * 0.5));
    const eh = Math.max(2, Math.floor(h * 0.5));
    this.emissiveRT = new THREE.WebGLRenderTarget(ew, eh, rtOpts);

    for (let i = 0; i < MIP_COUNT; i++) {
      const scale = Math.pow(0.5, i + 1);
      const mw = Math.max(2, Math.floor(w * scale));
      const mh = Math.max(2, Math.floor(h * scale));
      this.mipA.push(new THREE.WebGLRenderTarget(mw, mh, rtOpts));
      this.mipB.push(new THREE.WebGLRenderTarget(mw, mh, rtOpts));
    }

    this.captureMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTexture },
        uResolution: { value: new THREE.Vector2(ew, eh) },
        uViewProj: { value: new THREE.Matrix4() },
        uModel: { value: new THREE.Matrix4() },
        uCoreColor: { value: new THREE.Color(8, 9, 12) },
        uEdgeColor: { value: new THREE.Color(0.35, 3.0, 8.2) },
        uIntensity: { value: 1.0 },
        uTime: { value: 0.0 },
        uIsCore: { value: 0.0 },
        uNoiseSeed: { value: 0.0 },
      },
      vertexShader: FLAME_CAPTURE_VERT,
      fragmentShader: FLAME_CAPTURE_FRAG,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      transparent: true,
      side: THREE.DoubleSide,
    });

    this.thresholdMat = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: this.emissiveRT.texture },
        // threshold=1.25 with softKnee=0.20 => exact 0.0 bloom at or below 1.0 (white)
        uThreshold: { value: 1.25 },
        uSoftKnee: { value: 0.20 },
        uMaxBrightness: { value: 14.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: THRESHOLD_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.downsampleMat = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / ew, 1 / eh) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: DOWNSAMPLE_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: null },
        uDirection: { value: new THREE.Vector2(1 / ew, 0) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tMip0: { value: this.mipA[0].texture },
        tMip1: { value: this.mipA[1].texture },
        tMip2: { value: this.mipA[2].texture },
        tMip3: { value: this.mipA[3].texture },
        uStrength: { value: 0.56 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      transparent: true,
    });

    this.fsQuad = new FullScreenQuad(this.thresholdMat);
    this.proxyMesh = new THREE.Mesh();
    this.proxyMesh.frustumCulled = false;
  }

  public setDepthTexture(depthTexture: THREE.DepthTexture): void {
    this.depthTexture = depthTexture;
    this.captureMat.uniforms.tDepth.value = depthTexture;
  }

  public setFlameMeshes(meshes: THREE.Mesh[]): void {
    this.flameMeshes = meshes;
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(4, Math.floor(width));
    const h = Math.max(4, Math.floor(height));
    if (w === this._width && h === this._height) return;
    this._width = w;
    this._height = h;

    const ew = Math.max(2, Math.floor(w * 0.5));
    const eh = Math.max(2, Math.floor(h * 0.5));
    this.emissiveRT.setSize(ew, eh);
    this.captureMat.uniforms.uResolution.value.set(ew, eh);

    for (let i = 0; i < MIP_COUNT; i++) {
      const scale = Math.pow(0.5, i + 1);
      const mw = Math.max(2, Math.floor(w * scale));
      const mh = Math.max(2, Math.floor(h * scale));
      this.mipA[i].setSize(mw, mh);
      this.mipB[i].setSize(mw, mh);
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    // Fast early exit when no exhaust flames are active this frame
    let hasVisibleFlame = false;
    for (let i = 0; i < this.flameMeshes.length; i++) {
      const m = this.flameMeshes[i];
      if (m.visible) {
        hasVisibleFlame = true;
        break;
      }
    }
    if (!hasVisibleFlame) return;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.prevClearColor);

    renderer.autoClear = false;
    this.camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );

    // 1. Capture ONLY active HDR flame meshes against shared scene depth buffer
    this.captureMat.uniforms.tDepth.value = this.depthTexture;
    this.captureMat.uniforms.uViewProj.value.copy(this.viewProj);

    renderer.setRenderTarget(this.emissiveRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);

    for (let i = 0; i < this.flameMeshes.length; i++) {
      const mesh = this.flameMeshes[i];
      if (!mesh.visible || !mesh.geometry) continue;
      const mat = mesh.material as THREE.ShaderMaterial;
      if (!mat || !mat.uniforms || !mat.uniforms.uCoreColor) continue;

      this.captureMat.uniforms.uModel.value.copy(mesh.matrixWorld);
      this.captureMat.uniforms.uCoreColor.value.copy(mat.uniforms.uCoreColor.value);
      this.captureMat.uniforms.uEdgeColor.value.copy(mat.uniforms.uEdgeColor.value);
      this.captureMat.uniforms.uIntensity.value = mat.uniforms.uIntensity.value;
      this.captureMat.uniforms.uTime.value = mat.uniforms.uTime.value;
      this.captureMat.uniforms.uIsCore.value = mat.uniforms.uIsCore.value;
      this.captureMat.uniforms.uNoiseSeed.value = mesh.userData.noiseSeed ?? 0;

      this.proxyMesh.geometry = mesh.geometry;
      this.proxyMesh.material = this.captureMat;
      renderer.render(this.proxyMesh, this.camera);
    }

    // 2. Threshold extract (> 1.0 HDR only) into mip0
    this.thresholdMat.uniforms.tSource.value = this.emissiveRT.texture;
    this.fsQuad.material = this.thresholdMat;
    renderer.setRenderTarget(this.mipA[0]);
    renderer.clear(true, false, false);
    this.fsQuad.render(renderer);

    // 3. Downsample pyramid mip0 -> mip1 -> mip2 -> mip3
    this.fsQuad.material = this.downsampleMat;
    for (let i = 1; i < MIP_COUNT; i++) {
      const src = this.mipA[i - 1];
      this.downsampleMat.uniforms.tSource.value = src.texture;
      this.downsampleMat.uniforms.uTexelSize.value.set(1 / src.width, 1 / src.height);
      renderer.setRenderTarget(this.mipA[i]);
      renderer.clear(true, false, false);
      this.fsQuad.render(renderer);
    }

    // 4. Separable Gaussian H + V blur across all 4 mip levels
    this.fsQuad.material = this.blurMat;
    for (let i = 0; i < MIP_COUNT; i++) {
      const targetA = this.mipA[i];
      const targetB = this.mipB[i];
      const invW = 1 / targetA.width;
      const invH = 1 / targetA.height;

      // Horizontal
      this.blurMat.uniforms.tSource.value = targetA.texture;
      this.blurMat.uniforms.uDirection.value.set(invW * 1.15, 0);
      renderer.setRenderTarget(targetB);
      renderer.clear(true, false, false);
      this.fsQuad.render(renderer);

      // Vertical
      this.blurMat.uniforms.tSource.value = targetB.texture;
      this.blurMat.uniforms.uDirection.value.set(0, invH * 1.15);
      renderer.setRenderTarget(targetA);
      renderer.clear(true, false, false);
      this.fsQuad.render(renderer);
    }

    // 5. Additively composite bloom straight onto linear HDR readBuffer (before ACES OutputPass)
    this.fsQuad.material = this.compositeMat;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    this.fsQuad.render(renderer);

    renderer.setClearColor(this.prevClearColor, prevClearAlpha);
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  public override dispose(): void {
    this.emissiveRT.dispose();
    for (let i = 0; i < MIP_COUNT; i++) {
      this.mipA[i].dispose();
      this.mipB[i].dispose();
    }
    this.captureMat.dispose();
    this.thresholdMat.dispose();
    this.downsampleMat.dispose();
    this.blurMat.dispose();
    this.compositeMat.dispose();
    // Do not dispose this.fsQuad — Pass.js shares one module-level triangle geometry
  }
}
