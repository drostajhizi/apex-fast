import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { CarSpec, IndicatorMode, PaintFinish, RimStyle, SpoilerStyle } from './types';
import { BuiltCar } from './carModel';
import { createContactShadowTexture } from './textures';

// Verified HTTPS-only, HTTP/2, CORS-enabled (Access-Control-Allow-Origin: *) CDN assets
const FERRARI_GLB_URL = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/models/gltf/ferrari.glb';
const FERRARI_AO_URL = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/models/gltf/ferrari_ao.png';
const DRACO_DECODER_HTTPS_URL = 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/';

let cachedSceneTemplate: THREE.Group | null = null;
let cachedAoTex: THREE.Texture | null = null;
let loadPromise: Promise<boolean> | null = null;
let dracoInstance: DRACOLoader | null = null;

export function hasLoadedGltfCar(): boolean {
  return cachedSceneTemplate !== null;
}

/**
 * Preloads the high-detail HTTPS supercar GLB + baked AO shadow texture once.
 * Enforces HTTPS exclusively and resolves gracefully (false) on timeout/offline
 * so the game falls back cleanly to procedural supercars without ever freezing.
 */
export function preloadHttpsSupercarAssets(timeoutMs = 6500): Promise<boolean> {
  if (cachedSceneTemplate) return Promise.resolve(true);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(ok);
    };

    const timer = window.setTimeout(() => {
      finish(false);
    }, timeoutMs);

    try {
      const draco = new DRACOLoader();
      draco.setDecoderPath(DRACO_DECODER_HTTPS_URL);
      draco.setDecoderConfig({ type: 'wasm' });
      dracoInstance = draco;

      const gltfLoader = new GLTFLoader();
      gltfLoader.setDRACOLoader(draco);
      gltfLoader.setCrossOrigin('anonymous');

      const texLoader = new THREE.TextureLoader();
      texLoader.setCrossOrigin('anonymous');

      const glbDone = new Promise<THREE.Group | null>((res) => {
        gltfLoader.load(
          FERRARI_GLB_URL,
          (gltf) => res(gltf.scene),
          undefined,
          () => res(null),
        );
      });

      const aoDone = new Promise<THREE.Texture | null>((res) => {
        texLoader.load(
          FERRARI_AO_URL,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.needsUpdate = true;
            res(tex);
          },
          undefined,
          () => res(null),
        );
      });

      Promise.all([glbDone, aoDone]).then(([scene, ao]) => {
        if (!scene) {
          finish(false);
          return;
        }
        // Freeze shared template transforms & keep textures pinned
        scene.updateMatrixWorld(true);
        cachedSceneTemplate = scene;
        if (ao) cachedAoTex = ao;
        finish(true);
      });
    } catch {
      finish(false);
    }
  });

  return loadPromise;
}

export function disposeGltfLoaderCache(): void {
  dracoInstance?.dispose();
  dracoInstance = null;
}

const sharedFallbackShadowTex = createContactShadowTexture();

/**
 * Instantiates a playable, fully customizable high-detail supercar from the
 * cached HTTPS GLB model, implementing the full BuiltCar contract (+Z forward).
 */
