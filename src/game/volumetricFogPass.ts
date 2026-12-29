import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

export interface VolumetricFogParams {
  fogColor: string;
  sunColor: string;
  sunDirection: [number, number, number];
  density: number;
  heightFalloff: number;
  rayIntensity: number;
  isNight: boolean;
}

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform mat4 uInverseProjection;
uniform mat4 uCameraWorldMatrix;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec2 uSunScreenUv;
uniform float uSunFacing;
uniform vec3 uFogColor;
uniform vec3 uSunColor;
uniform float uGroundY;
uniform float uDensity;
uniform float uHeightFalloff;
uniform float uRayIntensity;
uniform float uIsNight;
uniform vec3 uCarPos;
uniform vec3 uCarFwd;
uniform float uHeadlightsOn;

varying vec2 vUv;

float interleavedGradientNoise(vec2 px) {
  return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
}

// Henyey-Greenstein anisotropic volumetric phase scattering
float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

vec3 getViewPos(vec2 uv, float depth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 vp = uInverseProjection * ndc;
  return vp.xyz / vp.w;
}

void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  float depth = texture2D(tDepth, vUv).x;

  vec3 viewPos = getViewPos(vUv, depth);
  vec3 worldPos = (uCameraWorldMatrix * vec4(viewPos, 1.0)).xyz;
  vec3 toFrag = worldPos - uCameraPos;
  float dist = length(toFrag);
  vec3 rayDir = toFrag / max(dist, 0.0001);

  float sunCos = max(dot(rayDir, uSunDir), 0.0);
  // Dual-lobe Henyey-Greenstein Mie scattering around the golden-hour 11-deg sun
  float miePhaseBroad = hgPhase(sunCos, 0.58) * 1.45;
  float miePhaseTight = hgPhase(sunCos, 0.86) * (uIsNight > 0.5 ? 0.14 : 0.42);
  float mieMix = clamp(miePhaseBroad * 0.42 + miePhaseTight * 0.35, 0.0, 1.0);
  vec3 scatterColor = mix(uFogColor, uSunColor, mieMix);

  // Bruneton-inspired ozone & Rayleigh horizon tint on sky/grazing angles
  float zenith = clamp(rayDir.y, 0.0, 1.0);
  vec3 ozoneTwilight = uIsNight > 0.5 ? vec3(0.05, 0.10, 0.22) : vec3(0.32, 0.22, 0.42);
  float ozoneBand = exp(-abs(zenith - 0.10) * 14.0) * (uIsNight > 0.5 ? 0.22 : 0.35);
  scatterColor = mix(scatterColor, ozoneTwilight, ozoneBand * (1.0 - sunCos * 0.65));

  if (uIsNight < 0.5) {
    // Keep warm sun scatter tight near the solar disc & distant mist instead of washing out the whole screen
    scatterColor += uSunColor * (pow(sunCos, 42.0) * 0.24 + pow(sunCos, 160.0) * 0.72);
  }

  // --- 1. Distant Valley-Only Exponential Height Fog (keeps foreground crisp & high-contrast!) ---
  float fogAmount = 0.0;
  bool isSky = depth >= 0.9999;

  if (!isSky) {
    float h0 = uCameraPos.y - uGroundY;
    float dy = worldPos.y - uCameraPos.y;
    float k = uHeightFalloff;

    float kh0 = clamp(h0 * k, -1.2, 18.0);
    float kdy = clamp(dy * k, -14.0, 18.0);
    float integral;
    if (abs(kdy) < 0.001) {
      integral = dist * exp(-kh0);
    } else {
      integral = dist * exp(-kh0) * (1.0 - exp(-kdy)) / kdy;
    }
    // Zero fog inside 160m so road lanes, traffic cars, barriers, and corners stay razor-sharp!
    float nearMask = smoothstep(160.0, 440.0, dist);
    fogAmount = (1.0 - exp(-uDensity * integral)) * nearMask;
    fogAmount = clamp(fogAmount, 0.0, 0.22);
  } else {
    // Subtle atmospheric horizon band without washing out sky clarity
    float horizonBand = pow(1.0 - clamp(abs(rayDir.y), 0.0, 1.0), 13.0);
    fogAmount = horizonBand * (uIsNight > 0.5 ? 0.11 : 0.13);
  }

  vec3 color = mix(base.rgb, scatterColor, fogAmount);

  // --- 2. Froxel-like Headlight Volumetric Cone in Night/Mist ---
  if (uHeadlightsOn > 0.5 && !isSky) {
    vec3 toSample = worldPos - uCarPos;
    float ahead = dot(toSample, uCarFwd);
    if (ahead > 1.5 && ahead < 46.0) {
      vec3 beamCenter = uCarPos + uCarFwd * ahead;
      float radial = length(worldPos - beamCenter);
      float coneRadius = 1.6 + ahead * 0.26;
      float inBeam = smoothstep(coneRadius, coneRadius * 0.25, radial) * exp(-ahead * 0.055);
      float groundBoost = exp(-max(0.0, worldPos.y - uGroundY) * 0.28);
      color += vec3(0.86, 0.93, 1.0) * inBeam * groundBoost * 0.075;
    }
  }

  // --- 3. Subtle Screen-Space Crepuscular God Rays (never wash out foreground!) ---
  if (uRayIntensity > 0.001 && uSunFacing > 0.01) {
    vec2 toSun = uSunScreenUv - vUv;
    float sunDist = length(toSun);
    float maxSpan = min(sunDist, 0.72);
    vec2 rayStep = (toSun / max(sunDist, 0.0001)) * (maxSpan / 16.0);

    float jitter = interleavedGradientNoise(gl_FragCoord.xy);
    vec2 sUv = vUv + rayStep * jitter;

    float illumination = 0.0;
    float decay = 1.0;
    for (int i = 0; i < 16; i++) {
      if (sUv.x >= 0.0 && sUv.x <= 1.0 && sUv.y >= 0.0 && sUv.y <= 1.0) {
        float sd = texture2D(tDepth, sUv).x;
        float skyOpen = smoothstep(0.9965, 0.9996, sd);
        illumination += skyOpen * decay;
      }
      sUv += rayStep;
      decay *= 0.90;
    }
    illumination /= 16.0;

    float shaftMask = pow(sunCos, 4.0) * (isSky ? 0.35 : 0.65);
    float rayWeight = illumination * shaftMask * uSunFacing * uRayIntensity;
    color += uSunColor * rayWeight * 0.14;
  }

  gl_FragColor = vec4(color, base.a);
}
`;

/**
 * Bruneton-inspired atmospheric scattering, Henyey-Greenstein Mie height fog,
 * headlight volumetric cones, and crepuscular god rays pass.
 */
export class VolumetricFogPass extends Pass {
  private camera: THREE.PerspectiveCamera;
  private material: THREE.ShaderMaterial;
  private fsQuad: FullScreenQuad;
  private sunDirection = new THREE.Vector3(0.5960, 0.1908, 0.7802).normalize();
  private _sunWorldPos = new THREE.Vector3();
  private _camForward = new THREE.Vector3();
  private _sunScreenNdc = new THREE.Vector3();
  private groundY = 0;

  constructor(camera: THREE.PerspectiveCamera, depthTexture: THREE.DepthTexture) {
    super();
    this.camera = camera;
    this.needsSwap = true;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: depthTexture },
        uInverseProjection: { value: new THREE.Matrix4() },
        uCameraWorldMatrix: { value: new THREE.Matrix4() },
        uCameraPos: { value: new THREE.Vector3() },
        uSunDir: { value: this.sunDirection.clone() },
        uSunScreenUv: { value: new THREE.Vector2(0.5, 0.6) },
        uSunFacing: { value: 1.0 },
        uFogColor: { value: new THREE.Color('#c8b6a2') },
        uSunColor: { value: new THREE.Color('#ffd49b') },
        uGroundY: { value: 0.0 },
        uDensity: { value: 0.0046 },
        uHeightFalloff: { value: 0.048 },
        uRayIntensity: { value: 0.55 },
        uIsNight: { value: 0.0 },
        uCarPos: { value: new THREE.Vector3() },
        uCarFwd: { value: new THREE.Vector3(0, 0, 1) },
        uHeadlightsOn: { value: 0.0 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
    });

    this.fsQuad = new FullScreenQuad(this.material);
  }

  public setDepthTexture(depthTexture: THREE.DepthTexture): void {
    this.material.uniforms.tDepth.value = depthTexture;
  }

  public setParams(params: VolumetricFogParams): void {
    this.sunDirection.set(
      params.sunDirection[0],
      params.sunDirection[1],
      params.sunDirection[2],
    ).normalize();
    this.material.uniforms.uSunDir.value.copy(this.sunDirection);
    this.material.uniforms.uFogColor.value.set(params.fogColor);
    this.material.uniforms.uSunColor.value.set(params.sunColor);
    this.material.uniforms.uDensity.value = params.density;
    this.material.uniforms.uHeightFalloff.value = params.heightFalloff;
    this.material.uniforms.uRayIntensity.value = params.rayIntensity;
    this.material.uniforms.uIsNight.value = params.isNight ? 1.0 : 0.0;
  }

  public setGroundY(y: number): void {
    this.groundY = y;
  }

  public setCarHeadlights(x: number, y: number, z: number, fx: number, fz: number, enabled: boolean): void {
    this.material.uniforms.uCarPos.value.set(x, y + 0.55, z);
    this.material.uniforms.uCarFwd.value.set(fx, 0, fz).normalize();
    this.material.uniforms.uHeadlightsOn.value = enabled ? 1.0 : 0.0;
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this._camForward);

    this._sunWorldPos.copy(this.camera.position).addScaledVector(this.sunDirection, 950);
    this._sunScreenNdc.copy(this._sunWorldPos).project(this.camera);

    const sunFacingDot = this._camForward.dot(this.sunDirection);
    const sunFacing = THREE.MathUtils.smoothstep(sunFacingDot, -0.05, 0.35);

    this.material.uniforms.tDiffuse.value = readBuffer.texture;
    this.material.uniforms.uInverseProjection.value.copy(this.camera.projectionMatrixInverse);
    this.material.uniforms.uCameraWorldMatrix.value.copy(this.camera.matrixWorld);
    this.material.uniforms.uCameraPos.value.copy(this.camera.position);
    this.material.uniforms.uSunScreenUv.value.set(
      this._sunScreenNdc.x * 0.5 + 0.5,
      this._sunScreenNdc.y * 0.5 + 0.5,
    );
    this.material.uniforms.uSunFacing.value = sunFacing;
    this.material.uniforms.uGroundY.value = this.groundY;

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
    renderer.setRenderTarget(prevTarget);
  }

  public override dispose(): void {
    this.material.dispose();
    // Do not dispose this.fsQuad — Pass.js shares one module-level triangle geometry
  }
}
