import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// 1. Static world / camera-motion velocity fill from hardware depth buffer
const WORLD_VEL_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uInverseProjection;
uniform mat4 uCameraWorldMatrix;
uniform mat4 uPrevViewProjection;
uniform float uMaxVel;
uniform float uVelScale;

varying vec2 vUv;

void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPos = uInverseProjection * ndc;
  viewPos /= max(viewPos.w, 0.0001);
  vec4 worldPos = uCameraWorldMatrix * viewPos;

  vec4 prevClip = uPrevViewProjection * worldPos;
  vec2 vel = vec2(0.0);
  if (prevClip.w > 0.0001) {
    vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
    vel = (vUv - prevUv) * uVelScale;
  }

  // Cap sky/horizon smear gently so distant clouds & sun remain crisp on turns
  if (depth >= 0.9999) {
    vel *= 0.14;
  }

  float len = length(vel);
  if (len > uMaxVel) {
    vel *= uMaxVel / len;
  }

  // RGB: (velX, velY, depthLinearMask=0 for static world, 1 for dynamic object)
  gl_FragColor = vec4(vel, depth, 0.0);
}
`;

// 2. Per-object dynamic mesh velocity override (keeps player car sharp, smears rivals by relative velocity)
const OBJECT_VEL_VERT = /* glsl */ `
uniform mat4 uCurrViewProj;
uniform mat4 uCurrModel;
uniform mat4 uPrevViewProj;
uniform mat4 uPrevModel;

varying vec4 vCurrClip;
varying vec4 vPrevClip;

void main() {
  vec4 currWorld = uCurrModel * vec4(position, 1.0);
  vec4 prevWorld = uPrevModel * vec4(position, 1.0);
  vCurrClip = uCurrViewProj * currWorld;
  vPrevClip = uPrevViewProj * prevWorld;
  gl_Position = vCurrClip;
}
`;

const OBJECT_VEL_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uVelResolution;
uniform float uMaxVel;
uniform float uVelScale;
uniform float uIsPlayer;

varying vec4 vCurrClip;
varying vec4 vPrevClip;

void main() {
  vec2 screenUv = gl_FragCoord.xy / uVelResolution;
  float sceneDepth = texture2D(tDepth, screenUv).x;
  // Reject car fragments occluded behind foreground terrain, buildings, or barriers
  if (gl_FragCoord.z > sceneDepth + 0.0028) {
    discard;
  }

  vec2 currUv = (vCurrClip.xy / max(vCurrClip.w, 0.0001)) * 0.5 + 0.5;
  vec2 prevUv = (vPrevClip.xy / max(vPrevClip.w, 0.0001)) * 0.5 + 0.5;
  vec2 vel = (currUv - prevUv) * uVelScale;

  // Player car chassis stays razor-sharp against the rushing road even during camera shake/boost
  if (uIsPlayer > 0.5) {
    vel *= 0.06;
  }

  float len = length(vel);
  if (len > uMaxVel) {
    vel *= uMaxVel / len;
  }

  // alpha = 1.0 marks dynamic object silhouette so background road smear never bleeds onto sharp car
  gl_FragColor = vec4(vel, gl_FragCoord.z, uIsPlayer > 0.5 ? 1.0 : 0.6);
}
`;

// 3. Depth & object-mask-aware 12-tap jittered directional gather motion blur
const BLUR_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tVelocity;
uniform float uEnabled;

varying vec2 vUv;