export function buildGltfSupercar(
  spec: CarSpec,
  paintHex: string,
  accentHex: string,
  isPlayer: boolean,
  isNight: boolean,
): BuiltCar {
  const template = cachedSceneTemplate!;
  const group = new THREE.Group();
  const bodyTilt = new THREE.Group();
  group.add(bodyTilt);

  const disposables: Array<{ dispose: () => void }> = [];
  const envMaterials: Array<THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial> = [];
  const paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  const wheelMeshes: THREE.Object3D[] = [];
  const frontWheelPivots: THREE.Object3D[] = [];
  const brakeDiscMats: THREE.MeshStandardMaterial[] = [];

  // Shared physical automotive materials for crisp showroom reflections
  const basePaintColor = new THREE.Color(paintHex);
  const scorchColor = new THREE.Color('#1c1917');
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: basePaintColor.clone(),
    metalness: spec.bodyStyle === 'hyper' ? 0.92 : 0.78,
    roughness: spec.bodyStyle === 'hyper' ? 0.16 : 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.45,
  });
  paintMaterials.push(paintMat);
  envMaterials.push(paintMat);
  disposables.push(paintMat);

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#141c28'),
    metalness: 0.15,
    roughness: 0.06,
    transparent: true,
    opacity: 0.56,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.65,
  });
  envMaterials.push(glassMat);
  disposables.push(glassMat);

  const rimColor =
    spec.id === 'valkyrie' ? '#cbd5e1' : spec.id === 'hyperion' ? '#64748b' : '#e2e8f0';
  const rimMat = new THREE.MeshStandardMaterial({
    color: rimColor,
    metalness: 0.92,
    roughness: 0.20,
    envMapIntensity: 1.4,
  });
  envMaterials.push(rimMat);
  disposables.push(rimMat);

  const caliperMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    metalness: 0.55,
    roughness: 0.32,
  });
  disposables.push(caliperMat);

  const carbonMat = new THREE.MeshStandardMaterial({
    color: '#17191f',
    metalness: 0.28,
    roughness: 0.42,
    envMapIntensity: 0.95,
  });
  envMaterials.push(carbonMat);
  disposables.push(carbonMat);

  const brakeDiscMat = new THREE.MeshStandardMaterial({
    color: '#6b7280',
    metalness: 0.88,
    roughness: 0.34,
    emissive: '#ff3b00',
    emissiveIntensity: 0,
  });
  brakeDiscMats.push(brakeDiscMat);
  disposables.push(brakeDiscMat);

  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: isNight ? '#eef6ff' : '#fff8e7',
    emissiveIntensity: isNight ? 5.2 : 1.4,
    roughness: 0.12,
  });
  disposables.push(headlightMat);

  const tailBarMat = new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#dc2626',
    emissiveIntensity: isNight ? 2.4 : 1.25,
    roughness: 0.16,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: '#7f1d1d',
    emissive: '#b91c1c',
    emissiveIntensity: isNight ? 1.8 : 0.95,
    roughness: 0.15,
  });
  disposables.push(tailBarMat, brakeLightMat);

  const reverseLightMat = new THREE.MeshBasicMaterial({ color: '#1e293b' });
  const leftIndMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
  const rightIndMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
  disposables.push(reverseLightMat, leftIndMat, rightIndMat);

  // Clone template hierarchy (shares underlying BufferGeometries & textures -> zero extra RAM!)
  const modelRoot = template.clone(true);
  // Rotate so GLB nose (-Z) aligns strictly with engine forward (+Z)
  modelRoot.rotation.y = Math.PI;

  // Distinct proportions per car model so garage feels genuinely varied
  const scaleX = spec.id === 'hyperion' ? 1.07 : spec.id === 'valkyrie' ? 1.03 : 1.0;
  const scaleY = spec.id === 'hyperion' ? 0.95 : spec.id === 'valkyrie' ? 0.98 : 1.0;
  const scaleZ = spec.id === 'hyperion' ? 1.05 : spec.id === 'valkyrie' ? 1.02 : 1.0;
  modelRoot.scale.set(scaleX, scaleY, scaleZ);

  bodyTilt.add(modelRoot);
  bodyTilt.updateMatrixWorld(true);

  const isSoftwareShadows = isPlayer;
  modelRoot.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    mesh.castShadow = isSoftwareShadows;
    mesh.receiveShadow = true;

    const name = (mesh.name || '').toLowerCase();
    const matName = Array.isArray(mesh.material)
      ? ''
      : ((mesh.material as THREE.Material)?.name || '').toLowerCase();

    if (name === 'body' || matName === 'body_color') {
      mesh.material = paintMat;
    } else if (name === 'glass' || matName === 'glass_gray') {
      mesh.material = glassMat;
    } else if (name.startsWith('rim_') || name === 'wheel' || name === 'centre') {
      mesh.material = rimMat;
    } else if (name === 'brakes' || name === 'brake') {
      mesh.material = caliperMat;
    } else if (name.includes('carbon') || matName === 'carbon_fiber') {
      mesh.material = carbonMat;
    } else if (name === 'lights_red' || matName === 'taillight_glass') {
      mesh.material = brakeLightMat;
    } else if (name === 'lights' || name === 'leds') {
      mesh.material = headlightMat;
    } else if (matName === 'metal_chrome' || matName === 'metal_gray') {
      const m = mesh.material as THREE.MeshStandardMaterial;
      if (m && 'envMapIntensity' in m) {
        envMaterials.push(m);
      }
    }
  });

  // Extract wheels into zero-rotation steering pivots (+Y) & spin groups (+X)
  const wheelConfigs: Array<{ name: string; front: boolean; side: number }> = [
    { name: 'wheel_fl', front: true, side: -1 },
    { name: 'wheel_fr', front: true, side: 1 },
    { name: 'wheel_rl', front: false, side: -1 },
    { name: 'wheel_rr', front: false, side: 1 },
  ];
  const baseWheelPos: Array<{ pivot: THREE.Group; baseX: number; side: number; front: boolean }> = [];

  for (const wc of wheelConfigs) {
    const node = modelRoot.getObjectByName(wc.name);
    if (!node) continue;
    const worldPos = new THREE.Vector3();
    node.getWorldPosition(worldPos);
    bodyTilt.worldToLocal(worldPos);

    const steerPivot = new THREE.Group();
    steerPivot.position.copy(worldPos);
    bodyTilt.add(steerPivot);

    const spinGroup = new THREE.Group();
    steerPivot.add(spinGroup);

    // Detach brake caliper from spinning wheel so it stays upright
    const brakeNode = node.getObjectByName('brake');
    if (brakeNode) {
      steerPivot.attach(brakeNode);
    }

    spinGroup.attach(node);
    wheelMeshes.push(spinGroup);
    if (wc.front) {
      frontWheelPivots.push(steerPivot);
    }
    baseWheelPos.push({ pivot: steerPivot, baseX: worldPos.x, side: wc.side, front: wc.front });
  }

  // Wrap interior steering wheel cleanly for cockpit cam rotation
  const swNode = modelRoot.getObjectByName('steering_wheel');
  const steeringWheel = new THREE.Group();
  if (swNode) {
    const swPos = new THREE.Vector3();
    swNode.getWorldPosition(swPos);
    bodyTilt.worldToLocal(swPos);
    steeringWheel.position.copy(swPos);
    bodyTilt.add(steeringWheel);
    steeringWheel.attach(swNode);
  }

  // --- Aero Rear Wing & Ducktail Variants (customizable per CarSpec + Garage Tuning!) ---
  const aeroGroup = new THREE.Group();
  const wingBladeGeo = new THREE.BoxGeometry(1.78 * scaleX, 0.055, 0.30);
  const wingBlade = new THREE.Mesh(wingBladeGeo, carbonMat);
  wingBlade.position.set(0, 1.13 * scaleY, -2.02 * scaleZ);
  wingBlade.rotation.x = 0.09;
  const strutGeo = new THREE.BoxGeometry(0.05, 0.28, 0.16);
  for (const sx of [-0.46, 0.46]) {
    const st = new THREE.Mesh(strutGeo, carbonMat);
    st.position.set(sx * scaleX, 0.99 * scaleY, -1.96 * scaleZ);
    aeroGroup.add(st);
  }
  const endplateGeo = new THREE.BoxGeometry(0.04, 0.22, 0.38);
  for (const sx of [-0.90, 0.90]) {
    const ep = new THREE.Mesh(endplateGeo, paintMat);
    ep.position.set(sx * scaleX, 1.13 * scaleY, -2.02 * scaleZ);
    aeroGroup.add(ep);
  }
  aeroGroup.add(wingBlade);
  bodyTilt.add(aeroGroup);

  const ducktailGeo = new THREE.BoxGeometry(1.42 * scaleX, 0.075, 0.18);
  const ducktail = new THREE.Mesh(ducktailGeo, carbonMat);
  ducktail.position.set(0, 0.93 * scaleY, -2.04 * scaleZ);
  ducktail.rotation.x = -0.35;
  bodyTilt.add(ducktail);

  const defaultSpoiler: SpoilerStyle = spec.id === 'stradale' ? 'ducktail' : 'gt';
  aeroGroup.visible = defaultSpoiler === 'gt';
  ducktail.visible = defaultSpoiler === 'ducktail';
  disposables.push(wingBladeGeo, strutGeo, endplateGeo, ducktailGeo);

  // Subtle glowing rear light bar + reverse/indicator accents
  const rearBarGeo = new THREE.BoxGeometry(1.36 * scaleX, 0.04, 0.04);
  const rearBar = new THREE.Mesh(rearBarGeo, tailBarMat);
  rearBar.position.set(0, 0.78 * scaleY, -2.23 * scaleZ);
  bodyTilt.add(rearBar);

  const revGeo = new THREE.BoxGeometry(0.18, 0.045, 0.03);
  const revMesh = new THREE.Mesh(revGeo, reverseLightMat);
  revMesh.position.set(0, 0.42 * scaleY, -2.24 * scaleZ);
  bodyTilt.add(revMesh);

  const indGeo = new THREE.BoxGeometry(0.14, 0.035, 0.03);
  const indL = new THREE.Mesh(indGeo, leftIndMat);
  indL.position.set(-0.76 * scaleX, 0.78 * scaleY, -2.22 * scaleZ);
  const indR = new THREE.Mesh(indGeo, rightIndMat);
  indR.position.set(0.76 * scaleX, 0.78 * scaleY, -2.22 * scaleZ);
  bodyTilt.add(indL, indR);
  disposables.push(rearBarGeo, revGeo, indGeo);

  // Rear license plate (dynamic canvas texture)
  const plateCanvas = document.createElement('canvas');
  plateCanvas.width = 256;
  plateCanvas.height = 64;
  const pCtx = plateCanvas.getContext('2d')!;
  const plateTex = new THREE.CanvasTexture(plateCanvas);
  plateTex.colorSpace = THREE.SRGBColorSpace;
  const drawPlate = (text: string) => {
    pCtx.fillStyle = '#0f172a';
    pCtx.fillRect(0, 0, 256, 64);
    pCtx.strokeStyle = '#38bdf8';
    pCtx.lineWidth = 4;
    pCtx.strokeRect(3, 3, 250, 58);
    pCtx.fillStyle = '#f8fafc';
    pCtx.font = 'bold 34px sans-serif';
    pCtx.textAlign = 'center';
    pCtx.textBaseline = 'middle';
    pCtx.fillText((text || 'APEX 01').toUpperCase().slice(0, 9), 128, 34);
    plateTex.needsUpdate = true;
  };
  drawPlate('APEX 01');
  const plateGeo = new THREE.PlaneGeometry(0.52, 0.13);
  const plateMat = new THREE.MeshBasicMaterial({ map: plateTex });
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.rotation.y = Math.PI;
  plateMesh.position.set(0, 0.56 * scaleY, -2.26 * scaleZ);
  bodyTilt.add(plateMesh);
  disposables.push(plateTex, plateGeo, plateMat);

  // Twin/Quad NOS exhaust plasma cones
  const flameCones: THREE.Mesh[] = [];
  const flameMats: THREE.ShaderMaterial[] = [];
  const flameGeo = new THREE.ConeGeometry(0.11, 1.35, 12, 1, true);
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.68);
  disposables.push(flameGeo);

  const exhaustXs = spec.bodyStyle === 'hyper' ? [-0.30, -0.14, 0.14, 0.30] : [-0.26, 0.26];
  for (const ex of exhaustXs) {
    const fm = new THREE.ShaderMaterial({
      uniforms: {
        uCoreColor: { value: new THREE.Color(8.2, 9.8, 12.8) },
        uEdgeColor: { value: new THREE.Color(0.32, 3.1, 8.8) },
        uIntensity: { value: 0.0 },
        uTime: { value: 0.0 },
      },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 uCoreColor; uniform vec3 uEdgeColor; uniform float uIntensity; uniform float uTime;
        varying vec2 vUv;
        void main() {
          float fade = smoothstep(0.0, 0.78, vUv.y);
          float pulse = 0.85 + 0.15 * sin(uTime * 38.0 + vUv.y * 14.0);
          vec3 col = mix(uEdgeColor, uCoreColor, fade * fade) * pulse;
          gl_FragColor = vec4(col, fade * clamp(uIntensity, 0.0, 1.0));
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const cone = new THREE.Mesh(flameGeo, fm);
    cone.position.set(ex * scaleX, 0.34 * scaleY, -2.26 * scaleZ);
    cone.visible = false;
    bodyTilt.add(cone);
    flameCones.push(cone);
    flameMats.push(fm);
    disposables.push(fm);
  }

  // Grounded contact shadow using baked Ferrari AO map (or procedural fallback)
  const shadowGeo = new THREE.PlaneGeometry(3.0 * scaleX, 5.4 * scaleZ);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: cachedAoTex ?? sharedFallbackShadowTex,
    transparent: true,
    opacity: cachedAoTex ? 0.88 : 0.82,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.position.y = 0.018;
  group.add(shadowPlane);
  disposables.push(shadowGeo, shadowMat);

  // Neon underglow plane
  const glowGeo = new THREE.PlaneGeometry(2.3 * scaleX, 4.6 * scaleZ);
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = new THREE.MeshBasicMaterial({
    color: '#06b6d4',
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const underglowMesh = new THREE.Mesh(glowGeo, glowMat);
  underglowMesh.position.y = 0.03;
  underglowMesh.visible = false;
  group.add(underglowMesh);
  disposables.push(glowGeo, glowMat);

  // Energy Shield Dome
  const shieldGeo = new THREE.SphereGeometry(2.85, 22, 16);
  shieldGeo.scale(0.86, 0.56, 1.05);
  const shieldMat = new THREE.MeshBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    wireframe: true,
  });
  const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  shieldMesh.position.y = 0.72;
  shieldMesh.visible = false;
  bodyTilt.add(shieldMesh);
  disposables.push(shieldGeo, shieldMat);

  // Shockwave Ring
  const shockGeo = new THREE.RingGeometry(2.2, 2.8, 32);
  shockGeo.rotateX(-Math.PI / 2);
  const shockMat = new THREE.MeshBasicMaterial({
    color: '#ff2ec4',
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const shockRingMesh = new THREE.Mesh(shockGeo, shockMat);
  shockRingMesh.position.y = 0.28;
  shockRingMesh.visible = false;
  group.add(shockRingMesh);
  disposables.push(shockGeo, shockMat);

  // Night headlights (player only to keep GPU light count low!)
  const headlightSpots: THREE.SpotLight[] = [];
  if (isPlayer && isNight) {
    for (const sx of [-0.62, 0.62]) {
      const spot = new THREE.SpotLight('#eef6ff', 38, 65, Math.PI / 5.2, 0.55, 1.6);
      spot.position.set(sx, 0.68, 2.05);
      spot.target.position.set(sx * 0.6, 0.0, 26);
      bodyTilt.add(spot, spot.target);
      headlightSpots.push(spot);
    }
  }

  let ghostModeActive = false;
  let lastDamageNorm = 0;

  return {
    group,
    bodyTilt,
    paintMaterials,
    brakeLightMat,
    tailBarMat,
    headlightSpots,
    underglowMesh,
    wheelMeshes,
    frontWheelPivots,
    steeringWheel,
    flameCones,
    brakeDiscMats,
    envMaterials,
    setPaint: (hex: string, metalness?: number, roughness?: number) => {
      basePaintColor.set(hex);
      paintMat.color.copy(basePaintColor).lerp(scorchColor, lastDamageNorm * 0.62);
      if (metalness !== undefined) paintMat.metalness = metalness;
      if (roughness !== undefined) paintMat.roughness = roughness;
    },
    setPaintFinish: (finish: PaintFinish) => {
      if (finish === 'matte') {
        paintMat.metalness = 0.25;
        paintMat.roughness = 0.58;
        paintMat.clearcoat = 0.08;
      } else if (finish === 'pearlescent') {
        paintMat.metalness = 0.88;
        paintMat.roughness = 0.14;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.025;
      } else if (finish === 'gloss') {
        paintMat.metalness = 0.35;
        paintMat.roughness = 0.12;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.02;
      } else {
        paintMat.metalness = 0.82;
        paintMat.roughness = 0.18;
        paintMat.clearcoat = 1.0;
        paintMat.clearcoatRoughness = 0.04;
      }
    },
    setStance: (rideHeight: number, camberDeg: number, wheelOffset: number) => {
      const rh = Math.max(-0.08, Math.min(0.06, rideHeight));
      const off = Math.max(0, Math.min(0.08, wheelOffset));
      const camb = (Math.max(0, Math.min(10, camberDeg)) * Math.PI) / 180;
      modelRoot.position.y = rh;
      for (const wp of baseWheelPos) {
        wp.pivot.position.x = wp.baseX + wp.side * off;
        wp.pivot.rotation.z = -wp.side * camb * (wp.front ? 0.8 : 1.0);
      }
    },
    setAeroAndRim: (spoiler: SpoilerStyle, rim: RimStyle) => {
      aeroGroup.visible = spoiler === 'gt';
      ducktail.visible = spoiler === 'ducktail';
      if (rim === 'turbofan') {
        rimMat.color.set('#1e293b');
        rimMat.roughness = 0.28;
      } else if (rim === 'mesh') {
        rimMat.color.set('#d4a76a');
        rimMat.roughness = 0.22;
      } else {
        rimMat.color.set(rimColor);
        rimMat.roughness = 0.18;
      }
    },
    setPlateText: (text: string) => drawPlate(text),
    setReversing: (active: boolean) => {
      reverseLightMat.color.set(active ? '#f8fafc' : '#1e293b');
    },
    setIndicators: (mode: IndicatorMode, blinkOn: boolean) => {
      const lOn = blinkOn && (mode === 'left' || mode === 'hazard');
      const rOn = blinkOn && (mode === 'right' || mode === 'hazard');
      leftIndMat.color.set(lOn ? '#fbbf24' : '#451a03');
      rightIndMat.color.set(rOn ? '#fbbf24' : '#451a03');
    },
    setUnderglow: (enabled: boolean, colorHex = '#06b6d4') => {
      underglowMesh.visible = enabled;
      glowMat.color.set(colorHex);
      glowMat.opacity = enabled ? 0.55 : 0;
    },
    setBraking: (active: boolean) => {
      brakeLightMat.color.set(active ? '#ff4444' : '#7f1d1d');
      brakeLightMat.emissive.set(active ? '#ff2424' : '#b91c1c');
      brakeLightMat.emissiveIntensity = active ? 6.0 : (isNight ? 1.8 : 0.95);
      tailBarMat.color.set(active ? '#ff3333' : '#991b1b');
      tailBarMat.emissive.set(active ? '#ff1f1f' : '#dc2626');
      tailBarMat.emissiveIntensity = active ? 5.2 : (isNight ? 2.4 : 1.25);
    },
    setBrakeTemp: (norm: number) => {
      const heat = Math.max(0, (Math.max(0, Math.min(1, norm)) - 0.18) / 0.82);
      brakeDiscMat.emissive.setRGB(1.0, 0.10 + heat * 0.34, heat * 0.04);
      brakeDiscMat.emissiveIntensity = heat * heat * 5.0;
    },
    setFlameIntensity: (intensity: number, isBoostPad = false) => {
      const clamped = Math.max(0, Math.min(1.5, intensity));
      const vis = clamped > 0.05;
      const nowSec = performance.now() * 0.001;
      for (let i = 0; i < flameCones.length; i++) {
        const f = flameCones[i];
        const m = flameMats[i];
        f.visible = vis;
        if (!vis) continue;
        if (isBoostPad) {
          m.uniforms.uCoreColor.value.setRGB(11.5, 8.6, 3.8);
          m.uniforms.uEdgeColor.value.setRGB(7.2, 2.2, 0.22);
        } else if (clamped < 0.55) {
          m.uniforms.uCoreColor.value.setRGB(8.2, 5.4, 2.2);
          m.uniforms.uEdgeColor.value.setRGB(4.6, 1.5, 0.35);
        } else {
          m.uniforms.uCoreColor.value.setRGB(8.2, 9.8, 12.8);
          m.uniforms.uEdgeColor.value.setRGB(0.32, 3.1, 8.8);
        }
        m.uniforms.uIntensity.value = clamped;
        m.uniforms.uTime.value = nowSec;
        const j = 0.86 + Math.random() * 0.28;
        f.scale.set(0.85 + clamped * 0.3, 0.85 + clamped * 0.3, clamped * j);
      }
    },
    setShieldActive: (active: boolean, time = 0) => {
      shieldMesh.visible = active;
      if (active) {
        shieldMat.opacity = 0.24 + Math.sin(time * 8) * 0.08;
        shieldMesh.rotation.y = time * 1.4;
      }
    },
    setShockwaveActive: (active: boolean, time = 0) => {
      shockRingMesh.visible = active;
      if (active) {
        const p = 1.0 + Math.sin(time * 22.0) * 0.16;
        shockRingMesh.scale.set(p, 1, p);
      }
    },
    setGhostMode: (active: boolean) => {
      if (ghostModeActive === active) return;
      ghostModeActive = active;
      paintMat.transparent = active;
      paintMat.opacity = active ? 0.38 : 1.0;
      paintMat.depthWrite = !active;
    },
    setDamageState: (damageNorm: number) => {
      const d = Math.max(0, Math.min(1, damageNorm));
      lastDamageNorm = d;
      paintMat.color.copy(basePaintColor).lerp(scorchColor, d * 0.62);
      if (!ghostModeActive) {
        paintMat.emissive.set(d > 0.65 ? '#ff4d00' : '#000000');
        paintMat.emissiveIntensity = d > 0.65 ? (d - 0.65) * 1.4 : 0;
      }
      bodyTilt.position.y = -d * 0.04;
    },
    setGroundShadowHeight: (heightAboveGround: number) => {
      const h = Math.max(0, heightAboveGround);
      const scale = 1 + h * 0.15;
      const fade = Math.max(0.16, 1 - h * 0.13);
      shadowPlane.position.y = -h + 0.018;
      shadowPlane.scale.set(scale, 1, scale);
      shadowMat.opacity = (cachedAoTex ? 0.88 : 0.82) * fade;
    },
    flashCannons: () => {},
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
