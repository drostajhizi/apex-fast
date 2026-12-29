import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export interface PlanarReflectionUniforms {
  tReflSharp: { value: THREE.Texture | null };
  tReflBlur: { value: THREE.Texture | null };
  uReflMatrix: { value: THREE.Matrix4 };
  uReflStrength: { value: number };
  uReflEnabled: { value: number };
}

const BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0,
);

const BLUR_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// 9-tap separable Gaussian blur in linear HDR space for smooth wet/rough asphalt reflections
const BLUR_FRAGMENT = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uDirection;
varying vec2 vUv;

void main() {
  vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
  sum += texture2D(tInput, vUv + uDirection * 1.384615).rgb * 0.316216;
  sum += texture2D(tInput, vUv - uDirection * 1.384615).rgb * 0.316216;
  sum += texture2D(tInput, vUv + uDirection * 3.230769).rgb * 0.070270;
  sum += texture2D(tInput, vUv - uDirection * 3.230769).rgb * 0.070270;
  gl_FragColor = vec4(sum, 1.0);
}
`;

/**
 * Real-time planar reflection renderer.
 * Mirrors the active camera below the road plane, clips below-road geometry,
 * renders into a half-resolution HDR target, and generates a Gaussian-blurred
 * companion target so the road shader can interpolate blur smoothly by roughness
 * (mirror-sharp in puddles ~0.015, softly blurred on wet asphalt ~0.20, diffuse on dry ~0.85).
 */
export class PlanarReflection {
  public readonly uniforms: PlanarReflectionUniforms;

  private reflectionRT: THREE.WebGLRenderTarget;
  private blurHRT: THREE.WebGLRenderTarget;
  private blurVRT: THREE.WebGLRenderTarget;
  private blurMat: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;
  private resolutionScale: number;

  private reflectCam = new THREE.PerspectiveCamera();
  private frameCounter = 0;
  private hasRenderedOnce = false;
  private _camDir = new THREE.Vector3();
  private _lookTarget = new THREE.Vector3();
  private _refTarget = new THREE.Vector3();
  private _width = 1;
  private _height = 1;

  constructor(width: number, height: number, resolutionScale = 0.5) {
    this.resolutionScale = resolutionScale;
    const rw = Math.max(2, Math.floor(width * resolutionScale));
    const rh = Math.max(2, Math.floor(height * resolutionScale));
    this._width = width;
    this._height = height;

    const rtOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    };
    this.reflectionRT = new THREE.WebGLRenderTarget(rw, rh, rtOpts);

    const blurOpts: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.blurHRT = new THREE.WebGLRenderTarget(rw, rh, blurOpts);
    this.blurVRT = new THREE.WebGLRenderTarget(rw, rh, blurOpts);

    this.blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tInput: { value: this.reflectionRT.texture },
        uDirection: { value: new THREE.Vector2(1 / rw, 0) },
      },
      vertexShader: BLUR_VERTEX,
      fragmentShader: BLUR_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.blurMat);

    this.uniforms = {
      tReflSharp: { value: this.reflectionRT.texture },
      tReflBlur: { value: this.blurVRT.texture },
      uReflMatrix: { value: new THREE.Matrix4() },
      uReflStrength: { value: 0.92 },
      uReflEnabled: { value: 0.0 },
    };
  }

  public setStrength(strength: number): void {
    this.uniforms.uReflStrength.value = strength;
  }

  public setEnabled(enabled: boolean): void {
    this.uniforms.uReflEnabled.value = enabled ? 1.0 : 0.0;
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(2, Math.floor(width));
    const h = Math.max(2, Math.floor(height));
    if (w === this._width && h === this._height) return;
    this._width = w;
    this._height = h;

    const rw = Math.max(2, Math.floor(w * this.resolutionScale));
    const rh = Math.max(2, Math.floor(h * this.resolutionScale));
    this.reflectionRT.setSize(rw, rh);
    this.blurHRT.setSize(rw, rh);
    this.blurVRT.setSize(rw, rh);
  }

  public update(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    planeY: number,
    roadMesh: THREE.Mesh,
    sunDisc?: THREE.Object3D,
  ): void {
    if (this.uniforms.uReflEnabled.value < 0.5) return;
    // Render planar reflection every 2nd frame after first frame to double FPS on wet/night tracks
    if (this.hasRenderedOnce && (++this.frameCounter & 1) === 1) return;
    this.hasRenderedOnce = true;

    // 1. Mirror camera vertically across horizontal road plane y = planeY
    camera.updateMatrixWorld();
    camera.getWorldDirection(this._camDir);
    this._lookTarget.copy(camera.position).addScaledVector(this._camDir, 24);

    this.reflectCam.position.set(
      camera.position.x,
      2 * planeY - camera.position.y,
      camera.position.z,
    );
    this._refTarget.set(
      this._lookTarget.x,
      2 * planeY - this._lookTarget.y,
      this._lookTarget.z,
    );
    this.reflectCam.up.set(0, 1, 0);
    this.reflectCam.fov = camera.fov;
    this.reflectCam.aspect = camera.aspect;
    this.reflectCam.near = camera.near;
    this.reflectCam.far = camera.far;
    this.reflectCam.updateProjectionMatrix();
    this.reflectCam.lookAt(this._refTarget);
    this.reflectCam.updateMatrixWorld(true);

    // Keep sun disc aligned to mirrored camera view direction during reflection render
    let prevSunX = 0, prevSunY = 0, prevSunZ = 0;
    if (sunDisc && sunDisc.visible) {
      prevSunX = sunDisc.position.x;
      prevSunY = sunDisc.position.y;
      prevSunZ = sunDisc.position.z;
      sunDisc.position.set(
        prevSunX,
        Math.max(planeY + 120, prevSunY),
        prevSunZ,
      );
    }

    // Build texture projection matrix from mirrored camera
    this.uniforms.uReflMatrix.value
      .copy(BIAS_MATRIX)
      .multiply(this.reflectCam.projectionMatrix)
      .multiply(this.reflectCam.matrixWorldInverse);

    // 2. Save renderer state & hide road surface (avoid mutating renderer.clippingPlanes
    // which flips NUM_CLIPPING_PLANES and forces full-scene shader recompilation freezes!)
    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevAutoClear = renderer.autoClear;
    const prevRoadVisible = roadMesh.visible;

    roadMesh.visible = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.autoClear = true;

    renderer.setRenderTarget(this.reflectionRT);
    renderer.clear(true, true, false);
    renderer.render(scene, this.reflectCam);

    // Restore scene state before blur
    roadMesh.visible = prevRoadVisible;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    if (sunDisc && sunDisc.visible) {
      sunDisc.position.set(prevSunX, prevSunY, prevSunZ);
    }

    // 3. Separable Gaussian blur pass for glossy/wet asphalt roughness interpolation
    const rw = this.blurHRT.width;
    const rh = this.blurHRT.height;
    const blurScale = 2.2;

    this.blurMat.uniforms.tInput.value = this.reflectionRT.texture;
    this.blurMat.uniforms.uDirection.value.set(blurScale / rw, 0);
    renderer.setRenderTarget(this.blurHRT);
    this.fsQuad.render(renderer);

    this.blurMat.uniforms.tInput.value = this.blurHRT.texture;
    this.blurMat.uniforms.uDirection.value.set(0, blurScale / rh);
    renderer.setRenderTarget(this.blurVRT);
    this.fsQuad.render(renderer);

    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);
  }

  public dispose(): void {
    this.reflectionRT.dispose();
    this.blurHRT.dispose();
    this.blurVRT.dispose();
    this.blurMat.dispose();
  }
}