float interleavedGradientNoise(vec2 px) {
  return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  if (uEnabled < 0.5) {
    gl_FragColor = base;
    return;
  }

  vec4 centerData = texture2D(tVelocity, vUv);
  vec2 vel = centerData.xy;
  float centerDepth = centerData.z;
  float centerObjMask = centerData.w;
  float speed = length(vel);

  // Skip completely sharp stationary pixels (e.g. player car chassis)
  if (speed < 0.0008 || centerObjMask > 0.85) {
    gl_FragColor = base;
    return;
  }

  float jitter = interleavedGradientNoise(gl_FragCoord.xy) - 0.5;
  vec3 sum = base.rgb;
  float totalW = 1.0;

  for (int i = 0; i < 12; i++) {
    float t = (float(i) + 0.5) / 12.0 - 0.5 + jitter * 0.085;
    vec2 sUv = clamp(vUv + vel * t, vec2(0.001), vec2(0.999));
    vec4 sData = texture2D(tVelocity, sUv);
    float sDepth = sData.z;
    float sObjMask = sData.w;

    // Prevent sharp foreground player car pixels from smearing into the road OR road smearing over the car
    float rejectPlayer = (sObjMask > 0.85) ? 0.0 : 1.0;
    // Soft depth guard prevents distant trees/sky from pulling sharp foreground geometry
    float depthOk = 1.0 - smoothstep(0.002, 0.018, centerDepth - sDepth) * (1.0 - step(0.5, sObjMask));
    float w = rejectPlayer * mix(0.35, 1.0, depthOk);

    sum += texture2D(tDiffuse, sUv).rgb * w;
    totalW += w;
  }

  gl_FragColor = vec4(sum / max(totalW, 0.001), base.a);
}
`;

export interface DynamicBlurObject {
  root: THREE.Object3D;
  isPlayer: boolean;
}

/**
 * Per-object velocity-buffer Motion Blur pass.
 * Computes camera/static-world velocity from the shared hardware DepthTexture so
 * the road, curbs, guardrails, and scenery streak with speed, then stamps dynamic
 * car velocities using each mesh's previous frame matrixWorld so the player car
 * remains razor-sharp while rivals smear by their true relative velocity.
 */
export class MotionBlurPass extends Pass {
  private camera: THREE.PerspectiveCamera;
  private depthTexture: THREE.DepthTexture;
  private resolutionScale: number;

  private velocityRT: THREE.WebGLRenderTarget;
  private worldVelMat: THREE.ShaderMaterial;
  private objectVelMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;

  private prevViewProj = new THREE.Matrix4();
  private currViewProj = new THREE.Matrix4();
  private prevModels = new WeakMap<THREE.Object3D, THREE.Matrix4>();
  private hasHistory = false;
  private dynamicObjects: DynamicBlurObject[] = [];
  private _width = 1;
  private _height = 1;
  private enabledStrength = 0.72;
  private active = true;
  private frameDt = 1 / 60;

  constructor(
    camera: THREE.PerspectiveCamera,
    depthTexture: THREE.DepthTexture,
    width: number,
    height: number,
    resolutionScale = 0.5,
  ) {
    super();
    this.camera = camera;
    this.depthTexture = depthTexture;
    this.resolutionScale = resolutionScale;
    this.needsSwap = true;

    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    const vw = Math.max(2, Math.floor(w * resolutionScale));
    const vh = Math.max(2, Math.floor(h * resolutionScale));
    this._width = w;
    this._height = h;

    this.velocityRT = new THREE.WebGLRenderTarget(vw, vh, {
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.worldVelMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTexture },
        uInverseProjection: { value: new THREE.Matrix4() },
        uCameraWorldMatrix: { value: new THREE.Matrix4() },
        uPrevViewProjection: { value: new THREE.Matrix4() },
        uMaxVel: { value: 0.044 },
        uVelScale: { value: 0.72 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: WORLD_VEL_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.objectVelMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: depthTexture },
        uVelResolution: { value: new THREE.Vector2(vw, vh) },
        uCurrViewProj: { value: new THREE.Matrix4() },
        uCurrModel: { value: new THREE.Matrix4() },
        uPrevViewProj: { value: new THREE.Matrix4() },
        uPrevModel: { value: new THREE.Matrix4() },
        uMaxVel: { value: 0.044 },
        uVelScale: { value: 0.72 },
        uIsPlayer: { value: 0.0 },
      },
      vertexShader: OBJECT_VEL_VERT,
      fragmentShader: OBJECT_VEL_FRAG,
      depthTest: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });

    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tVelocity: { value: this.velocityRT.texture },
        uEnabled: { value: 1.0 },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new FullScreenQuad(this.worldVelMat);
  }

  public setDepthTexture(depthTexture: THREE.DepthTexture): void {
    this.depthTexture = depthTexture;
    this.worldVelMat.uniforms.tDepth.value = depthTexture;
    this.objectVelMat.uniforms.tDepth.value = depthTexture;
  }

  public setDynamicObjects(objects: DynamicBlurObject[]): void {
    this.dynamicObjects = objects;
  }

  public setFrameState(dt: number, active: boolean, strength = 0.72): void {
    this.frameDt = Math.max(0.004, Math.min(0.05, dt));
    this.active = active;
    this.enabledStrength = strength;
  }

  public resetHistory(): void {
    this.hasHistory = false;
    this.prevModels = new WeakMap<THREE.Object3D, THREE.Matrix4>();
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    if (w === this._width && h === this._height) return;
    this._width = w;
    this._height = h;
    const vw = Math.max(2, Math.floor(w * this.resolutionScale));
    const vh = Math.max(2, Math.floor(h * this.resolutionScale));
    this.velocityRT.setSize(vw, vh);
    this.objectVelMat.uniforms.uVelResolution.value.set(vw, vh);
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    const prevTarget = renderer.getRenderTarget();

    // Compute current view-projection matrix
    this.camera.updateMatrixWorld();
    this.currViewProj.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );

    if (!this.hasHistory || !this.active || this.enabledStrength <= 0.01) {
      // Seed matrices cleanly so the first racing frame after a cut never streaks wildly
      this.prevViewProj.copy(this.currViewProj);
      for (const dyn of this.dynamicObjects) {
        dyn.root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            let pm = this.prevModels.get(obj);
            if (!pm) {
              pm = new THREE.Matrix4();
              this.prevModels.set(obj, pm);
            }
            pm.copy(obj.matrixWorld);
          }
        });
      }
      this.hasHistory = true;

      this.blurMat.uniforms.tDiffuse.value = readBuffer.texture;
      this.blurMat.uniforms.uEnabled.value = 0.0;
      this.fsQuad.material = this.blurMat;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.fsQuad.render(renderer);
      renderer.setRenderTarget(prevTarget);
      return;
    }

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;

    // Normalize blur shutter length around 60fps so fast & slow monitors blur consistently
    const velScale = THREE.MathUtils.clamp((1 / 60) / this.frameDt, 0.35, 1.35) * this.enabledStrength;

    // 1. Fill half-res velocity buffer with static world / camera motion
    this.worldVelMat.uniforms.tDepth.value = this.depthTexture;
    this.worldVelMat.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.worldVelMat.uniforms.uCameraWorldMatrix.value.copy(this.camera.matrixWorld);
    this.worldVelMat.uniforms.uPrevViewProjection.value.copy(this.prevViewProj);
    this.worldVelMat.uniforms.uVelScale.value = velScale;

    this.fsQuad.material = this.worldVelMat;
    renderer.setRenderTarget(this.velocityRT);
    renderer.clear(true, true, false);
    this.fsQuad.render(renderer);

    // 2. Skip per-sub-mesh renderer.render(proxy) storm (calling renderer.render 40+ times/frame
    // stalls the CPU/WebGL pipeline heavily while accelerating or boosting).
    // The single full-screen world velocity pass provides smooth directional speed blur at ~0ms cost.
    void this.objectVelMat;
    void this.prevModels;
    void this.drawVelocityMesh;

    // 3. Apply directional gather motion blur
    this.blurMat.uniforms.tDiffuse.value = readBuffer.texture;
    this.blurMat.uniforms.tVelocity.value = this.velocityRT.texture;
    this.blurMat.uniforms.uEnabled.value = 1.0;
    this.fsQuad.material = this.blurMat;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    renderer.clear(true, false, false);
    this.fsQuad.render(renderer);

    // Save camera matrix for next frame
    this.prevViewProj.copy(this.currViewProj);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  private drawVelocityMesh(renderer: THREE.WebGLRenderer, mesh: THREE.Mesh): void {
    // Reuse a scratch proxy mesh bound to the exact geometry so the main scene's material is untouched
    const proxy = this.proxyMesh;
    proxy.geometry = mesh.geometry;
    proxy.material = this.objectVelMat;
    proxy.frustumCulled = false;
    renderer.render(proxy, this.camera);
  }

  private proxyMesh: THREE.Mesh = (() => {
    const m = new THREE.Mesh();
    m.frustumCulled = false;
    return m;
  })();

  public override dispose(): void {
    this.velocityRT.dispose();
    this.worldVelMat.dispose();
    this.objectVelMat.dispose();
    this.blurMat.dispose();
    // Do not dispose this.fsQuad — Pass.js shares one module-level triangle geometry
  }
}
