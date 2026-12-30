import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ScreenSpaceAOPass } from './ssaoPass';
import { VolumetricFogPass } from './volumetricFogPass';
import { MotionBlurPass } from './motionBlurPass';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AgXOutputPass } from './agxOutputPass';
import { PlanarReflection } from './planarReflection';
import { SimState, stepVehicle500Hz } from './vehiclePhysics';
import {
  AiPersonality,
  BestRecords,
  CameraMode,
  CAR_SPECS,
  CarId,
  CarSpec,
  CarTuning,
  DEFAULT_TUNING,
  DIFFICULTY_CONFIG,
  DifficultyId,
  GameMode,
  GamePhase,
  HudSnapshot,
  HudToast,
  IndicatorMode,
  TrackSpec,
  PAINT_SWATCHES,
  PhotoFilter,
  PowerId,
  RIVAL_PROFILES,
  TrackId,
  WeatherMode,
} from './types';
import { BuiltTrack, buildTrack } from './tracks';
import { BuiltCar, buildSupercar } from './carModel';
import { buildGltfSupercar, hasLoadedGltfCar } from './carGltfLoader';
import { RacingAudio } from './audio';
import { createContactShadowTexture, createSmokeTexture } from './textures';
import { MultiplayerClient, RemotePlayerState } from './multiplayer';

// Zero-GC scratch helpers
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _eulerA = new THREE.Euler();

interface RacerState {
  id: string;
  name: string;
  spec: CarSpec;
  color: string;
  accent: string;
  isPlayer: boolean;
  car: BuiltCar;

  // World position & orientation
  x: number;
  y: number;
  z: number;
  heading: number; // radians, 0 = +Z
  vx: number;
  vz: number;
  speed: number;   // forward signed m/s
  lateralSpeed: number;
  steerAngle: number;
  wheelSpin: number;

  // Body dynamics
  pitch: number;
  roll: number;
  roadBank: number;

  // Engine / boost
  rpm: number;
  gear: string;
  turboNorm: number; // 0..1
  nos: number;       // 0..100
  nosActive: boolean;
  boostPadTimer: number;

  // Drift & race stats
  drifting: boolean;
  driftScoreCurrent: number;
  driftPointsTotal: number;
  driftEmitTimer: number;
  slipstream: boolean;
  topSpeedReached: number;

  // Track progression
  trackIdx: number;
  trackT: number;
  lateral: number;
  lap: number;            // 1-based current lap
  maxSectorReached: number; // prevents lap-skipping across start line
  totalProgress: number;
  lapStartTime: number;
  bestLapTime: number | null;
  finished: boolean;
  finishTime: number;
  wrongWay: boolean;

  // AI parameters
  aiLaneOffset: number;
  aiLaneTimer: number;
  aiPaceMod: number;
  aiNosTimer: number;

  // 500Hz Sim-Cade physics telemetry
  tireTempC: number;
  tireWear: number;
  brakeTempNorm: number;
  aquaplane: number;
  longG: number;
  latG: number;
  pitchVel: number;
  rollVel: number;
  yawRate: number;
  backfireEvent: number;
  gearNum: number;

  // Combat status & tactical AI fire
  stunTimer: number;
  stunSpinAngle: number;
  slowTimer: number;
  rivalFireCooldown: number;
  bashedByPlayerTimer: number;

  // AI personality, visual corner drift & floating nameplate badge
  personality?: AiPersonality;
  personalityLabel?: string;
  aiDriftSlip: number;
  aiDriftHoldTimer: number;
  aiLastBadgePos: number;
  nameplateSprite: THREE.Sprite | null;
  nameplateCanvas: HTMLCanvasElement | null;
  nameplateTex: THREE.CanvasTexture | null;

  // Previous rear-tire world coords for seamless skid mark orientation
  prevSkidL?: { x: number; y: number; z: number } | null;
  prevSkidR?: { x: number; y: number; z: number } | null;
  hardBrakeEmitTimer: number;
}

interface Particle {
  mesh: THREE.Sprite;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
  startOpacity: number;
  groundY?: number;
  gravity?: number;
  bounce?: number;
  drag?: number;
  rotSpeed?: number;
}

interface SkidMark {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  baseOpacity: number;
}

interface LightRibbon {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  positions: Float32Array;
  colors: Float32Array;
  history: Array<{ x: number; y: number; z: number; ux: number; uy: number; uz: number }>;
  segments: number;
  halfWidth: number;
  alpha: number;
  baseColor: THREE.Color;
  initialized: boolean;
}

interface DestructibleProp {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  baseY: number;
  vx: number;
  vy: number;
  vz: number;
  spinX: number;
  spinZ: number;
  hit: boolean;
  initX?: number;
  initY?: number;
  initZ?: number;
}

interface TrafficCarUnit {
  mesh: THREE.Group;
  trackT: number;
  lateral: number;
  targetLateral: number;
  laneTimer: number;
  speed: number;
  baseSpeed: number;
  yawOffset: number;
  braking: boolean;
  nearMissed: boolean;
  leftBlinkMat: THREE.MeshBasicMaterial;
  rightBlinkMat: THREE.MeshBasicMaterial;
  tailMat: THREE.MeshBasicMaterial;
  blinkSide: -1 | 0 | 1;
}

interface PoliceUnit {
  mesh: THREE.Group;
  trackT: number;
  lateral: number;
  speed: number;
  yawOffset: number;
  redBeaconMat: THREE.MeshBasicMaterial;
  blueBeaconMat: THREE.MeshBasicMaterial;
  flashing: boolean;
  active: boolean;
}

interface StuntRamp {
  mesh: THREE.Group;
  t: number;
  lateral: number;
  halfLength: number;
  halfWidth: number;
  x: number;
  y: number;
  z: number;
  tangentX: number;
  tangentZ: number;
  rightX: number;
  rightZ: number;
}

interface FallingRock {
  mesh: THREE.Mesh;
  warnRing: THREE.Mesh;
  baseT: number;
  x: number;
  y: number;
  z: number;
  roadY: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  state: 'idle' | 'warning' | 'falling' | 'rolling';
  timer: number;
}

interface ActiveProjectile {
  mesh: THREE.Mesh;
  kind: 'bolt' | 'star' | 'enemyBolt';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  targetId?: string;
  homing?: boolean;
  fromName?: string;
}

interface ShockRing {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  radius: number;
  maxRadius: number;
  speed: number;
}

interface GroundPickup {
  group: THREE.Group;
  core: THREE.Mesh;
  ring: THREE.Mesh | null;
  kind: 'power' | 'coin' | 'crystal';
  powerId: PowerId;
  x: number;
  y: number;
  z: number;
  baseY: number;
  phase: number;
  respawnTimer: number;
}

interface RewindFrame {
  x: number;
  y: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  speed: number;
  lateralSpeed: number;
  pitch: number;
  roll: number;
  nos: number;
  rpm: number;
  gearNum: number;
  trackIdx: number;
  trackT: number;
  raceTime: number;
}

interface GhostSample {
  t: number;
  x: number;
  y: number;
  z: number;
  heading: number;
}

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onBestLapUpdate: (trackId: TrackId, time: number) => void;
}

export interface TouchInputState {
  left: boolean;
  right: boolean;
  throttle: boolean;
  brake: boolean;
  drift: boolean;
  nos: boolean;
}

export class RacingEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer | null = null;
  private ssaoPass: ScreenSpaceAOPass | null = null;
  private volumetricFogPass: VolumetricFogPass | null = null;
  private motionBlurPass: MotionBlurPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private agxOutputPass: AgXOutputPass | null = null;
  private planarReflection: PlanarReflection | null = null;
  private isSoftwareGl: boolean;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private maxAnisotropy: number;
  private lastResizeW = 0;
  private lastResizeH = 0;

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private rimLight: THREE.DirectionalLight;
  private sunDisc: THREE.Sprite;
  private sunDiscTex: THREE.CanvasTexture;
  private fog: THREE.FogExp2;
  private audio: RacingAudio;

  private track: BuiltTrack | null = null;
  private currentTrackId: TrackId = 'alpine';
  private currentCarId: CarId = 'valkyrie';
  private currentPaintId: string = 'crimson';
  private difficulty: DifficultyId = 'pro';
  private totalLaps = 3;
  private underglowEnabled = false;
  private cameraMode: CameraMode = 'chase';

  private phase: GamePhase = 'menu';
  private racers: RacerState[] = [];
  private player: RacerState | null = null;
  private bestRecords: BestRecords = {};

  private keys = new Set<string>();
  private touch: TouchInputState = {
    left: false, right: false, throttle: false, brake: false, drift: false, nos: false,
  };

  private frameId = 0;
  private disposed = false;
  private lastTime = 0;
  private simTime = 0;
  private raceTime = 0;
  private countdownTimer = 0;
  private lastCountdownBeep = 4;
  private hudEmitTimer = 0;
  private menuOrbitAngle = 0.65;
  private cameraShake = 0;
  private currentFov = 60;
  private camPos = new THREE.Vector3(0, 18, 25);
  private camLook = new THREE.Vector3(0, 12, 0);
  private currentToast: (HudToast & { expiresAt: number }) | null = null;
  private toastCounter = 0;

  // Live shader uniforms for thermodynamic road wetness & ripples
  private roadWetnessUniform = { value: 0.0 };
  private roadTimeUniform = { value: 0.0 };

  // Cached per-track PMREM sky/horizon/sun/asphalt environment reflections
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private trackEnvRT: THREE.WebGLRenderTarget | null = null;
  private envRtCache = new Map<TrackId, THREE.WebGLRenderTarget>();
  private loadedTrackKey: string | null = null;
  private carsBuiltKey: string | null = null;
  private trafficBuiltKey: string | null = null;
  private policeBuiltKey: string | null = null;
  private extrasBuiltKey: string | null = null;

  // 500Hz physics accumulator & sim-cade controls
  private physicsAcc = { acc: 0 };
  private manualMode = false;
  private shiftUpQueued = false;
  private shiftDownQueued = false;
  private nearMissTimer = 0;
  private nearMissCooldown = 0;
  private nearMissCount = 0;
  private lastBackfire = false;

  // Smart expressway traffic cars with lane changes & blinking turn signals
  private trafficCars: TrafficCarUnit[] = [];
  private policeUnits: PoliceUnit[] = [];
  private heatLevel = 0;       // 0..5 stars
  private heatPoints = 0;      // smooth float accumulator (0..5)
  private heatCooldownTimer = 0;
  private closestPoliceDist = 999;

  // Stunt ramps & airborne jump physics
  private stuntRamps: StuntRamp[] = [];
  private playerAirY = 0;
  private playerAirVy = 0;
  private playerAirtime = 0;
  private playerOnGround = true;
  private rampCooldown = 0;
  private playerOffroad = false;
  private sprayEmitTimer = 0;

  // Falling rock hazards (alpine / canyon mountain passes)
  private fallingRocks: FallingRock[] = [];

  private smokePool: Particle[] = [];
  private sparkPool: Particle[] = [];
  private smokeTex: THREE.CanvasTexture;
  private trafficShadowTex: THREE.CanvasTexture;
  private isNewBestLap = false;

  // Roadmap gameplay, visual & customization state
  private tuning: CarTuning = { ...DEFAULT_TUNING };
  private weather: WeatherMode = 'clear';
  private sunElevationDeg = 11;
  private dayCycleActive = false;
  private dayCyclePhase = 0.24;
  private indicator: IndicatorMode = 'off';
  private revLimiting = false;
  private oilTimer = 0;
  private speedTrapBest = 0;
  private speedTrapT = 0.52;
  private speedTrapCooldown = 0;
  private speedTrapMesh: THREE.Group | null = null;
  private oilPatches: Array<{ mesh: THREE.Mesh; x: number; z: number; radius: number }> = [];
  private destructibles: DestructibleProp[] = [];
  private skidPool: SkidMark[] = [];
  private skidCursor = 0;
  private skidEmitTimer = 0;
  private skidGeo: THREE.PlaneGeometry | null = null;
  private skidMatBase: THREE.MeshBasicMaterial | null = null;
  private skidTex: THREE.CanvasTexture | null = null;
  private sparkTex: THREE.CanvasTexture | null = null;
  private lightRibbons: LightRibbon[] = [];
  private rainLines: THREE.LineSegments | null = null;
  private rainPositions: Float32Array | null = null;

  // Stylized Sun Lens Flare / God Rays
  private flareSprites: Array<{ sprite: THREE.Sprite; offset: number; baseScale: number; maxOpacity: number }> = [];
  private flareTextures: THREE.CanvasTexture[] = [];
  private flareRaycaster = new THREE.Raycaster();
  private flareFrameCounter = 0;
  private flareOccludedTarget = 0;
  private flareOpacity = 0;

  // Dynamic lights permanently attached & visible (intensity=0 when off) so Three.js NEVER recompiles shaders!
  private nitroLight: THREE.PointLight | null = null;
  private projectileLights: THREE.PointLight[] = [];
  private boostPadLights: THREE.PointLight[] = [];
  private policeStrobeLight: THREE.PointLight | null = null;
  private playerHeadlightSpot: THREE.SpotLight | null = null;

  // Suspended dust motes & glowing energy particles
  private motePoints: THREE.Points | null = null;
  private motePositions: Float32Array | null = null;
  private moteSpeeds: Float32Array | null = null;

  // Disposables for rebuilt traffic & police units
  private trafficDisposables: Array<{ dispose: () => void }> = [];
  private policeDisposables: Array<{ dispose: () => void }> = [];

  // Rewind buffer (rolling 5 seconds @ 20Hz)
  private rewindBuffer: RewindFrame[] = [];
  private rewindRecordTimer = 0;
  private rewinding = false;

  // Time-trial ghost car
  private currentLapGhost: GhostSample[] = [];
  private bestLapGhost: GhostSample[] = [];
  private ghostRecordTimer = 0;
  private ghostMesh: THREE.Group | null = null;

  // Achievements
  private unlockedAchievements = new Set<string>();
  private activeAchievement: { id: number; title: string; subtitle: string; expiresAt: number } | null = null;
  private achCounter = 0;

  // Photo Mode (free camera while paused)
  private photoMode = false;
  private photoFilter: PhotoFilter = 'none';
  private photoYaw = 0.6;
  private photoPitch = 0.22;
  private photoDist = 6.8;
  private photoDragging = false;
  private photoLastX = 0;
  private photoLastY = 0;

  // Damage / Wreck / Respawn & 12 Superpowers state
  private playerHealth = 100;
  private playerWrecked = false;
  private wreckTimer = 0;
  private spawnInvuln = 0;
  private kills = 0;
  private damageSmokeTimer = 0;
  private shieldTimer = 0;
  private hyperTimer = 0;
  private freezeTimer = 0;
  private magnetTimer = 0;
  private phaseTimer = 0;
  private readonly powerMaxCooldowns: Record<PowerId, number> = {
    cannon: 0.22,
    shield: 12,
    hyper: 10,
    emp: 11,
    freeze: 14,
    megajump: 7,
    magnet: 13,
    lightning: 12,
    phase: 12,
    repair: 14,
    slam: 10,
    starstorm: 14,
  };
  private powerCooldowns: Record<PowerId, number> = {
    cannon: 0, shield: 0, hyper: 0, emp: 0, freeze: 0, megajump: 0,
    magnet: 0, lightning: 0, phase: 0, repair: 0, slam: 0, starstorm: 0,
  };
  private projectiles: ActiveProjectile[] = [];
  private shockRings: ShockRing[] = [];
  private boltGeo: THREE.CylinderGeometry | null = null;
  private boltMat: THREE.MeshBasicMaterial | null = null;
  private starGeo: THREE.OctahedronGeometry | null = null;
  private starMat: THREE.MeshBasicMaterial | null = null;
  private ringGeo: THREE.RingGeometry | null = null;
  private ringEmpMat: THREE.MeshBasicMaterial | null = null;
  private ringSlamMat: THREE.MeshBasicMaterial | null = null;
  private lightningMesh: THREE.Mesh | null = null;
  private lightningMat: THREE.MeshBasicMaterial | null = null;
  private lightningTimer = 0;

  // Disney Speedstorm Ground Power-Up Orbs, Golden Turbo Coins & Held Skill Slot
  private heldPower: PowerId | null = null;
  private coins = 0;
  private driftCharge = 0;
  private driftHoldSec = 0;
  private driftStage: 0 | 1 | 2 = 0;
  private driftBoostTimer = 0;
  private driftBoostStage: 0 | 1 | 2 = 0;
  private driftChain = 0;
  private driftChainTimer = 0;
  private driftChainMaxTimer = 5.5;
  private shiftDrifting = false;
  private fovPunch = 0;
  private exhaustWaveGeo: THREE.TorusGeometry | null = null;
  private exhaustWaves: Array<{
    mesh: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
    age: number;
    life: number;
    vx: number;
    vy: number;
    vz: number;
    maxScale: number;
  }> = [];
  private wallDamageCooldown = 0;
  private ultimateCharge = 30;
  private crystalsCollected = 0;
  private megajumpActive = false;
  private airRollAccum = 0;
  private airPitchAccum = 0;
  private airRollVisual = 0;
  private airPitchVisual = 0;
  private lockedRivalId: string | null = null;
  private targetLockHud: { x: number; y: number; dist: number; name: string } | null = null;
  private incomingAttackHud: { from: string; dist: number } | null = null;
  // Rocket Start, Slipstream slingshot, Side-Bash Takedown & Ramp 360° Aerial Tricks
  private launchMeter = 0;
  private launchStallTimer = 0;
  private launchOverRevved = false;
  private slipstreamCharge = 0;
  private slipstreamCooldown = 0;
  private lastTapLeftMs = 0;
  private lastTapRightMs = 0;
  private sideBashDir: -1 | 0 | 1 = 0;
  private sideBashTimer = 0;
  private sideBashCooldown = 0;
  private sideBashWindow = 0;
  private hitstopTimer = 0;
  private aerialTrickActive: 'none' | 'rollLeft' | 'rollRight' | 'spin' = 'none';
  private aerialTrickProgress = 0;
  private aerialTricksDone = 0;
  private trickRollAngle = 0;
  private trickSpinAngle = 0;
  private domeGeo: THREE.SphereGeometry | null = null;
  private enemyBoltMat: THREE.MeshBasicMaterial | null = null;
  private shockDomes: Array<{
    mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
    x: number;
    y: number;
    z: number;
    radius: number;
    maxRadius: number;
    speed: number;
    slowDuration: number;
    hitIds: Set<string>;
  }> = [];
  private groundPickups: GroundPickup[] = [];
  private pickupDisposables: Array<{ dispose: () => void }> = [];

  // Game modes (race / pursuit / traffic / multiplayer), Asphalt 9 Shockwave Takedown & WebSocket sync
  private gameMode: GameMode = 'race';
  private lives = 5;
  private maxLives = 5;
  private trafficScore = 0;
  private trafficCombo = 1;
  private trafficComboTimer = 0;
  private shockwaveTimer = 0;
  private shockwaveCooldown = 0;
  private shockwaveSpinAngle = 0;
  private mp: MultiplayerClient | null = null;
  private mpRoomCode = 'APEX1';
  private mpPlayerName = 'Racer';
  private mpConnected = false;
  private mpOnlineCount = 1;
  private mpSyncTimer = 0;
  private mpTakedownCooldown = new Map<string, number>();
  private mpPeers = new Map<string, { state: RemotePlayerState; car: BuiltCar; label: THREE.Sprite; targetX: number; targetY: number; targetZ: number; targetHeading: number }>();

  // Upgrade #49: Automatic dynamic FPS governor (keeps main sun light always intact)
  private emaFrameMs = 16.6;
  private perfTier: 0 | 1 | 2 = 0;
  private perfCheckTimer = 0;

  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onResizeBound: () => void;
  private onPointerDownBound: (e: PointerEvent) => void;
  private onPointerMoveBound: (e: PointerEvent) => void;
  private onPointerUpBound: () => void;
  private resizeObserver: ResizeObserver | null = null;
  private onContextLostBound: (e: Event) => void;
  private onContextRestoredBound: () => void;
  private onContextMenuBound: (e: Event) => void;
  private onBlurBound: () => void;
  private onVisibilityChangeBound: () => void;

  constructor(container: HTMLElement, callbacks: EngineCallbacks, initialBestRecords: BestRecords = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.bestRecords = { ...initialBestRecords };

    // Detect software WebGL strictly by GPU renderer string (never UA)
    this.isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.25));
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);

    this.maxAnisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    this.lastResizeW = container.clientWidth || window.innerWidth;
    this.lastResizeH = container.clientHeight || window.innerHeight;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2('#88b2d8', 0.00092);
    this.scene.fog = this.fog;

    // Dynamic PMREMGenerator for glossy metallic paint & glass sky/track reflections
    // (Actual track-matched PMREM is baked immediately inside loadTrack below — no discarded startup bake!)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();

    const w = Math.max(1, container.clientWidth || window.innerWidth || 1280);
    const h = Math.max(1, container.clientHeight || window.innerHeight || 720);
    this.camera = new THREE.PerspectiveCamera(60, w / h, 0.25, 1600);

    // High-contrast outdoor rig: sky blue top fill + dark asphalt ground bounce
    this.hemiLight = new THREE.HemisphereLight('#78b8ff', '#1e242e', 0.56);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#ffecd2', 2.85);
    this.sunLight.castShadow = !this.isSoftwareGl;
    // Tight crisp 1K shadow map focused tightly around the player car (high texels/m, ultra-fast FPS!)
    this.sunLight.shadow.mapSize.set(1024, 1024);
    const d = 38;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.camera.near = 12;
    this.sunLight.shadow.camera.far = 260;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.04;
    this.sunLight.shadow.radius = 1.5;
    this.scene.add(this.sunLight, this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight('#98c1f0', 0.20);
    this.rimLight.position.set(-40, 28, -55);
    this.scene.add(this.rimLight);

    // Visible low-angle HDR sun disc + wide exponential corona locked to sunDirection
    // High dynamic range radiance lets ACESFilmic OutputPass roll the solar core off softly
    const sunCanvas = document.createElement('canvas');
    sunCanvas.width = 512;
    sunCanvas.height = 512;
    const sCtx = sunCanvas.getContext('2d')!;
    const grad = sCtx.createRadialGradient(256, 256, 0, 256, 256, 256);
    grad.addColorStop(0.0, 'rgba(255, 253, 244, 1.0)');
    grad.addColorStop(0.055, 'rgba(255, 244, 214, 0.96)');
    grad.addColorStop(0.11, 'rgba(255, 224, 168, 0.62)');
    grad.addColorStop(0.20, 'rgba(255, 198, 126, 0.28)');
    grad.addColorStop(0.36, 'rgba(255, 174, 102, 0.10)');
    grad.addColorStop(0.62, 'rgba(255, 152, 82, 0.03)');
    grad.addColorStop(1.0, 'rgba(255, 140, 68, 0.0)');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 512, 512);
    this.sunDiscTex = new THREE.CanvasTexture(sunCanvas);
    this.sunDiscTex.colorSpace = THREE.SRGBColorSpace;
    const sunMat = new THREE.SpriteMaterial({
      map: this.sunDiscTex,
      color: new THREE.Color('#ffd49b').multiplyScalar(2.6),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.sunDisc = new THREE.Sprite(sunMat);
    this.sunDisc.scale.set(210, 210, 1);
    this.sunDisc.frustumCulled = false;
    this.sunDisc.renderOrder = -1;
    this.scene.add(this.sunDisc);

    this.audio = new RacingAudio();
    this.smokeTex = createSmokeTexture();
    this.trafficShadowTex = createContactShadowTexture();
    this.initParticlePools();
    this.initSkidPool();
    this.initRainSystem();
    this.initGhostMesh();
    this.initDynamicLights();
    this.initSunLensFlare();
    this.initFloatingMotes();

    if (!this.isSoftwareGl) {
      const prInit = this.renderer.getPixelRatio();
      this.planarReflection = new PlanarReflection(Math.round(w * prInit), Math.round(h * prInit), 0.28);
    }

    // Load default track & cars immediately so frame 1 is alive and gorgeous!
    this.loadTrack(this.currentTrackId);

    this.mp = new MultiplayerClient({
      onStatusChange: (connected, count, _selfId, room) => {
        this.mpConnected = connected;
        this.mpOnlineCount = count;
        this.mpRoomCode = room;
        this.emitHud();
      },
      onPeerSnapshot: (peers) => {
        const keep = new Set<string>();
        for (const p of peers) {
          keep.add(p.id);
          this.upsertRemotePeer(p);
        }
        for (const id of Array.from(this.mpPeers.keys())) {
          if (!keep.has(id)) this.removeRemotePeer(id);
        }
      },
      onPeerUpsert: (peer) => this.upsertRemotePeer(peer),
      onPeerLeave: (id) => this.removeRemotePeer(id),
      onTakedownEvent: (attackerName, targetId) => {
        if (this.mp && targetId === this.mp.getSelfId()) {
          this.applyPlayerDamage(45, `KO by ${attackerName}`);
          this.pushToast('TAKEDOWN!', `Hit by ${attackerName}`, 'rose', 2.0);
        }
      },
    });

    if (!this.isSoftwareGl) {
      // Screen-Space Ambient Occlusion post-processing pipeline (GPU).
      // ScreenSpaceAOPass renders the HDR scene + depth buffer once, computes
      // half-res oriented-hemisphere AO with depth-aware bilateral blur, and
      // composites darkened corners/wheel arches before ACESFilmic OutputPass.
      const pr = this.renderer.getPixelRatio();
      this.composer = new EffectComposer(this.renderer);
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);

      this.ssaoPass = new ScreenSpaceAOPass(this.scene, this.camera, Math.round(w * pr), Math.round(h * pr), {
        radius: 1.05,
        bias: 0.045,
        intensity: 1.15,
        fadeStart: 60,
        fadeEnd: 120,
        resolutionScale: 0.35,
      });
      this.composer.addPass(this.ssaoPass);

      const depthTex = this.ssaoPass.getDepthTexture();
      if (depthTex) {
        this.volumetricFogPass = new VolumetricFogPass(this.camera, depthTex);
        this.composer.addPass(this.volumetricFogPass);
        this.syncVolumetricFog();

        this.motionBlurPass = new MotionBlurPass(this.camera, depthTex, Math.round(w * pr), Math.round(h * pr), 0.5);
        this.motionBlurPass.setDynamicObjects(
          this.racers.map((r) => ({ root: r.car.bodyTilt, isPlayer: r.isPlayer })),
        );
        this.composer.addPass(this.motionBlurPass);

        // Crisp high-threshold selective UnrealBloomPass at half-res (glow only on true HDR emissives)
        this.bloomPass = new UnrealBloomPass(
          new THREE.Vector2(Math.max(128, Math.round(w * pr * 0.5)), Math.max(128, Math.round(h * pr * 0.5))),
          0.20, // strength
          0.24, // radius
          1.15, // high threshold prevents hazy white bloom over road/cars/sky
        );
        this.composer.addPass(this.bloomPass);
      }

      // AgX Filmic Punchy tone mapping + optical edge CA + retinal exposure + TAAU + sRGB runs strictly LAST
      this.agxOutputPass = new AgXOutputPass(Math.round(w * pr), Math.round(h * pr));
      this.composer.addPass(this.agxOutputPass);
    }

    // Bind events
    this.onKeyDownBound = (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys.add(e.code);
      this.audio.unlock();

      // Double-tap Left/Right (A/D or Arrows) -> quick lateral Side-Bash slam!
      if (this.phase === 'racing' && !e.repeat && this.player && !this.playerWrecked && this.playerOnGround) {
        const nowMs = performance.now();
        if (e.code === 'KeyA' || e.code === 'ArrowLeft') {
          if (nowMs - this.lastTapLeftMs < 290 && this.sideBashCooldown <= 0) {
            this.triggerSideBash(1);
          }
          this.lastTapLeftMs = nowMs;
        } else if (e.code === 'KeyD' || e.code === 'ArrowRight') {
          if (nowMs - this.lastTapRightMs < 290 && this.sideBashCooldown <= 0) {
            this.triggerSideBash(-1);
          }
          this.lastTapRightMs = nowMs;
        }
      }

      // Pressing Drift (Space) or Jump/Shift while airborne off a ramp triggers a 360° barrel roll or spin!
      if (
        this.phase === 'racing' &&
        !e.repeat &&
        this.player &&
        !this.playerOnGround &&
        this.playerAirY > 1.0 &&
        this.aerialTrickActive === 'none' &&
        (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'Digit4')
      ) {
        const steerL = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touch.left;
        const steerR = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touch.right;
        this.aerialTrickActive = steerL ? 'rollLeft' : steerR ? 'rollRight' : 'spin';
        this.aerialTrickProgress = 0;
        this.audio.playPowerZap(1.3);
        this.vibrate(22);
      }

      if (e.code === 'KeyC' && !e.repeat) {
        this.cycleCamera();
      } else if (e.code === 'KeyM' && !e.repeat) {
        this.toggleMute();
      } else if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) {
        if (this.phase === 'racing') this.setPaused(true);
        else if (this.phase === 'paused') this.setPaused(false);
      } else if (e.code === 'KeyR' && !e.repeat && (this.phase === 'racing' || this.phase === 'paused')) {
        this.resetPlayerToTrack();
      } else if (e.code === 'KeyG' && !e.repeat) {
        this.manualMode = !this.manualMode;
        this.pushToast('Transmission', this.manualMode ? 'Manual (Q/E)' : 'Automatic', 'cyan', 1.5);
        this.emitHud();
      } else if (e.code === 'KeyE' && !e.repeat && this.manualMode) {
        this.shiftUpQueued = true;
      } else if (e.code === 'KeyQ' && !e.repeat && this.manualMode) {
        this.shiftDownQueued = true;
      } else if (e.code === 'KeyZ' && !e.repeat) {
        this.indicator = this.indicator === 'left' ? 'off' : 'left';
        this.emitHud();
      } else if (e.code === 'KeyX' && !e.repeat) {
        this.indicator = this.indicator === 'right' ? 'off' : 'right';
        this.emitHud();
      } else if (e.code === 'KeyH' && !e.repeat) {
        this.indicator = this.indicator === 'hazard' ? 'off' : 'hazard';
        this.emitHud();
      } else if (e.code === 'KeyV' && !e.repeat) {
        this.honkHorn();
      } else if (e.code === 'KeyY' && !e.repeat) {
        this.toggleWeather();
      } else if (e.code === 'KeyT' && !e.repeat) {
        this.toggleDayCycle();
      } else if (e.code === 'KeyU' && !e.repeat) {
        this.cycleRadio();
      } else if (this.phase === 'racing' && !e.repeat && this.gameMode !== 'traffic') {
        if (e.code === 'KeyF' || e.code === 'KeyK') this.useHeldPower();
        else if (e.code === 'KeyQ' || e.code === 'KeyE') this.triggerShockwave();
        else if (e.code === 'Digit1') this.activatePower('shield');
        else if (e.code === 'Digit2') this.activatePower('cannon');
        else if (e.code === 'Digit3') this.activatePower('emp');
        else if (e.code === 'Digit4') this.activatePower('megajump');
        else if (e.code === 'Digit5') this.activatePower('hyper');
        else if (e.code === 'Digit6') this.activatePower('freeze');
        else if (e.code === 'Digit7') this.activatePower('magnet');
        else if (e.code === 'Digit8') this.activatePower('lightning');
        else if (e.code === 'Digit9') this.activatePower('phase');
        else if (e.code === 'Digit0') this.activatePower('repair');
        else if (e.code === 'Minus') this.activatePower('starstorm');
      }
    };
    this.onKeyUpBound = (e) => this.keys.delete(e.code);
    this.onResizeBound = () => this.handleResize();
    this.onPointerDownBound = (e) => {
      if (this.photoMode) {
        this.photoDragging = true;
        this.photoLastX = e.clientX;
        this.photoLastY = e.clientY;
        return;
      }
      if (this.phase === 'racing' && e.button === 0 && e.pointerType !== 'touch' && this.gameMode !== 'traffic' && e.target === this.renderer.domElement) {
        this.audio.unlock();
        this.useHeldPower();
      }
    };
    this.onPointerMoveBound = (e) => {
      if (!this.photoMode || !this.photoDragging) return;
      const dx = e.clientX - this.photoLastX;
      const dy = e.clientY - this.photoLastY;
      this.photoLastX = e.clientX;
      this.photoLastY = e.clientY;
      this.photoYaw -= dx * 0.008;
      this.photoPitch = Math.max(0.06, Math.min(1.15, this.photoPitch + dy * 0.006));
    };
    this.onPointerUpBound = () => {
      this.photoDragging = false;
    };
    this.onContextLostBound = (e) => {
      e.preventDefault();
      this.stopLoop();
    };
    this.onContextRestoredBound = () => {
      this.startLoop();
    };
    this.onContextMenuBound = (e) => {
      e.preventDefault();
    };
    this.onBlurBound = () => {
      this.keys.clear();
      this.resetTouchInput();
    };
    this.onVisibilityChangeBound = () => {
      if (document.hidden) {
        this.keys.clear();
        this.resetTouchInput();
      }
    };

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('orientationchange', this.onResizeBound);
    window.visualViewport?.addEventListener('resize', this.onResizeBound);
    window.addEventListener('blur', this.onBlurBound);
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLostBound);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestoredBound);
    this.renderer.domElement.addEventListener('contextmenu', this.onContextMenuBound);

    this.lastTime = performance.now();
    this.emitHud();
    this.startLoop();
  }

  private createSparkTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.28, 'rgba(255,245,200,0.95)');
    g.addColorStop(0.65, 'rgba(255,175,60,0.45)');
    g.addColorStop(1, 'rgba(255,120,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createSkidTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 64, 128);
    // Feathered rubber tread bands for seamless chained marks
    const drawBand = (cx: number, w: number) => {
      const g = ctx.createLinearGradient(cx - w, 0, cx + w, 0);
      g.addColorStop(0, 'rgba(8,10,14,0)');
      g.addColorStop(0.25, 'rgba(8,10,14,0.88)');
      g.addColorStop(0.5, 'rgba(4,5,8,1)');
      g.addColorStop(0.75, 'rgba(8,10,14,0.88)');
      g.addColorStop(1, 'rgba(8,10,14,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - w, 0, w * 2, 128);
    };
    drawBand(19, 14);
    drawBand(45, 14);
    // Soft longitudinal fade at quad tips so overlapping segments never show hard seams
    ctx.globalCompositeOperation = 'destination-in';
    const vg = ctx.createLinearGradient(0, 0, 0, 128);
    vg.addColorStop(0, 'rgba(255,255,255,0.18)');
    vg.addColorStop(0.18, 'rgba(255,255,255,1)');
    vg.addColorStop(0.82, 'rgba(255,255,255,1)');
    vg.addColorStop(1, 'rgba(255,255,255,0.18)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, 64, 128);
    ctx.globalCompositeOperation = 'source-over';
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private initParticlePools() {
    this.sparkTex = this.createSparkTexture();
    for (let i = 0; i < 96; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.smokeTex,
        color: '#e2e8f0',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.smokePool.push({
        mesh: sprite, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, startScale: 0.7, endScale: 2.8, startOpacity: 0.45,
      });
    }
    for (let i = 0; i < 120; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.sparkTex,
        color: '#fde047',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      this.scene.add(sprite);
      this.sparkPool.push({
        mesh: sprite, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.45, startScale: 0.42, endScale: 0.05, startOpacity: 0.95,
      });
    }
    this.initLightRibbons();
  }

  private initLightRibbons() {
    const configs: Array<{ segments: number; halfWidth: number; color: string }> = [
      { segments: 22, halfWidth: 0.075, color: '#ff1e3a' }, // Left taillight red ribbon
      { segments: 22, halfWidth: 0.075, color: '#ff1e3a' }, // Right taillight red ribbon
      { segments: 26, halfWidth: 0.06, color: '#22d3ee' },  // Left wingtip cyan/gold ribbon
      { segments: 26, halfWidth: 0.06, color: '#22d3ee' },  // Right wingtip cyan/gold ribbon
    ];
    for (const cfg of configs) {
      const verts = (cfg.segments + 1) * 2;
      const positions = new Float32Array(verts * 3);
      const colors = new Float32Array(verts * 3);
      const indices: number[] = [];
      for (let i = 0; i < cfg.segments; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.setIndex(indices);
      const mat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.scene.add(mesh);
      this.lightRibbons.push({
        mesh,
        positions,
        colors,
        history: [],
        segments: cfg.segments,
        halfWidth: cfg.halfWidth,
        alpha: 0,
        baseColor: new THREE.Color(cfg.color),
        initialized: false,
      });
    }
  }

  private resetLightRibbons() {
    for (const rb of this.lightRibbons) {
      rb.history.length = 0;
      rb.alpha = 0;
      rb.initialized = false;
      rb.mesh.visible = false;
    }
  }

  private updateLightRibbons(dt: number) {
    if (this.lightRibbons.length < 4 || !this.player || this.phase !== 'racing') {
      for (const rb of this.lightRibbons) {
        rb.alpha = THREE.MathUtils.damp(rb.alpha, 0, 8, dt);
        if (rb.alpha < 0.02) {
          rb.mesh.visible = false;
          rb.history.length = 0;
          rb.initialized = false;
        }
      }
      return;
    }
    const p = this.player;
    const speedRatio = Math.abs(p.speed) / Math.max(1, p.spec.topSpeedKmh / 3.6);
    const superBoost = p.boostPadTimer > 0 || (this.driftBoostTimer > 0 && this.driftBoostStage === 2);
    const active = p.nosActive || superBoost || this.driftBoostTimer > 0 || speedRatio >= 0.88;
    const targetAlpha = superBoost ? 0.92 : p.nosActive ? 0.82 : this.driftBoostTimer > 0 ? 0.72 : speedRatio >= 0.88 ? THREE.MathUtils.clamp((speedRatio - 0.86) * 4.5, 0, 0.58) : 0;

    // Exact taillight & GT wingtip local anchor offsets from carModel.ts
    const carW = p.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
    const carL = p.spec.bodyStyle === 'hyper' ? 4.84 : p.spec.bodyStyle === 'aero' ? 4.48 : 4.62;
    const halfW = carW * 0.5;
    const halfL = carL * 0.5;
    const wingSpan = p.spec.bodyStyle === 'aero' ? carW + 0.18 : carW - 0.04;
    const wingY = p.spec.bodyStyle === 'aero' ? 1.24 : p.spec.bodyStyle === 'hyper' ? 1.08 : 1.15;

    const anchors: Array<{ lx: number; ly: number; lz: number; color: string }> = [
      { lx: -(halfW * 0.72), ly: 0.72, lz: -halfL + 0.03, color: '#ff1e3a' },
      { lx: halfW * 0.72, ly: 0.72, lz: -halfL + 0.03, color: '#ff1e3a' },
      { lx: -(wingSpan * 0.5), ly: wingY, lz: -halfL + 0.22, color: superBoost ? '#fbbf24' : '#22d3ee' },
      { lx: wingSpan * 0.5, ly: wingY, lz: -halfL + 0.22, color: superBoost ? '#fbbf24' : '#22d3ee' },
    ];

    p.car.bodyTilt.updateMatrixWorld(true);
    for (let i = 0; i < 4; i++) {
      const rb = this.lightRibbons[i];
      const a = anchors[i];
      rb.alpha = THREE.MathUtils.damp(rb.alpha, targetAlpha, active ? 10 : 5.5, dt);
      rb.baseColor.set(a.color);
      if (rb.alpha < 0.02) {
        rb.mesh.visible = false;
        rb.history.length = 0;
        rb.initialized = false;
        continue;
      }
      _vecA.set(a.lx, a.ly, a.lz).applyMatrix4(p.car.bodyTilt.matrixWorld);
      // Up axis aligned slightly with car roof so ribbon stays visible from chase cam & side angles
      _vecB.set(0, 1, 0).transformDirection(p.car.bodyTilt.matrixWorld).normalize();
      if (!rb.initialized) {
        rb.history.length = 0;
        for (let s = 0; s <= rb.segments; s++) {
          rb.history.push({ x: _vecA.x, y: _vecA.y, z: _vecA.z, ux: _vecB.x, uy: _vecB.y, uz: _vecB.z });
        }
        rb.initialized = true;
      } else {
        rb.history.unshift({ x: _vecA.x, y: _vecA.y, z: _vecA.z, ux: _vecB.x, uy: _vecB.y, uz: _vecB.z });
        if (rb.history.length > rb.segments + 1) rb.history.length = rb.segments + 1;
      }

      const len = rb.history.length;
      for (let s = 0; s <= rb.segments; s++) {
        const pt = rb.history[Math.min(s, len - 1)];
        const t = 1 - s / rb.segments;
        const hw = rb.halfWidth * (0.25 + 0.75 * t);
        const vi = s * 6;
        rb.positions[vi] = pt.x + pt.ux * hw;
        rb.positions[vi + 1] = pt.y + pt.uy * hw;
        rb.positions[vi + 2] = pt.z + pt.uz * hw;
        rb.positions[vi + 3] = pt.x - pt.ux * hw;
        rb.positions[vi + 4] = pt.y - pt.uy * hw;
        rb.positions[vi + 5] = pt.z - pt.uz * hw;

        const fade = t * t * rb.alpha;
        const cr = rb.baseColor.r * fade;
        const cg = rb.baseColor.g * fade;
        const cb = rb.baseColor.b * fade;
        rb.colors[vi] = cr;
        rb.colors[vi + 1] = cg;
        rb.colors[vi + 2] = cb;
        rb.colors[vi + 3] = cr;
        rb.colors[vi + 4] = cg;
        rb.colors[vi + 5] = cb;
      }
      rb.mesh.geometry.attributes.position.needsUpdate = true;
      rb.mesh.geometry.attributes.color.needsUpdate = true;
      rb.mesh.visible = true;
    }
  }

  private spawnSmoke(x: number, y: number, z: number, vx: number, vy: number, vz: number, colorHex: string, scale = 0.85, opacity = 0.48) {
    for (let i = 0; i < this.smokePool.length; i++) {
      const p = this.smokePool[i];
      if (p.life <= 0) {
        p.life = p.maxLife = 0.68 + Math.random() * 0.48;
        p.mesh.position.set(x, y, z);
        p.vx = vx; p.vy = vy; p.vz = vz;
        p.startScale = scale;
        p.endScale = scale * 1.95;
        p.startOpacity = opacity * 0.72;
        p.groundY = undefined;
        p.gravity = undefined;
        p.bounce = undefined;
        p.drag = 0.96;
        p.rotSpeed = (Math.random() - 0.5) * 1.6;
        p.mesh.material.color.set(colorHex);
        p.mesh.material.rotation = Math.random() * Math.PI * 2;
        p.mesh.visible = true;
        return;
      }
    }
  }

  private spawnGlowParticle(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    colorHex: string,
    scale = 0.42,
    groundY?: number,
    gravity = 19.5,
    bounce = 0.48,
  ) {
    for (let i = 0; i < this.sparkPool.length; i++) {
      const p = this.sparkPool[i];
      if (p.life <= 0) {
        p.life = p.maxLife = groundY !== undefined ? 0.42 + Math.random() * 0.34 : 0.28 + Math.random() * 0.22;
        p.mesh.position.set(x, y, z);
        p.vx = vx; p.vy = vy; p.vz = vz;
        p.startScale = scale;
        p.endScale = 0.04;
        p.startOpacity = 0.98;
        p.groundY = groundY;
        p.gravity = gravity;
        p.bounce = bounce;
        p.drag = groundY !== undefined ? 0.985 : 0.96;
        p.rotSpeed = 0;
        p.mesh.material.color.set(colorHex);
        p.mesh.visible = true;
        return;
      }
    }
  }

  private clearCars() {
    for (const r of this.racers) {
      if (r.nameplateTex) {
        r.nameplateTex.dispose();
        r.nameplateTex = null;
      }
      if (r.nameplateSprite) {
        (r.nameplateSprite.material as THREE.SpriteMaterial).dispose();
        r.nameplateSprite = null;
      }
      r.nameplateCanvas = null;
      this.scene.remove(r.car.group);
      r.car.dispose();
    }
    this.racers = [];
    this.player = null;
  }

  private drawRivalNameplate(r: RacerState, pos: number) {
    if (!r.nameplateCanvas || !r.nameplateTex) return;
    const ctx = r.nameplateCanvas.getContext('2d');
    if (!ctx) return;
    const w = r.nameplateCanvas.width;
    const h = r.nameplateCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const accent =
      r.personality === 'basher'
        ? '#ffb800'
        : r.personality === 'speedster'
          ? '#00a8ff'
          : '#ff36a3';

    // Rounded translucent badge background
    const pad = 4;
    const rad = 18;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(pad, pad, w - pad * 2, h - pad * 2, rad);
    ctx.fillStyle = 'rgba(8, 12, 24, 0.84)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = accent;
    ctx.stroke();

    // Circular position badge on left
    const cx = 32;
    const cy = h / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.fillStyle =
      pos === 1
        ? '#fbbf24'
        : pos === 2
          ? '#e2e8f0'
          : pos === 3
            ? '#f97316'
            : '#475569';
    ctx.fill();

    ctx.fillStyle = pos <= 2 ? '#0f172a' : '#f8fafc';
    ctx.font = '900 18px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`P${pos}`, cx, cy + 1);

    // Rival name
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 20px Inter, system-ui, sans-serif';
    ctx.fillText(r.name.toUpperCase(), 62, 30);

    // Personality tag
    ctx.fillStyle = accent;
    ctx.font = '800 13px Inter, system-ui, sans-serif';
    ctx.fillText(r.personalityLabel ?? 'RIVAL', 62, 48);
    ctx.restore();

    r.aiLastBadgePos = pos;
    r.nameplateTex.needsUpdate = true;
  }

  private initDynamicLights() {
    // Keep ALL lights permanently visible=true and modulate intensity only!
    // Toggling light.visible flips #define NUM_POINT_LIGHTS / NUM_SPOT_LIGHTS and freezes the main thread
    // by synchronously recompiling all 100+ PBR shaders in the scene.
    this.nitroLight = new THREE.PointLight('#00e5ff', 0, 18, 1.8);
    this.scene.add(this.nitroLight);

    const pl = new THREE.PointLight('#00f0ff', 0, 22, 1.7);
    this.scene.add(pl);
    this.projectileLights.push(pl);

    const bl = new THREE.PointLight('#22d3ee', 0, 24, 1.6);
    this.scene.add(bl);
    this.boostPadLights.push(bl);

    this.policeStrobeLight = new THREE.PointLight('#ff1e38', 0, 24, 1.6);
    this.scene.add(this.policeStrobeLight);

    this.playerHeadlightSpot = new THREE.SpotLight('#e0f2fe', 0, 110, Math.PI / 5, 0.55, 1.35);
    this.scene.add(this.playerHeadlightSpot, this.playerHeadlightSpot.target);
  }

  private initSunLensFlare() {
    const makeTex = (kind: 'rays' | 'streak' | 'ring' | 'hex', col: string): THREE.CanvasTexture => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, 256, 256);
      if (kind === 'rays') {
        const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
        g.addColorStop(0, 'rgba(255,252,232,0.95)');
        g.addColorStop(0.28, 'rgba(255,220,150,0.42)');
        g.addColorStop(1, 'rgba(255,170,90,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 256, 256);
        ctx.save();
        ctx.translate(128, 128);
        for (let i = 0; i < 12; i++) {
          ctx.rotate(Math.PI / 6);
          const rg = ctx.createLinearGradient(0, 0, 0, 126);
          rg.addColorStop(0, 'rgba(255,246,210,0.52)');
          rg.addColorStop(1, 'rgba(255,200,120,0)');
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.moveTo(-10, 0);
          ctx.lineTo(10, 0);
          ctx.lineTo(2, 126);
          ctx.lineTo(-2, 126);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      } else if (kind === 'streak') {
        const g = ctx.createLinearGradient(0, 128, 256, 128);
        g.addColorStop(0, 'rgba(120,220,255,0)');
        g.addColorStop(0.35, 'rgba(255,228,175,0.45)');
        g.addColorStop(0.5, 'rgba(255,252,240,0.92)');
        g.addColorStop(0.65, 'rgba(255,228,175,0.45)');
        g.addColorStop(1, 'rgba(120,220,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 114, 256, 28);
      } else if (kind === 'ring') {
        const g = ctx.createRadialGradient(128, 128, 60, 128, 128, 124);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(0.5, col);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(128, 128, 124, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.save();
        ctx.translate(128, 128);
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const x = Math.cos(a) * 96;
          const y = Math.sin(a) * 96;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        const g = ctx.createRadialGradient(0, 0, 8, 0, 0, 96);
        g.addColorStop(0, 'rgba(255,255,255,0.22)');
        g.addColorStop(0.85, col);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.flareTextures.push(tex);
      return tex;
    };

    const defs: Array<{ tex: THREE.CanvasTexture; offset: number; scale: number; maxOpacity: number }> = [
      { tex: makeTex('rays', '#ffe6a3'), offset: 1.0, scale: 7.2, maxOpacity: 0.24 },
      { tex: makeTex('streak', '#fff1c9'), offset: 1.0, scale: 9.0, maxOpacity: 0.16 },
      { tex: makeTex('hex', 'rgba(110,235,255,0.45)'), offset: 0.42, scale: 1.8, maxOpacity: 0.14 },
      { tex: makeTex('ring', 'rgba(255,190,115,0.42)'), offset: -0.35, scale: 2.5, maxOpacity: 0.12 },
      { tex: makeTex('hex', 'rgba(255,120,210,0.38)'), offset: -0.82, scale: 1.5, maxOpacity: 0.11 },
    ];
    for (const d of defs) {
      const mat = new THREE.SpriteMaterial({
        map: d.tex,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.renderOrder = 25;
      sprite.frustumCulled = false;
      sprite.visible = false;
      this.scene.add(sprite);
      this.flareSprites.push({ sprite, offset: d.offset, baseScale: d.scale, maxOpacity: d.maxOpacity });
    }
  }

  private initFloatingMotes() {
    const count = 220;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    const palette = [new THREE.Color('#ffe8a3'), new THREE.Color('#67e8f9'), new THREE.Color('#a7f3d0'), new THREE.Color('#f5d0fe')];
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 90;
      positions[i * 3 + 1] = 0.8 + Math.random() * 18;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 90;
      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      speeds[i] = 0.6 + Math.random() * 1.4;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.26,
      map: this.sparkTex ?? this.smokeTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.motePoints = new THREE.Points(geo, mat);
    this.motePoints.frustumCulled = false;
    this.motePositions = positions;
    this.moteSpeeds = speeds;
    this.scene.add(this.motePoints);
  }

  private updateAtmosphereFX(dt: number) {
    if (!this.player || !this.track) return;
    const p = this.player;

    // 1. Dynamic lights (intensity-only modulation — ZERO shader recompiles, zero per-frame array allocations!)
    const fx = Math.sin(p.heading);
    const fz = Math.cos(p.heading);

    if (this.playerHeadlightSpot) {
      const isNight = this.track.spec.isNight;
      this.playerHeadlightSpot.intensity = isNight ? 95 : 0;
      if (isNight) {
        this.playerHeadlightSpot.position.set(p.x + fx * 2.2, p.y + 0.78, p.z + fz * 2.2);
        this.playerHeadlightSpot.target.position.set(p.x + fx * 28, p.y - 0.35, p.z + fz * 28);
      }
    }

    if (this.nitroLight) {
      const superBoost = p.boostPadTimer > 0 || (this.driftBoostTimer > 0 && this.driftBoostStage === 2) || this.shockwaveTimer > 0;
      const active = p.nosActive || superBoost || this.driftBoostTimer > 0;
      if (active && this.phase === 'racing') {
        this.nitroLight.position.set(p.x - fx * 2.9, p.y + 0.72, p.z - fz * 2.9);
        const flicker = 0.86 + Math.sin(this.simTime * 48) * 0.14;
        this.nitroLight.color.set(superBoost ? '#ff8822' : '#00e5ff');
        this.nitroLight.intensity = (superBoost ? 14 : 9.5) * flicker;
      } else {
        this.nitroLight.intensity = THREE.MathUtils.damp(this.nitroLight.intensity, 0, 12, dt);
        if (this.nitroLight.intensity < 0.05) this.nitroLight.intensity = 0;
      }
    }

    const pl = this.projectileLights[0];
    if (pl) {
      const pr = this.projectiles[0];
      if (pr) {
        pl.position.set(pr.x, pr.y + 0.25, pr.z);
        pl.color.set(pr.kind === 'enemyBolt' ? '#ff2a5f' : pr.kind === 'star' ? '#fde047' : '#00f0ff');
        pl.intensity = 12;
      } else {
        pl.intensity = 0;
      }
    }

    const bl = this.boostPadLights[0];
    if (bl) {
      if (this.gameMode === 'traffic' || this.track.boostPads.length === 0) {
        bl.intensity = 0;
      } else {
        let nearestPad: (typeof this.track.boostPads)[number] | null = null;
        let bestDistSq = 3600;
        for (let i = 0; i < this.track.boostPads.length; i++) {
          const pad = this.track.boostPads[i];
          const distSq = (pad.pos.x - p.x) ** 2 + (pad.pos.z - p.z) ** 2;
          if (distSq < bestDistSq) {
            nearestPad = pad;
            bestDistSq = distSq;
          }
        }
        if (nearestPad) {
          const pulse = 0.75 + Math.sin(this.simTime * 7) * 0.25;
          bl.position.set(nearestPad.pos.x, nearestPad.pos.y + 1.5, nearestPad.pos.z);
          bl.color.set('#00e5ff');
          bl.intensity = (1 - Math.sqrt(bestDistSq) / 60) * 14 * pulse;
        } else {
          bl.intensity = 0;
        }
      }
    }

    if (this.policeStrobeLight) {
      let closest: PoliceUnit | null = null;
      let bestD = 55;
      for (let i = 0; i < this.policeUnits.length; i++) {
        const pol = this.policeUnits[i];
        if (!pol.active) continue;
        const d = Math.hypot(pol.mesh.position.x - p.x, pol.mesh.position.z - p.z);
        if (d < bestD) { bestD = d; closest = pol; }
      }
      if (closest) {
        this.policeStrobeLight.position.set(closest.mesh.position.x, closest.mesh.position.y + 2.3, closest.mesh.position.z);
        this.policeStrobeLight.color.set(closest.flashing ? '#ff1e38' : '#2563eb');
        this.policeStrobeLight.intensity = 15;
      } else {
        this.policeStrobeLight.intensity = 0;
      }
    }

    // 2. Floating dust motes (hidden in Traffic mode for pure clarity & max FPS)
    if (this.motePoints && this.motePositions && this.moteSpeeds) {
      this.motePoints.visible = this.gameMode !== 'traffic';
      if (this.motePoints.visible) {
        const pos = this.motePositions;
        const spd = this.moteSpeeds;
        const cx = p.x;
        const cy = p.y;
        const cz = p.z;
        for (let i = 0; i < spd.length; i++) {
          const bi = i * 3;
          pos[bi] += Math.sin(this.simTime * 0.9 + i) * dt * 0.45;
          pos[bi + 1] += Math.cos(this.simTime * 1.1 + i * 0.7) * dt * 0.32 * spd[i];
          const dx = pos[bi] - cx;
          const dy = pos[bi + 1] - cy;
          const dz = pos[bi + 2] - cz;
          if (dx > 45) pos[bi] -= 90; else if (dx < -45) pos[bi] += 90;
          if (dz > 45) pos[bi + 2] -= 90; else if (dz < -45) pos[bi + 2] += 90;
          if (dy > 18) pos[bi + 1] = cy + 0.8; else if (dy < 0.2) pos[bi + 1] = cy + 16;
        }
        this.motePoints.geometry.attributes.position.needsUpdate = true;
      }
    }

    // 3. Disable unoccluded giant sun lens-flare overlays during racing so turns toward the sun never flash/fog the screen
    if (this.flareSprites.length > 0 && !this.track.spec.isNight && this.phase === 'menu') {
      const sd = this.track.spec.sunDirection;
      _vecA.set(sd[0], sd[1], sd[2]).normalize();
      _vecB.copy(this.camera.position).addScaledVector(_vecA, 500);
      _vecC.copy(_vecB).project(this.camera);
      const inFront = _vecC.z < 1.0 && Math.abs(_vecC.x) < 1.2 && Math.abs(_vecC.y) < 1.2;
      void this.flareRaycaster;
      void this.flareFrameCounter;
      this.flareOccludedTarget = inFront && _vecC.y > -0.1 ? 1 : 0;
      this.flareOpacity = THREE.MathUtils.damp(this.flareOpacity, this.flareOccludedTarget, 7.5, dt);
      if (this.flareOpacity > 0.015 && inFront) {
        const edgeFade = 1 - Math.min(1, Math.hypot(_vecC.x, _vecC.y) * 0.65);
        for (const f of this.flareSprites) {
          const sx = _vecC.x * f.offset;
          const sy = _vecC.y * f.offset;
          _vecB.set(sx, sy, 0.5).unproject(this.camera);
          _vecB.sub(this.camera.position).normalize();
          f.sprite.position.copy(this.camera.position).addScaledVector(_vecB, 14);
          f.sprite.scale.setScalar(f.baseScale * (0.8 + edgeFade * 0.35));
          (f.sprite.material as THREE.SpriteMaterial).opacity = f.maxOpacity * this.flareOpacity * (0.45 + edgeFade * 0.55);
          f.sprite.visible = true;
        }
      } else {
        for (const f of this.flareSprites) f.sprite.visible = false;
      }
    } else {
      for (const f of this.flareSprites) f.sprite.visible = false;
    }
  }

  public loadTrack(trackId: TrackId) {
    // Traffic & Pursuit run exclusively inside the wide Tokyo Bay City Expressway
    const effectiveTrackId: TrackId =
      this.gameMode === 'traffic' || this.gameMode === 'pursuit' ? 'midnight' : trackId;
    const roadWidthOverride =
      this.gameMode === 'traffic' ? 42 : this.gameMode === 'pursuit' ? 34 : undefined;
    const isTraffic = this.gameMode === 'traffic';
    const isPursuit = this.gameMode === 'pursuit';
    const trackKey = `${effectiveTrackId}_${roadWidthOverride ?? 'std'}_${isTraffic ? 'traffic' : 'race'}`;

    this.currentTrackId = effectiveTrackId;

    // Skip destroying & rebuilding identical track geometry/textures/envMap when already loaded
    if (this.track && this.loadedTrackKey === trackKey) {
      const wantTrafficKey = `${trackKey}_${isTraffic ? '48' : isPursuit ? '18' : '8'}`;
      if (this.trafficBuiltKey !== wantTrafficKey) {
        this.rebuildTrafficCars();
        this.trafficBuiltKey = wantTrafficKey;
      } else {
        this.resetTrafficPositions();
      }
      const wantPoliceKey = `${trackKey}_${isPursuit ? '6' : '0'}`;
      if (this.policeBuiltKey !== wantPoliceKey) {
        this.rebuildPoliceUnits();
        this.policeBuiltKey = wantPoliceKey;
      } else {
        this.resetPoliceStates();
      }
      const wantExtrasKey = `${trackKey}_${isTraffic ? 'none' : 'full'}`;
      if (this.extrasBuiltKey !== wantExtrasKey) {
        this.rebuildTrackExtras();
        this.extrasBuiltKey = wantExtrasKey;
      } else {
        this.resetTrackExtrasStates();
      }
      this.emitHud();
      return;
    }

    if (this.track) {
      this.scene.remove(this.track.group);
      this.track.dispose();
      this.track = null;
    }

    this.track = buildTrack(
      effectiveTrackId,
      this.maxAnisotropy,
      this.planarReflection?.uniforms,
      this.roadWetnessUniform,
      this.roadTimeUniform,
      roadWidthOverride,
    );
    this.loadedTrackKey = trackKey;
    this.scene.add(this.track.group);
    this.weather = this.track.spec.isWet && !isTraffic && !isPursuit ? 'rain' : 'clear';
    this.roadWetnessUniform.value = this.weather === 'rain' ? 0.52 : this.track.spec.isWet ? 0.26 : 0.06;
    const baseElev = Math.round((Math.asin(Math.max(-1, Math.min(1, this.track.spec.sunDirection[1]))) * 180) / Math.PI);
    this.sunElevationDeg = baseElev;
    this.dayCyclePhase = this.track.spec.isNight ? 0.85 : 0.16;

    const wantTrafficKey = `${trackKey}_${isTraffic ? '48' : isPursuit ? '18' : '8'}`;
    if (this.trafficBuiltKey !== wantTrafficKey) {
      this.rebuildTrafficCars();
      this.trafficBuiltKey = wantTrafficKey;
    } else {
      this.resetTrafficPositions();
    }
    const wantPoliceKey = `${trackKey}_${isPursuit ? '6' : '0'}`;
    if (this.policeBuiltKey !== wantPoliceKey) {
      this.rebuildPoliceUnits();
      this.policeBuiltKey = wantPoliceKey;
    } else {
      this.resetPoliceStates();
    }
    const wantExtrasKey = `${trackKey}_${isTraffic ? 'none' : 'full'}`;
    if (this.extrasBuiltKey !== wantExtrasKey) {
      this.rebuildTrackExtras();
      this.extrasBuiltKey = wantExtrasKey;
    } else {
      this.resetTrackExtrasStates();
    }

    if (this.planarReflection) {
      const enableRefl = this.weather === 'rain' || (this.track.spec.isWet && !isTraffic);
      this.planarReflection.setEnabled(enableRefl);
      this.planarReflection.setStrength(this.weather === 'rain' ? 0.62 : enableRefl ? 0.42 : 0.0);
    }

    const spec = this.track.spec;
    this.scene.background = this.track.skyTexture;
    // Always keep scene.fog attached so switching Traffic mode NEVER flips USE_FOG and recompiles all 50+ shaders!
    // Density 0 yields mathematically zero fog (exp(0) = 1.0) for crystal-clear open-world visibility.
    this.scene.fog = this.fog;
    if (isTraffic) {
      this.fog.density = 0;
    } else {
      this.fog.color.set(spec.fogColor);
      this.fog.density = spec.fogDensity * 0.22;
      this.syncVolumetricFog();
    }

    this.renderer.toneMappingExposure = spec.exposure;
    this.hemiLight.color.set(spec.hemiSky);
    this.hemiLight.groundColor.set(spec.hemiGround);
    this.hemiLight.intensity = spec.hemiIntensity;
    this.sunLight.color.set(spec.sunColor);
    this.sunLight.intensity = spec.sunIntensity;
    this.sunDisc.visible = !spec.isNight;
    // Keep sun disc HDR controlled so UnrealBloomPass never washes the frame in white fog
    (this.sunDisc.material as THREE.SpriteMaterial).color
      .set(spec.sunColor)
      .multiplyScalar(spec.isNight ? 1.4 : 2.6);
    this.rimLight.color.set(spec.rimColor);
    this.rimLight.intensity = spec.rimIntensity;

    // Reuse cached PMREM cubemap per track (0ms on revisit & zero shader recompile!)
    this.rebuildTrackEnvironmentMap(spec);

    this.ssaoPass?.setSunDirection(spec.sunDirection);
    const wantCarsKey = `${isTraffic ? 1 : 4}_${spec.isNight ? 1 : 0}`;
    if (this.player && this.carsBuiltKey === wantCarsKey) {
      this.resetCarsToGrid();
    } else {
      this.rebuildCarsOnGrid();
      this.carsBuiltKey = wantCarsKey;
    }
    this.snapShowcaseCamera();
    this.motionBlurPass?.resetHistory();
    this.agxOutputPass?.resetHistory();
    this.emitHud();
  }

  private rebuildTrackEnvironmentMap(spec: TrackSpec) {
    if (!this.pmremGenerator) return;
    const cached = this.envRtCache.get(spec.id);
    if (cached) {
      this.trackEnvRT = cached;
      this.scene.environment = cached.texture;
      return;
    }
    const envScene = new THREE.Scene();

    // Sky hemisphere gradient dome reflecting overhead sky & horizon onto hood and windows
    const skyGeo = new THREE.SphereGeometry(50, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uTop: { value: new THREE.Color(spec.skyTop) },
        uHor: { value: new THREE.Color(spec.skyHorizon) },
        uGround: { value: new THREE.Color(spec.hemiGround).multiplyScalar(0.55) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vPos;
        void main() { vPos = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uHor;
        uniform vec3 uGround;
        varying vec3 vPos;
        void main() {
          float h = vPos.y;
          vec3 col = h >= 0.0 ? mix(uHor, uTop, pow(h, 0.65)) : mix(uHor * 0.48, uGround, clamp(-h * 2.2, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    // Dark asphalt strip bounce below car for crisp lower-door horizon reflections
    const stripGeo = new THREE.PlaneGeometry(18, 120);
    stripGeo.rotateX(-Math.PI / 2);
    const stripMat = new THREE.MeshBasicMaterial({ color: spec.isNight ? '#1c2438' : '#2f343d' });
    const strip = new THREE.Mesh(stripGeo, stripMat);
    strip.position.y = -4;
    envScene.add(strip);

    // Bright specular sun highlight panel so clearcoat paint flashes cleanly along fenders
    const sunPanelGeo = new THREE.CircleGeometry(7.5, 16);
    const sunPanelMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(spec.sunColor).multiplyScalar(spec.isNight ? 3.2 : 6.0),
    });
    const sunPanel = new THREE.Mesh(sunPanelGeo, sunPanelMat);
    sunPanel.position.set(spec.sunDirection[0] * 38, spec.sunDirection[1] * 38, spec.sunDirection[2] * 38);
    sunPanel.lookAt(0, 0, 0);
    envScene.add(sunPanel);

    const bakedRT = this.pmremGenerator.fromScene(envScene, 0.02);
    this.envRtCache.set(spec.id, bakedRT);
    this.trackEnvRT = bakedRT;
    this.scene.environment = bakedRT.texture;
    skyGeo.dispose();
    skyMat.dispose();
    stripGeo.dispose();
    stripMat.dispose();
    sunPanelGeo.dispose();
    sunPanelMat.dispose();
  }

  private syncVolumetricFog() {
    if (!this.volumetricFogPass || !this.track) return;
    const spec = this.track.spec;
    this.fog.density = this.gameMode === 'traffic' ? 0 : spec.fogDensity * 0.22;
    const density = spec.id === 'canyon' ? 0.00038 : spec.id === 'alpine' ? 0.00032 : spec.id === 'coastal' ? 0.00028 : 0.00036;
    const heightFalloff = spec.id === 'canyon' ? 0.12 : spec.id === 'alpine' ? 0.125 : spec.id === 'coastal' ? 0.13 : 0.135;
    const rayIntensity = spec.isNight ? 0.04 : 0.06;
    this.volumetricFogPass.setParams({
      fogColor: spec.fogColor,
      sunColor: spec.sunColor,
      sunDirection: spec.sunDirection,
      density,
      heightFalloff,
      rayIntensity,
      isNight: spec.isNight,
    });
  }

  public setCar(carId: CarId) {
    if (this.currentCarId === carId) return;
    this.currentCarId = carId;
    if (!this.player || !this.track) {
      this.rebuildCarsOnGrid();
    } else {
      this.swapPlayerCar(carId);
    }
    this.emitHud();
  }

  private createCarModel(
    spec: CarSpec,
    paintHex: string,
    accentHex: string,
    isPlayer: boolean,
    isNight: boolean,
  ): BuiltCar {
    if (hasLoadedGltfCar()) {
      try {
        return buildGltfSupercar(spec, paintHex, accentHex, isPlayer, isNight);
      } catch {
        // Safe fallback if GLB cloning ever fails on exotic browser
      }
    }
    return buildSupercar(spec, paintHex, accentHex, isPlayer, isNight);
  }

  public async warmupShaders(): Promise<void> {
    if (this.disposed || this.isSoftwareGl) return;
    try {
      const rAny = this.renderer as THREE.WebGLRenderer & {
        compileAsync?: (s: THREE.Scene, c: THREE.Camera) => Promise<unknown>;
      };
      if (typeof rAny.compileAsync === 'function') {
        await Promise.race([
          rAny.compileAsync(this.scene, this.camera),
          new Promise<void>((res) => window.setTimeout(res, 1500)),
        ]);
      } else {
        this.renderer.compile(this.scene, this.camera);
      }
    } catch {
      // Non-fatal; shaders compile lazily on first draw
    }
  }

  private swapPlayerCar(carId: CarId) {
    if (!this.player || !this.track) return;
    const playerSpec = CAR_SPECS.find((c) => c.id === carId)!;
    const swatch = PAINT_SWATCHES.find((s) => s.id === this.currentPaintId) ?? PAINT_SWATCHES[0];
    const isNight = this.track.spec.isNight;

    // Remove & dispose ONLY the player's car (leave all AI rivals + nameplates untouched!)
    const prevCar = this.player.car;
    this.scene.remove(prevCar.group);
    const nextCar = this.createCarModel(playerSpec, swatch.hex, swatch.accentHex, true, isNight);
    nextCar.setPaint(swatch.hex, swatch.metalness, swatch.roughness);
    nextCar.setPaintFinish(this.tuning.finish);
    nextCar.setStance(this.tuning.rideHeight, this.tuning.camberDeg, this.tuning.wheelOffset);
    nextCar.setAeroAndRim(this.tuning.spoilerStyle, this.tuning.rimStyle);
    nextCar.setPlateText(this.tuning.plateText);
    nextCar.setUnderglow(this.underglowEnabled, this.getUnderglowColor());
    nextCar.group.position.copy(prevCar.group.position);
    nextCar.group.rotation.copy(prevCar.group.rotation);
    this.scene.add(nextCar.group);
    prevCar.dispose();

    this.player.car = nextCar;
    this.player.spec = playerSpec;
    this.player.color = swatch.hex;
    this.player.accent = swatch.accentHex;
    this.player.nos = playerSpec.nosCapacity;

    if (this.motionBlurPass) {
      this.motionBlurPass.setDynamicObjects(
        this.racers.map((r) => ({ root: r.car.bodyTilt, isPlayer: r.isPlayer })),
      );
      this.motionBlurPass.resetHistory();
    }
  }

  public setPaint(paintId: string) {
    this.currentPaintId = paintId;
    const swatch = PAINT_SWATCHES.find((s) => s.id === paintId) ?? PAINT_SWATCHES[0];
    if (this.player) {
      this.player.color = swatch.hex;
      this.player.car.setPaint(swatch.hex, swatch.metalness, swatch.roughness);
      if (this.underglowEnabled) this.player.car.setUnderglow(true, this.getUnderglowColor());
    }
    this.emitHud();
  }

  public setDifficulty(diff: DifficultyId) {
    this.difficulty = diff;
  }

  public setTotalLaps(laps: number) {
    this.totalLaps = laps;
    this.emitHud();
  }

  public setUnderglow(enabled: boolean) {
    this.underglowEnabled = enabled;
    if (this.player) {
      this.player.car.setUnderglow(enabled, this.getUnderglowColor());
    }
    this.emitHud();
  }

  public setTuning(next: CarTuning) {
    this.tuning = { ...next };
    this.applyTuningToPlayer();
    this.emitHud();
  }

  private applyTuningToPlayer() {
    if (!this.player) return;
    this.player.car.setPaintFinish(this.tuning.finish);
    this.player.car.setStance(this.tuning.rideHeight, this.tuning.camberDeg, this.tuning.wheelOffset);
    this.player.car.setAeroAndRim(this.tuning.spoilerStyle, this.tuning.rimStyle);
    this.player.car.setPlateText(this.tuning.plateText);
  }

  public toggleWeather() {
    this.weather = this.weather === 'rain' ? 'clear' : 'rain';
    if (this.planarReflection) {
      this.planarReflection.setStrength(this.weather === 'rain' ? 0.98 : 0.72);
    }
    this.pushToast('Weather', this.weather === 'rain' ? 'Rain & Wet Roads' : 'Clear Skies', 'cyan', 1.5);
    this.emitHud();
  }

  public cycleRadio() {
    const station = this.audio.cycleRadioStation();
    this.pushToast('Radio', station, 'amber', 1.4);
    this.emitHud();
  }

  public toggleDayCycle() {
    this.dayCycleActive = !this.dayCycleActive;
    this.pushToast('Day/Night Cycle', this.dayCycleActive ? 'Live Progression' : 'Locked', 'amber', 1.5);
    this.emitHud();
  }

  public honkHorn() {
    this.audio.unlock();
    this.audio.playHorn();
    // Traffic cars flash blinkers and swerve out of your lane when honked at!
    if (this.player) {
      let moved = false;
      const maxLat = (this.track?.spec.roadWidth ?? 16.5) * 0.36;
      for (const tc of this.trafficCars) {
        const d = Math.hypot(tc.mesh.position.x - this.player.x, tc.mesh.position.z - this.player.z);
        if (d < 34) {
          const sign: -1 | 1 = tc.lateral >= this.player.lateral ? 1 : -1;
          tc.targetLateral = THREE.MathUtils.clamp(tc.lateral + sign * 3.4, -maxLat, maxLat);
          tc.blinkSide = sign;
          tc.laneTimer = 3.2;
          moved = true;
        }
      }
      if (moved) {
        this.pushToast('Horn!', 'Traffic Yielding', 'cyan', 1.0);
      }
    }
  }

  public triggerRewind(active: boolean) {
    this.rewinding = active;
  }

  public setSunElevation(deg: number) {
    this.sunElevationDeg = Math.max(4, Math.min(72, deg));
    if (!this.track) return;
    const rad = (this.sunElevationDeg * Math.PI) / 180;
    const base = this.track.spec.sunDirection;
    const horiz = Math.hypot(base[0], base[2]) || 1;
    const ch = Math.cos(rad);
    this.track.spec.sunDirection = [(base[0] / horiz) * ch, Math.sin(rad), (base[2] / horiz) * ch];
    this.ssaoPass?.setSunDirection(this.track.spec.sunDirection);
    this.syncVolumetricFog();
    this.emitHud();
  }

  public setPhotoMode(active: boolean, filter?: PhotoFilter) {
    this.photoMode = active;
    if (filter !== undefined) this.photoFilter = filter;
    this.applyCanvasFilter();
    if (active && this.player) {
      this.photoYaw = this.player.heading + 0.68;
      this.photoPitch = 0.24;
      this.photoDist = 6.5;
      this.audio.playShutter();
    }
    this.emitHud();
  }

  private applyCanvasFilter() {
    const f = this.photoFilter;
    this.renderer.domElement.style.filter =
      f === 'noir' ? 'grayscale(1) contrast(1.22)' :
      f === 'sunset' ? 'sepia(0.32) saturate(1.45) contrast(1.08)' :
      f === 'cyber' ? 'contrast(1.18) saturate(1.55) hue-rotate(-14deg)' : '';
  }

  private vibrate(ms: number | number[]) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch {
      // ignore unsupported devices
    }
  }

  private unlockAchievement(key: string, title: string, subtitle: string) {
    if (this.unlockedAchievements.has(key)) return;
    this.unlockedAchievements.add(key);
    this.activeAchievement = {
      id: ++this.achCounter,
      title,
      subtitle,
      expiresAt: this.simTime + 3.2,
    };
    this.audio.playAchievement();
    this.vibrate([24, 40, 24]);
  }

  private getUnderglowColor(): string {
    return this.track?.spec.isNight ? '#38bdf8' : this.track?.spec.accentColor ?? '#06b6d4';
  }

  public setTouchInput(partial: Partial<TouchInputState>) {
    this.audio.unlock();
    Object.assign(this.touch, partial);
  }

  private resetTouchInput() {
    this.touch.left = false;
    this.touch.right = false;
    this.touch.throttle = false;
    this.touch.brake = false;
    this.touch.drift = false;
    this.touch.nos = false;
  }

  public cycleCamera() {
    const order: CameraMode[] = ['chase', 'bumper', 'hood', 'interior'];
    this.cameraMode = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.motionBlurPass?.resetHistory();
    const label =
      this.cameraMode === 'chase' ? 'Chase View' :
      this.cameraMode === 'bumper' ? 'Bumper View' :
      this.cameraMode === 'hood' ? 'Hood View' : 'Cockpit Interior';
    this.pushToast('Camera', label, 'cyan', 1.4);
    this.emitHud();
  }

  public toggleMute() {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.isMuted());
    this.emitHud();
  }

  public setTempMuted(muted: boolean) {
    this.audio.setTempMuted(muted);
  }

  public setPaused(paused: boolean) {
    if (this.phase !== 'racing' && this.phase !== 'paused') return;
    this.phase = paused ? 'paused' : 'racing';
    if (paused) {
      this.keys.clear();
      this.resetTouchInput();
    } else {
      this.photoMode = false;
      this.photoFilter = 'none';
      this.applyCanvasFilter();
      this.lastTime = performance.now();
    }
    this.emitHud();
  }

  public returnToMenu() {
    this.phase = 'menu';
    this.photoMode = false;
    this.photoFilter = 'none';
    this.applyCanvasFilter();
    this.keys.clear();
    this.resetTouchInput();
    this.rewindBuffer = [];
    this.audio.update({ active: false, rpm: 0, throttle: 0, gear: '1', turboNorm: 0, nosActive: false, driftAmount: 0 });
    this.resetCarsToGrid();
    this.snapShowcaseCamera();
    this.motionBlurPass?.resetHistory();
    this.emitHud();
  }

  public startRace() {
    this.audio.unlock();
    // Ensure Traffic (42m ultra-wide) & Pursuit (34m wide) load inside the exclusive city expressway
    const desiredTrack: TrackId =
      this.gameMode === 'traffic' || this.gameMode === 'pursuit' ? 'midnight' : this.currentTrackId;
    const desiredWidth =
      this.gameMode === 'traffic' ? 42 : this.gameMode === 'pursuit' ? 34 : undefined;
    const isTraffic = this.gameMode === 'traffic';
    const wantKey = `${desiredTrack}_${desiredWidth ?? 'std'}_${isTraffic ? 'traffic' : 'race'}`;
    if (!this.track || this.loadedTrackKey !== wantKey) {
      this.loadTrack(desiredTrack);
    }
    this.resetCarsToGrid();
    if (this.gameMode === 'traffic') {
      // Open-world endless traffic: jump straight onto the live highway with zero race countdown
      this.phase = 'racing';
      this.countdownTimer = 0;
      this.lastCountdownBeep = 0;
    } else {
      this.phase = 'countdown';
      this.countdownTimer = 3.2;
      this.lastCountdownBeep = 4;
    }
    this.raceTime = 0;
    this.isNewBestLap = false;
    this.currentToast = null;
    this.rewindBuffer = [];
    this.currentLapGhost = [];
    this.oilTimer = 0;
    this.speedTrapCooldown = 0;
    this.heatPoints = 0;
    this.heatLevel = 0;
    this.heatCooldownTimer = 0;
    this.closestPoliceDist = 999;
    this.playerAirY = 0;
    this.playerAirVy = 0;
    this.playerAirtime = 0;
    this.playerOnGround = true;
    this.rampCooldown = 0;
    this.playerOffroad = false;
    this.playerHealth = 100;
    this.playerWrecked = false;
    this.wreckTimer = 0;
    this.spawnInvuln = 0;
    this.kills = 0;
    this.heldPower = null;
    this.coins = 0;
    this.driftCharge = 0;
    this.driftHoldSec = 0;
    this.driftStage = 0;
    this.driftBoostTimer = 0;
    this.driftBoostStage = 0;
    this.driftChain = 0;
    this.driftChainTimer = 0;
    this.driftChainMaxTimer = 5.5;
    this.shiftDrifting = false;
    this.fovPunch = 0;
    this.ultimateCharge = this.gameMode === 'traffic' ? 0 : 30;
    this.crystalsCollected = 0;
    this.megajumpActive = false;
    this.airRollAccum = 0;
    this.airPitchAccum = 0;
    this.airRollVisual = 0;
    this.airPitchVisual = 0;
    this.lockedRivalId = null;
    this.targetLockHud = null;
    this.incomingAttackHud = null;
    this.launchMeter = 0;
    this.launchStallTimer = 0;
    this.launchOverRevved = false;
    this.slipstreamCharge = 0;
    this.slipstreamCooldown = 0;
    this.sideBashDir = 0;
    this.sideBashTimer = 0;
    this.sideBashCooldown = 0;
    this.sideBashWindow = 0;
    this.hitstopTimer = 0;
    this.aerialTrickActive = 'none';
    this.aerialTrickProgress = 0;
    this.aerialTricksDone = 0;
    this.trickRollAngle = 0;
    this.trickSpinAngle = 0;
    this.lives = this.maxLives;
    this.trafficScore = 0;
    this.trafficCombo = 1;
    this.trafficComboTimer = 0;
    this.shockwaveTimer = 0;
    this.shockwaveCooldown = 0;
    this.shockwaveSpinAngle = 0;
    this.shieldTimer = 0;
    this.hyperTimer = 0;
    this.freezeTimer = 0;
    this.magnetTimer = 0;
    this.phaseTimer = 0;
    this.lightningTimer = 0;
    (Object.keys(this.powerCooldowns) as PowerId[]).forEach((k) => { this.powerCooldowns[k] = 0; });
    this.clearPowerVisuals();
    this.photoMode = false;
    this.photoFilter = 'none';
    this.applyCanvasFilter();
    this.clearSkidMarks();
    const wantTrafficKey = `${this.loadedTrackKey}_${isTraffic ? '48' : this.gameMode === 'pursuit' ? '18' : '8'}`;
    if (this.trafficBuiltKey !== wantTrafficKey) {
      this.rebuildTrafficCars();
      this.trafficBuiltKey = wantTrafficKey;
    } else {
      this.resetTrafficPositions();
    }
    const wantPoliceKey = `${this.loadedTrackKey}_${this.gameMode === 'pursuit' ? '6' : '0'}`;
    if (this.policeBuiltKey !== wantPoliceKey) {
      this.rebuildPoliceUnits();
      this.policeBuiltKey = wantPoliceKey;
    } else {
      this.resetPoliceStates();
    }
    const wantExtrasKey = `${this.loadedTrackKey}_${isTraffic ? 'none' : 'full'}`;
    if (this.extrasBuiltKey !== wantExtrasKey) {
      this.rebuildTrackExtras();
      this.extrasBuiltKey = wantExtrasKey;
    } else {
      this.resetTrackExtrasStates();
    }

    if (this.gameMode === 'pursuit') {
      this.heatPoints = 2;
      this.heatLevel = 2;
      this.heatCooldownTimer = 25;
      this.policeUnits.forEach((p, idx) => {
        p.active = true;
        p.mesh.visible = true;
        if (this.player) {
          p.trackT = (this.player.trackT - 0.032 - idx * 0.018 + 1) % 1;
          p.lateral = (idx % 2 === 0 ? -1 : 1) * (2.6 + Math.floor(idx / 2) * 1.4);
          p.speed = 32;
        }
      });
      this.pushToast('PURSUIT MODE', 'Evade or Smash Cops!', 'rose', 2.4);
    } else if (this.gameMode === 'traffic') {
      this.pushToast('OPEN WORLD TRAFFIC', 'Weave close to collect points!', 'cyan', 2.6);
    } else if (this.gameMode === 'multiplayer') {
      this.connectMultiplayerRoom(this.mpRoomCode, this.mpPlayerName);
      this.pushToast('MULTIPLAYER', `Room ${this.mpRoomCode}`, 'emerald', 2.2);
    }

    // Position camera tightly behind player for thrilling grid start
    if (this.player) {
      const fx = Math.sin(this.player.heading);
      const fz = Math.cos(this.player.heading);
      this.camPos.set(this.player.x - fx * 9.5, this.player.y + 3.6, this.player.z - fz * 9.5);
      this.camLook.set(this.player.x + fx * 6, this.player.y + 1.2, this.player.z + fz * 6);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
    }
    this.motionBlurPass?.resetHistory();
    this.emitHud();
  }

  public getTrackMinimapData() {
    if (!this.track) return { points: [] as Array<{ x: number; z: number }>, bounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 } };
    const pts: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < this.track.samples.length; i += 3) {
      const p = this.track.samples[i].pos;
      pts.push({ x: p.x, z: p.z });
    }
    return { points: pts, bounds: this.track.bounds };
  }

  public resetPlayerToTrack() {
    if (!this.player || !this.track) return;
    const s = this.track.samples[this.player.trackIdx];
    this.player.x = s.pos.x;
    this.player.y = s.pos.y;
    this.player.z = s.pos.z;
    this.player.heading = Math.atan2(s.tangent.x, s.tangent.z);
    this.player.roadBank = s.bank;
    this.player.vx = 0;
    this.player.vz = 0;
    this.player.speed = 0;
    this.player.lateralSpeed = 0;
    this.motionBlurPass?.resetHistory();
    this.pushToast('Track Reset', undefined, 'amber', 1.2);
  }

  private resetCarsToGrid() {
    if (!this.track) return;
    const expectedCount = this.gameMode === 'traffic' ? 1 : 1 + RIVAL_PROFILES.length;
    const wantCarsKey = `${expectedCount}_${this.track.spec.isNight ? 1 : 0}`;
    if (!this.player || this.racers.length !== expectedCount || this.carsBuiltKey !== wantCarsKey) {
      this.rebuildCarsOnGrid();
      this.carsBuiltKey = wantCarsKey;
      return;
    }

    const gridSlots: Array<{ t: number; lateral: number }> = [
      { t: 0.987, lateral: 3.1 },
      { t: 0.991, lateral: -3.1 },
      { t: 0.995, lateral: 3.1 },
      { t: 0.998, lateral: -3.1 },
    ];
    this.racers.forEach((r, idx) => {
      const slot = gridSlots[idx] ?? gridSlots[0];
      const s = this.track!.sampleAtT(slot.t);
      const x = s.pos.x + s.right.x * slot.lateral;
      const z = s.pos.z + s.right.z * slot.lateral;
      const y = s.pos.y + s.right.y * slot.lateral;
      const heading = Math.atan2(s.tangent.x, s.tangent.z);

      r.x = x; r.y = y; r.z = z; r.heading = heading;
      r.vx = 0; r.vz = 0; r.speed = 0; r.lateralSpeed = 0; r.steerAngle = 0; r.wheelSpin = 0;
      r.pitch = 0; r.roll = 0; r.roadBank = s.bank;
      r.rpm = 0.14; r.gear = '1'; r.gearNum = 1; r.turboNorm = 0;
      r.nos = r.spec.nosCapacity; r.nosActive = false; r.boostPadTimer = 0;
      r.drifting = false; r.driftScoreCurrent = 0; r.driftPointsTotal = 0; r.driftEmitTimer = 0;
      r.slipstream = false; r.topSpeedReached = 0;
      r.trackIdx = Math.floor(slot.t * this.track!.samples.length);
      r.trackT = slot.t; r.lateral = slot.lateral;
      r.lap = 1; r.maxSectorReached = -1; r.totalProgress = slot.t - 1;
      r.lapStartTime = 0; r.bestLapTime = null; r.finished = false; r.finishTime = 0; r.wrongWay = false;
      r.aiLaneOffset = slot.lateral; r.aiLaneTimer = 1.5 + idx * 0.9; r.aiNosTimer = 0;
      r.tireTempC = 66; r.tireWear = 0; r.brakeTempNorm = 0; r.aquaplane = 0;
      r.longG = 0; r.latG = 0; r.pitchVel = 0; r.rollVel = 0; r.yawRate = 0; r.backfireEvent = 0;
      r.stunTimer = 0; r.stunSpinAngle = 0; r.slowTimer = 0; r.bashedByPlayerTimer = 0;
      r.aiDriftSlip = 0; r.aiDriftHoldTimer = 0;
      r.prevSkidL = null; r.prevSkidR = null; r.hardBrakeEmitTimer = 0;

      r.car.group.visible = true;
      r.car.group.position.set(x, y, z);
      r.car.group.rotation.order = 'YXZ';
      r.car.group.rotation.set(0, heading, -s.bank);
      r.car.bodyTilt.rotation.set(0, 0, 0);
      if (!r.isPlayer) {
        this.drawRivalNameplate(r, idx + 1);
      }
    });
    this.updateStartLights(0);
    this.motionBlurPass?.resetHistory();
  }

  private resetTrafficPositions() {
    if (!this.track || this.trafficCars.length === 0) return;
    const roadW = this.track.spec.roadWidth;
    const isOpenTraffic = this.gameMode === 'traffic';
    const laneCount = isOpenTraffic ? 8 : this.gameMode === 'pursuit' ? 6 : 4;
    const laneOffsets = Array.from({ length: laneCount }, (_, idx) => {
      const f = (idx + 0.5) / laneCount - 0.5;
      return f * (roadW * 0.84);
    });
    const trafficCount = this.trafficCars.length;
    for (let i = 0; i < trafficCount; i++) {
      const tc = this.trafficCars[i];
      const startLat = laneOffsets[(i * 3) % laneOffsets.length];
      const rawT = (0.016 + (i / trafficCount) * 0.968) % 1;
      const sInit = this.track.sampleAtT(rawT);
      tc.trackT = rawT;
      tc.lateral = startLat;
      tc.targetLateral = startLat;
      tc.laneTimer = 2.8 + (i % 6) * 1.4;
      tc.speed = tc.baseSpeed;
      tc.yawOffset = 0;
      tc.braking = false;
      tc.nearMissed = false;
      tc.blinkSide = 0;
      tc.leftBlinkMat.color.set('#451a03');
      tc.rightBlinkMat.color.set('#451a03');
      tc.mesh.visible = true;
      tc.mesh.position.set(
        sInit.pos.x + sInit.right.x * startLat,
        sInit.pos.y + sInit.right.y * startLat,
        sInit.pos.z + sInit.right.z * startLat,
      );
      tc.mesh.rotation.order = 'YXZ';
      tc.mesh.rotation.set(0, Math.atan2(sInit.tangent.x, sInit.tangent.z), -sInit.bank);
    }
  }

  private resetPoliceStates() {
    for (const p of this.policeUnits) {
      p.active = false;
      p.mesh.visible = false;
      p.trackT = 0;
      p.lateral = 0;
      p.speed = 42;
      p.yawOffset = 0;
      p.flashing = false;
    }
  }

  private resetTrackExtrasStates() {
    for (const d of this.destructibles) {
      d.hit = false;
      d.vx = 0; d.vy = 0; d.vz = 0; d.spinX = 0; d.spinZ = 0;
      if (d.initX !== undefined && d.initY !== undefined && d.initZ !== undefined) {
        d.x = d.initX; d.y = d.initY; d.z = d.initZ;
        d.mesh.position.set(d.initX, d.initY, d.initZ);
      }
      d.mesh.rotation.set(0, 0, 0);
      d.mesh.visible = true;
    }
    for (const rock of this.fallingRocks) {
      rock.state = 'idle';
      rock.timer = 0;
      rock.vx = 0; rock.vy = 0; rock.vz = 0;
      rock.y = rock.roadY + 22;
      rock.mesh.visible = false;
      rock.warnRing.visible = false;
    }
    for (const gp of this.groundPickups) {
      gp.respawnTimer = 0;
      gp.group.visible = true;
    }
  }

  private rebuildCarsOnGrid() {
    this.clearCars();
    if (!this.track) return;

    const isNight = this.track.spec.isNight;
    const playerSpec = CAR_SPECS.find((c) => c.id === this.currentCarId)!;
    const swatch = PAINT_SWATCHES.find((s) => s.id === this.currentPaintId) ?? PAINT_SWATCHES[0];

    // Starting grid sits just behind start gantry (t ~ 0.985 to 0.994)
    const gridSlots: Array<{ t: number; lateral: number }> = [
      { t: 0.987, lateral: 3.1 },   // Player P4 staggered grid launch (fun overtakes right away!)
      { t: 0.991, lateral: -3.1 },  // Rival 1
      { t: 0.995, lateral: 3.1 },   // Rival 2
      { t: 0.998, lateral: -3.1 },  // Rival 3
    ];

    const configs = [
      {
        id: 'player',
        name: 'You',
        spec: playerSpec,
        color: swatch.hex,
        accent: swatch.accentHex,
        isPlayer: true,
        slot: gridSlots[0],
        personality: undefined as AiPersonality | undefined,
        personalityLabel: undefined as string | undefined,
      },
      ...(this.gameMode === 'traffic'
        ? []
        : RIVAL_PROFILES.map((rp, i) => ({
            id: rp.id,
            name: rp.name,
            spec: CAR_SPECS.find((c) => c.id === rp.carId)!,
            color: rp.color,
            accent: rp.accent,
            isPlayer: false,
            slot: gridSlots[i + 1],
            personality: rp.personality,
            personalityLabel: rp.personalityLabel,
          }))),
    ];

    configs.forEach((cfg, idx) => {
      const car = this.createCarModel(cfg.spec, cfg.color, cfg.accent, cfg.isPlayer, isNight);
      if (cfg.isPlayer) {
        car.setPaint(cfg.color, swatch.metalness, swatch.roughness);
        car.setPaintFinish(this.tuning.finish);
        car.setStance(this.tuning.rideHeight, this.tuning.camberDeg, this.tuning.wheelOffset);
        car.setAeroAndRim(this.tuning.spoilerStyle, this.tuning.rimStyle);
        car.setPlateText(this.tuning.plateText);
        car.setUnderglow(this.underglowEnabled, this.getUnderglowColor());
      }
      const s = this.track!.sampleAtT(cfg.slot.t);
      const x = s.pos.x + s.right.x * cfg.slot.lateral;
      const z = s.pos.z + s.right.z * cfg.slot.lateral;
      const y = s.pos.y + s.right.y * cfg.slot.lateral;
      const heading = Math.atan2(s.tangent.x, s.tangent.z);

      car.group.position.set(x, y, z);
      car.group.rotation.order = 'YXZ';
      car.group.rotation.y = heading;
      car.group.rotation.z = -s.bank;
      this.scene.add(car.group);

      let nameplateCanvas: HTMLCanvasElement | null = null;
      let nameplateTex: THREE.CanvasTexture | null = null;
      let nameplateSprite: THREE.Sprite | null = null;
      if (!cfg.isPlayer) {
        nameplateCanvas = document.createElement('canvas');
        nameplateCanvas.width = 256;
        nameplateCanvas.height = 64;
        nameplateTex = new THREE.CanvasTexture(nameplateCanvas);
        nameplateTex.colorSpace = THREE.SRGBColorSpace;
        const mat = new THREE.SpriteMaterial({
          map: nameplateTex,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          fog: false,
        });
        nameplateSprite = new THREE.Sprite(mat);
        nameplateSprite.position.set(0, 2.75, 0);
        nameplateSprite.scale.set(4.1, 1.02, 1);
        nameplateSprite.renderOrder = 12;
        car.group.add(nameplateSprite);
      }

      const state: RacerState = {
        id: cfg.id,
        name: cfg.name,
        spec: cfg.spec,
        color: cfg.color,
        accent: cfg.accent,
        isPlayer: cfg.isPlayer,
        car,
        x, y, z, heading,
        vx: 0, vz: 0, speed: 0, lateralSpeed: 0, steerAngle: 0, wheelSpin: 0,
        pitch: 0, roll: 0, roadBank: s.bank,
        rpm: 0.14, gear: '1', turboNorm: 0, nos: 100, nosActive: false, boostPadTimer: 0,
        drifting: false, driftScoreCurrent: 0, driftPointsTotal: 0, driftEmitTimer: 0,
        slipstream: false, topSpeedReached: 0,
        trackIdx: Math.floor(cfg.slot.t * this.track!.samples.length),
        trackT: cfg.slot.t,
        lateral: cfg.slot.lateral,
        lap: 1,
        maxSectorReached: -1, // Wait to cross start/finish cleanly first
        totalProgress: cfg.slot.t - 1, // Slightly behind 0 line
        lapStartTime: 0,
        bestLapTime: null,
        finished: false,
        finishTime: 0,
        wrongWay: false,
        aiLaneOffset: cfg.slot.lateral,
        aiLaneTimer: 1.5 + idx * 0.9,
        aiPaceMod:
          cfg.personality === 'speedster'
            ? 1.035
            : cfg.personality === 'basher'
              ? 0.995
              : 1.01,
        aiNosTimer: 0,
        tireTempC: 66,
        tireWear: 0,
        brakeTempNorm: 0,
        aquaplane: 0,
        longG: 0,
        latG: 0,
        pitchVel: 0,
        rollVel: 0,
        yawRate: 0,
        backfireEvent: 0,
        gearNum: 1,
        stunTimer: 0,
        stunSpinAngle: 0,
        slowTimer: 0,
        rivalFireCooldown:
          cfg.personality === 'tactician'
            ? 4.8 + idx * 1.4
            : cfg.personality === 'basher'
              ? 5.6 + idx * 1.6
              : 7.4 + idx * 1.8,
        bashedByPlayerTimer: 0,
        personality: cfg.personality,
        personalityLabel: cfg.personalityLabel,
        aiDriftSlip: 0,
        aiDriftHoldTimer: 0,
        aiLastBadgePos: -1,
        nameplateSprite,
        nameplateCanvas,
        nameplateTex,
        prevSkidL: null,
        prevSkidR: null,
        hardBrakeEmitTimer: 0,
      };
      if (!cfg.isPlayer) {
        this.drawRivalNameplate(state, idx + 1);
      }
      this.racers.push(state);
      if (cfg.isPlayer) this.player = state;
    });

    this.updateStartLights(0);
    if (this.motionBlurPass) {
      this.motionBlurPass.setDynamicObjects(
        this.racers.map((r) => ({ root: r.car.bodyTilt, isPlayer: r.isPlayer })),
      );
      this.motionBlurPass.resetHistory();
    }
  }

  private snapShowcaseCamera() {
    if (!this.player) return;
    this.menuOrbitAngle = this.player.heading + 0.58;
    const isPortrait = this.camera.aspect < 0.95;
    const rad = isPortrait ? 9.6 : 7.4;
    this.camera.position.set(
      this.player.x + Math.sin(this.menuOrbitAngle) * rad,
      this.player.y + (isPortrait ? 2.55 : 2.35),
      this.player.z + Math.cos(this.menuOrbitAngle) * rad
    );
    const rightX = Math.cos(this.menuOrbitAngle);
    const rightZ = -Math.sin(this.menuOrbitAngle);
    if (isPortrait) {
      this.camera.lookAt(this.player.x, this.player.y - 0.15, this.player.z);
    } else {
      this.camera.lookAt(this.player.x - rightX * 1.45, this.player.y + 0.85, this.player.z - rightZ * 1.45);
    }
  }

  private updateStartLights(state: number) {
    if (!this.track) return;
    this.track.startLightMeshes.forEach((bulb, i) => {
      const mat = bulb.material as THREE.MeshBasicMaterial;
      if (state === 0) mat.color.set('#1e293b');
      else if (state === 1) mat.color.set(i < 1 ? '#ef4444' : '#1e293b');
      else if (state === 2) mat.color.set(i < 2 ? '#ef4444' : '#1e293b');
      else if (state === 3) mat.color.set(i < 4 ? '#f59e0b' : '#1e293b');
      else if (state === 4) mat.color.set('#22c55e');
    });
  }

  private pushToast(label: string, detail: string | undefined, tone: HudToast['tone'], duration = 2.0) {
    this.currentToast = {
      id: ++this.toastCounter,
      label,
      detail,
      tone,
      expiresAt: this.simTime + duration,
    };
  }

  private startLoop() {
    this.stopLoop();
    this.lastTime = performance.now();
    const tick = () => {
      if (this.disposed) return;
      const now = performance.now();
      const rawDt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      const rawStepDt = Math.min(Math.max(rawDt, 0.001), 0.05);
      // Subtle slow-motion micro-hitstop on razor-thin near-misses!
      let timeScale = 1.0;
      if (this.nearMissTimer > 0) {
        this.nearMissTimer = Math.max(0, this.nearMissTimer - rawStepDt);
        timeScale = 0.45;
      }
      if (this.nearMissCooldown > 0) {
        this.nearMissCooldown = Math.max(0, this.nearMissCooldown - rawStepDt);
      }
      const dt = rawStepDt * timeScale;
      this.roadTimeUniform.value += rawStepDt;

      this.step(dt);
      this.updateAtmosphereFX(rawStepDt);
      // Planar reflection ONLY on wet asphalt / rain at 0.35x scale (and auto-paused if FPS drops below 30!)
      const wantsRefl =
        this.perfTier === 0 &&
        (this.weather === 'rain' || (Boolean(this.track?.spec.isWet) && this.gameMode !== 'traffic'));
      if (this.planarReflection && this.track && this.player && !this.isSoftwareGl && wantsRefl) {
        this.planarReflection.update(
          this.renderer,
          this.scene,
          this.camera,
          this.player.y,
          this.track.roadMesh,
          this.sunDisc,
        );
      }
      // Player car clearcoat, chrome & glass reflect cached track-matched PMREM scene.environment directly
      // (zero 6-face synchronous CubeCamera stall & zero ENVMAP_TYPE_CUBE shader recompile!)
      if (this.volumetricFogPass && this.player) {
        this.volumetricFogPass.setGroundY(this.player.y - 9.5);
        const fx = Math.sin(this.player.heading);
        const fz = Math.cos(this.player.heading);
        this.volumetricFogPass.setCarHeadlights(
          this.player.x,
          this.player.y,
          this.player.z,
          fx,
          fz,
          Boolean(this.track?.spec.isNight),
        );
      }
      if (this.motionBlurPass && this.player) {
        const speedNorm = Math.min(1, Math.abs(this.player.speed) / 88);
        const boosting = this.player.nosActive || this.player.boostPadTimer > 0;
        const active = this.phase === 'racing' && (speedNorm > 0.58 || boosting);
        const strength = (boosting ? 0.16 : 0.0) + Math.max(0, speedNorm - 0.58) * 0.26;
        this.motionBlurPass.setFrameState(rawStepDt, active, strength);
      }
      if (this.agxOutputPass && this.player) {
        const speedNorm = Math.min(1, Math.abs(this.player.speed) / 92);
        const boosting = this.player.nosActive || this.player.boostPadTimer > 0 || this.hyperTimer > 0 || this.driftBoostTimer > 0;
        const superBoost =
          this.shockwaveTimer > 0 ||
          this.hyperTimer > 0 ||
          this.player.boostPadTimer > 0 ||
          (this.driftBoostTimer > 0 && this.driftBoostStage === 2);
        this.agxOutputPass.setMotionState(speedNorm, boosting, rawStepDt, superBoost);
        this.agxOutputPass.setFreezeTint(this.freezeTimer > 0 ? Math.min(1, this.freezeTimer * 1.4) : 0);
      }
      if (this.gameMode === 'traffic') {
        // Ultra-fast direct crisp render in Open-World Traffic mode: zero fog, zero blur, maximum FPS!
        this.renderer.render(this.scene, this.camera);
      } else if (this.composer && !this.isSoftwareGl) {
        this.composer.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }

      // Automatic dynamic FPS governor: protect smooth FPS in both menu & race
      if (!this.isSoftwareGl && (this.phase === 'racing' || this.phase === 'countdown' || this.phase === 'menu')) {
        const ms = Math.min(200, Math.max(4, rawDt * 1000));
        this.emaFrameMs = this.emaFrameMs * 0.90 + ms * 0.10;
        this.perfCheckTimer += rawStepDt;
        if (this.perfCheckTimer >= 1.5) {
          this.perfCheckTimer = 0;
          if (this.emaFrameMs > 30 && this.perfTier < 2) {
            this.perfTier = (this.perfTier + 1) as 0 | 1 | 2;
            this.applyPerfTier();
          } else if (this.emaFrameMs < 18.0 && this.perfTier > 0) {
            this.perfTier = (this.perfTier - 1) as 0 | 1 | 2;
            this.applyPerfTier();
          }
        }
      }

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };
    this.frameId = requestAnimationFrame(tick);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.ALREADY_SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private stopLoop() {
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
  }

  private step(dt: number) {
    this.simTime += dt;

    if (this.track && this.player) {
      this.track.update(this.simTime, dt, _vecA.set(this.player.x, this.player.y, this.player.z));
    }

    // Texel-snapped directional sun shadow box (Upgrade #4): eliminates crawling/shimmering shadow edges!
    if (this.player && this.track) {
      const sd = this.track.spec.sunDirection;
      const texelSize = (38 * 2) / 1024;
      const sx = Math.round(this.player.x / texelSize) * texelSize;
      const sy = Math.round(this.player.y / texelSize) * texelSize;
      const sz = Math.round(this.player.z / texelSize) * texelSize;
      this.sunLight.target.position.set(sx, sy, sz);
      this.sunLight.position.set(sx + sd[0] * 185, sy + sd[1] * 185, sz + sd[2] * 185);
      this.sunLight.target.updateMatrixWorld();

      if (this.sunDisc.visible) {
        this.sunDisc.position.set(
          this.camera.position.x + sd[0] * 950,
          this.camera.position.y + sd[1] * 950,
          this.camera.position.z + sd[2] * 950
        );
      }
    }

    if (this.phase === 'menu') {
      // Majestic slow orbit around player car on the live 3D track
      if (this.player) {
        this.menuOrbitAngle += dt * 0.2;
        const isPortrait = this.camera.aspect < 0.95;
        const rad = isPortrait ? 9.6 : this.camera.aspect < 1.25 ? 8.2 : 7.4;
        const targetX = this.player.x + Math.sin(this.menuOrbitAngle) * rad;
        const targetZ = this.player.z + Math.cos(this.menuOrbitAngle) * rad;
        const targetY = this.player.y + (isPortrait ? 2.5 : 2.3) + Math.sin(this.simTime * 0.5) * 0.22;
        this.camera.position.lerp(_vecA.set(targetX, targetY, targetZ), 1 - Math.exp(-3.5 * dt));
        // On desktop/landscape shift look left so car sits open beside left rail.
        // On portrait mobile center car horizontally and look slightly lower so it sits above the docked card.
        const rightX = Math.cos(this.menuOrbitAngle);
        const rightZ = -Math.sin(this.menuOrbitAngle);
        if (isPortrait) {
          this.camera.lookAt(this.player.x, this.player.y - 0.15, this.player.z);
        } else {
          const shift = this.camera.aspect < 1.25 ? 0.95 : 1.45;
          this.camera.lookAt(this.player.x - rightX * shift, this.player.y + 0.85, this.player.z - rightZ * shift);
        }
        const portraitFovBoost = isPortrait ? Math.min(20, (0.95 - this.camera.aspect) * 32) : 0;
        this.currentFov = THREE.MathUtils.damp(this.currentFov, 48 + portraitFovBoost, 5, dt);
        this.camera.fov = this.currentFov;
        this.camera.updateProjectionMatrix();
      }
      this.updateParticles(dt);
      return;
    }

    if (this.phase === 'paused') {
      if (this.photoMode && this.player) {
        const tx = this.player.x + Math.sin(this.photoYaw) * Math.cos(this.photoPitch) * this.photoDist;
        const ty = this.player.y + 0.95 + Math.sin(this.photoPitch) * this.photoDist;
        const tz = this.player.z + Math.cos(this.photoYaw) * Math.cos(this.photoPitch) * this.photoDist;
        this.camera.position.set(tx, ty, tz);
        this.camera.lookAt(this.player.x, this.player.y + 0.8, this.player.z);
        this.camera.fov = 44;
        this.camera.updateProjectionMatrix();
      }
      return;
    }

    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const num = Math.ceil(this.countdownTimer);
      if (num < this.lastCountdownBeep && num >= 1 && num <= 3) {
        this.lastCountdownBeep = num;
        this.audio.playBeep(false);
        this.updateStartLights(4 - num);
      }
      // Rocket Start timing minigame — hold throttle into the sweet spot (0.62..0.88) right before GO!
      const revving = this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touch.throttle;
      if (revving) {
        if (this.countdownTimer > 1.9) {
          this.launchMeter = Math.min(1.0, this.launchMeter + dt * 0.62);
          if (this.launchMeter >= 0.96) this.launchOverRevved = true;
        } else {
          this.launchMeter = Math.min(1.0, this.launchMeter + dt * 0.78);
        }
      } else {
        this.launchMeter = Math.max(0, this.launchMeter - dt * 0.9);
        if (this.launchMeter < 0.75) this.launchOverRevved = false;
      }
      if (this.player) {
        this.player.rpm = THREE.MathUtils.damp(this.player.rpm, 0.16 + this.launchMeter * 0.82, 10, dt);
        this.player.turboNorm = THREE.MathUtils.damp(this.player.turboNorm, this.launchMeter * 0.92, 8, dt);
        const inSweetSpot = this.launchMeter >= 0.62 && this.launchMeter <= 0.88;
        this.player.car.setFlameIntensity(inSweetSpot ? 0.65 : this.launchMeter > 0.92 ? 0.85 : 0, inSweetSpot);
        this.audio.update({
          active: true, rpm: this.player.rpm, throttle: revving ? 0.95 : 0,
          gear: '1', turboNorm: this.player.turboNorm, nosActive: false, driftAmount: 0,
        });
      }
      // Emit countdown HUD smoothly at ~16Hz so the timing needle stays crisp without excessive re-renders
      this.hudEmitTimer += dt;
      if (this.hudEmitTimer >= 0.06) {
        this.hudEmitTimer = 0;
        this.emitHud();
      }
      if (this.countdownTimer <= 0) {
        this.phase = 'racing';
        this.updateStartLights(4);
        this.audio.playBeep(true);
        const inSweetSpot = this.launchMeter >= 0.62 && this.launchMeter <= 0.90 && !this.launchOverRevved;
        const stalled = this.launchOverRevved || this.launchMeter >= 0.96;
        if (this.player && inSweetSpot) {
          this.player.boostPadTimer = 1.4;
          this.driftBoostStage = 2;
          this.driftBoostTimer = 1.65;
          this.player.speed = 24;
          this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 15);
          this.fovPunch = Math.max(this.fovPunch, 12.5);
          this.cameraShake = Math.max(this.cameraShake, 0.28);
          this.addUltimateCharge(20);
          this.spawnExhaustShockwave(this.player, 2);
          this.audio.playDriftBoostRelease(2);
          this.vibrate([30, 20, 50]);
          this.pushToast('ROCKET START!', 'Instant Turbo Boost!', 'emerald', 1.9);
        } else if (this.player && stalled) {
          this.launchStallTimer = 1.05;
          this.player.speed = 0;
          this.cameraShake = Math.max(this.cameraShake, 0.24);
          this.audio.playCollision(0.5);
          for (let k = 0; k < 8; k++) {
            this.spawnSmoke(
              this.player.x + (Math.random() - 0.5) * 1.4,
              this.player.y + 0.35,
              this.player.z + (Math.random() - 0.5) * 1.4,
              (Math.random() - 0.5) * 3, 1.5 + Math.random() * 2, (Math.random() - 0.5) * 3,
              '#334155', 0.95
            );
          }
          this.pushToast('ENGINE STALL!', 'Over-revved too early', 'rose', 1.6);
        } else {
          this.pushToast('GO!', undefined, 'emerald', 1.0);
        }
        this.launchMeter = 0;
        this.launchOverRevved = false;
        this.emitHud();
      }
      this.updateCamera(dt);
      this.updateParticles(dt);
      return;
    }

    // Active racing OR post-finish cruising
    if (this.phase === 'racing') {
      this.raceTime += dt;
    }

    // Takedown slow-mo micro-shake scaling!
    let simDt = dt;
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dt);
      simDt = dt * 0.28;
    }
    if (this.launchStallTimer > 0) this.launchStallTimer = Math.max(0, this.launchStallTimer - dt);
    if (this.sideBashCooldown > 0) this.sideBashCooldown = Math.max(0, this.sideBashCooldown - dt);
    if (this.sideBashWindow > 0) this.sideBashWindow = Math.max(0, this.sideBashWindow - dt);
    if (this.slipstreamCooldown > 0) this.slipstreamCooldown = Math.max(0, this.slipstreamCooldown - dt);

    const worldDt = this.freezeTimer > 0 ? simDt * 0.26 : simDt;
    for (const r of this.racers) {
      if (r.isPlayer && !r.finished && this.phase === 'racing') {
        if (!this.playerWrecked) {
          this.updatePlayerRacer(r, simDt);
        } else {
          r.speed *= Math.max(0, 1 - simDt * 3.8);
          r.vx *= Math.max(0, 1 - simDt * 3.8);
          r.vz *= Math.max(0, 1 - simDt * 3.8);
        }
      } else {
        this.updateAIRacer(r, worldDt);
      }
      this.syncRacerTransform(r, r.isPlayer ? simDt : worldDt);
    }

    this.updatePowersAndProjectiles(dt);
    this.updateGroundPickups(dt);
    this.updateTrafficCars(worldDt);
    this.updatePoliceUnits(worldDt);
    this.updateFallingRocks(worldDt);
    this.updateDayNightCycle(dt);
    this.updateShockwaveAndMultiplayer(dt);
    if (this.phaseTimer <= 0 && !this.playerWrecked) {
      this.resolveCarCollisions();
    }
    this.updateCamera(dt);
    this.updateParticles(dt);
    this.updateLightRibbons(dt);

    // Smoothly transition road wetness & rain streaks with weather toggle
    const targetWet = this.weather === 'rain' ? 0.95 : (this.track?.spec.isWet ? 0.55 : 0.06);
    this.roadWetnessUniform.value = THREE.MathUtils.damp(this.roadWetnessUniform.value, targetWet, 0.9, dt);
    this.updateRain(dt);
    this.updateSkidMarks(dt);
    this.updateDestructibles(dt);
    this.updateGhostCar(dt);

    // 5-second Rewind playback (hold B key or HUD button)
    const wantRewind = this.phase === 'racing' && (this.keys.has('KeyB') || this.rewinding);
    if (wantRewind && this.player && this.rewindBuffer.length > 1) {
      const f = this.rewindBuffer.pop()!;
      this.player.x = f.x;
      this.player.y = f.y;
      this.player.z = f.z;
      this.player.heading = f.heading;
      this.player.vx = f.vx;
      this.player.vz = f.vz;
      this.player.speed = f.speed;
      this.player.lateralSpeed = f.lateralSpeed;
      this.player.pitch = f.pitch;
      this.player.roll = f.roll;
      this.player.nos = f.nos;
      this.player.rpm = f.rpm;
      this.player.gearNum = f.gearNum;
      this.player.gear = f.gearNum < 0 ? 'R' : String(f.gearNum);
      this.player.trackIdx = f.trackIdx;
      this.player.trackT = f.trackT;
      this.player.prevSkidL = null;
      this.player.prevSkidR = null;
      this.resetLightRibbons();
      this.raceTime = f.raceTime;
      this.syncRacerTransform(this.player, dt);
      this.updateCamera(dt);
      this.hudEmitTimer += dt;
      if (this.hudEmitTimer >= 0.05) {
        this.hudEmitTimer = 0;
        this.emitHud();
      }
      return;
    }

    // Expire toast & achievement popup
    if (this.currentToast && this.simTime > this.currentToast.expiresAt) {
      this.currentToast = null;
    }
    if (this.activeAchievement && this.simTime > this.activeAchievement.expiresAt) {
      this.activeAchievement = null;
    }

    // Update audio from player state + acoustic wall/tunnel reverb estimation
    if (this.player) {
      const roadHalf = (this.track?.spec.roadWidth ?? 17) * 0.5;
      const wallProximity = Math.min(1, Math.abs(this.player.lateral) / Math.max(1, roadHalf));
      const reverbWet = (this.track?.spec.isNight ? 0.24 : 0.08) + wallProximity * 0.16;
      const policeProx = this.heatLevel > 0 ? THREE.MathUtils.clamp(1 - this.closestPoliceDist / 115, 0, 1) : 0;
      this.audio.update({
        active: this.phase === 'racing' && !this.player.finished,
        rpm: this.player.rpm,
        throttle: (this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touch.throttle) ? 1 : 0,
        gear: this.player.gear,
        turboNorm: this.player.turboNorm,
        nosActive: this.player.nosActive || this.player.boostPadTimer > 0,
        driftAmount: this.player.drifting && this.playerOnGround ? Math.min(1, Math.abs(this.player.lateralSpeed) / 14) : 0,
        aquaplane: this.playerOnGround ? this.player.aquaplane : 0,
        reverbWet,
        backfire: this.lastBackfire,
        offroad: this.playerOffroad && this.playerOnGround ? Math.min(1, Math.abs(this.player.speed) / 28) : 0,
        policeProximity: policeProx,
        speedKmh: Math.abs(this.player.speed) * 3.6,
        airborne: !this.playerOnGround,
        finalLap: this.player.lap >= this.totalLaps && this.gameMode !== 'traffic',
      });
      this.lastBackfire = false;
    }

    // Throttle React HUD updates (~12 Hz) to eliminate compositor/re-render stutter while staying smooth
    this.hudEmitTimer += dt;
    if (this.hudEmitTimer >= 0.085) {
      this.hudEmitTimer = 0;
      this.emitHud();
    }
  }

  private updatePlayerRacer(r: RacerState, dt: number) {
    if (!this.track) return;

    const throttle = (this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touch.throttle) ? 1 : 0;
    const brake = (this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touch.brake) ? 1 : 0;
    const steerLeft = (this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touch.left) ? 1 : 0;
    const steerRight = (this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touch.right) ? 1 : 0;
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const spaceDrift = this.keys.has('Space') || this.touch.drift;
    const steerInput = steerLeft - steerRight;
    const isSteering = Math.abs(steerInput) > 0.08;

    // Shift + Steer initiates a latched Drift-to-Boost slide so counter-steering won't drop drift
    if (shiftHeld && isSteering) {
      this.shiftDrifting = true;
    } else if (!shiftHeld) {
      this.shiftDrifting = false;
    }
    const handbrake = spaceDrift || this.shiftDrifting;
    const clutchKick = this.keys.has('KeyF');
    const wantNos = this.keys.has('KeyN') || this.touch.nos || (shiftHeld && !isSteering && !this.shiftDrifting && !r.drifting);

    // Slipstream / Drafting (1.5s wind-tunnel pull -> Slingshot overtake boost!)
    r.slipstream = false;
    if (r.speed > 26 && this.slipstreamCooldown <= 0) {
      for (const other of this.racers) {
        if (other === r) continue;
        const dx = other.x - r.x;
        const dz = other.z - r.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 5 && dist < 38) {
          const fx = Math.sin(r.heading);
          const fz = Math.cos(r.heading);
          const dot = (dx * fx + dz * fz) / dist;
          if (dot > 0.90) {
            r.slipstream = true;
            this.slipstreamCharge = Math.min(1, this.slipstreamCharge + dt / 1.5);
            r.speed = Math.min(r.spec.topSpeedKmh / 3.6 + 10, r.speed + 6.5 * dt);
            r.nos = Math.min(r.spec.nosCapacity, r.nos + dt * 11);
            this.addUltimateCharge(dt * 4);
            // Visible wind-tunnel streak particles streaming past both sides
            if (Math.random() < 0.72) {
              const rx = Math.cos(r.heading);
              const rz = -Math.sin(r.heading);
              const side = Math.random() < 0.5 ? -1.45 : 1.45;
              this.spawnGlowParticle(
                r.x + fx * 3.8 + rx * side,
                r.y + 0.55 + Math.random() * 0.75,
                r.z + fz * 3.8 + rz * side,
                -fx * 24, 0, -fz * 24,
                this.slipstreamCharge > 0.75 ? '#38bdf8' : '#e0f2fe',
                0.34
              );
            }
            if (this.slipstreamCharge >= 1.0) {
              this.slipstreamCharge = 0;
              this.slipstreamCooldown = 1.8;
              this.driftBoostStage = 1;
              this.driftBoostTimer = Math.max(this.driftBoostTimer, 1.45);
              r.boostPadTimer = Math.max(r.boostPadTimer, 1.15);
              this.fovPunch = Math.max(this.fovPunch, 9.5);
              this.spawnExhaustShockwave(r, 1);
              this.audio.playDriftBoostRelease(1);
              this.vibrate(28);
              this.pushToast('SLINGSHOT BOOST!', 'Wind-Tunnel Surge!', 'cyan', 1.6);
            }
            break;
          }
        }
      }
    }
    if (!r.slipstream && this.slipstreamCharge > 0) {
      this.slipstreamCharge = Math.max(0, this.slipstreamCharge - dt * 0.55);
    }

    // Active Side-Bash lateral lunge impulse
    if (this.sideBashTimer > 0) {
      this.sideBashTimer = Math.max(0, this.sideBashTimer - dt);
      const rx = Math.cos(r.heading);
      const rz = -Math.sin(r.heading);
      const bashForce = 30 * (this.sideBashTimer / 0.24);
      r.vx += rx * this.sideBashDir * bashForce * dt * 4.5;
      r.vz += rz * this.sideBashDir * bashForce * dt * 4.5;
      r.lateralSpeed += this.sideBashDir * bashForce * dt * 4.5;
      if (Math.random() < 0.75) {
        this.spawnGlowParticle(
          r.x - rx * this.sideBashDir * 1.1, r.y + 0.45, r.z - rz * this.sideBashDir * 1.1,
          -rx * this.sideBashDir * 8, 1.8, -rz * this.sideBashDir * 8,
          '#fbbf24', 0.38
        );
      }
      if (this.sideBashTimer <= 0) this.sideBashDir = 0;
    }

    // Engine stall throttle cut after Rocket Start over-rev
    const effThrottle = this.launchStallTimer > 0 ? 0.14 : throttle;

    // Nitrous Oxide activation
    if (wantNos && r.nos > 1.5 && r.speed > 5) {
      r.nosActive = true;
      r.nos = Math.max(0, r.nos - dt * 24);
    } else {
      r.nosActive = false;
      r.nos = Math.min(r.spec.nosCapacity, r.nos + dt * 3.8);
    }
    if (r.boostPadTimer > 0) r.boostPadTimer = Math.max(0, r.boostPadTimer - dt);
    if (this.driftBoostTimer > 0) {
      this.driftBoostTimer = Math.max(0, this.driftBoostTimer - dt);
      if (this.driftBoostTimer <= 0) this.driftBoostStage = 0;
    }
    if (this.driftChainTimer > 0) {
      this.driftChainTimer = Math.max(0, this.driftChainTimer - dt);
      if (this.driftChainTimer <= 0) this.driftChain = 0;
    }
    this.fovPunch = THREE.MathUtils.damp(this.fovPunch, 0, 3.8, dt);

    // Independent 500Hz sub-stepped Pacejka MF6.2 + Coilover + Torsen LSD solver
    const simState: SimState = {
      x: r.x,
      z: r.z,
      heading: r.heading,
      vx: r.vx,
      vz: r.vz,
      speed: r.speed,
      lateralSpeed: r.lateralSpeed,
      yawRate: r.yawRate,
      steerAngle: r.steerAngle,
      rpm: r.rpm,
      gear: r.gearNum,
      turboNorm: r.turboNorm,
      pitch: r.pitch,
      roll: r.roll,
      pitchVel: r.pitchVel,
      rollVel: r.rollVel,
      tireTempC: r.tireTempC,
      tireWear: r.tireWear,
      brakeTempNorm: r.brakeTempNorm,
      aquaplane: r.aquaplane,
      longG: r.longG,
      latG: r.latG,
      backfireEvent: 0,
    };

    const wetFactor = this.roadWetnessUniform.value;
    const puddleWave = Math.sin(r.x * 0.14 + r.z * 0.11) * 0.5 + 0.5;
    if (this.oilTimer > 0) this.oilTimer = Math.max(0, this.oilTimer - dt);
    if (this.speedTrapCooldown > 0) this.speedTrapCooldown = Math.max(0, this.speedTrapCooldown - dt);

    stepVehicle500Hz(
      simState,
      r.spec,
      {
        throttle: effThrottle,
        brake,
        steerInput,
        handbrake,
        clutchKick,
        nosActive: r.nosActive,
        boostPadActive: r.boostPadTimer > 0,
        driftBoostStage: this.driftBoostTimer > 0 ? this.driftBoostStage : 0,
        slipstream: r.slipstream,
        manualMode: this.manualMode,
        shiftUpReq: this.shiftUpQueued,
        shiftDownReq: this.shiftDownQueued,
        wetFactor,
        puddleDepth: puddleWave,
        oilFactor: this.oilTimer > 0 ? Math.min(1, this.oilTimer) : 0,
        engineMult: 1 + this.tuning.engineLv * 0.07,
        turboMult: 1 + this.tuning.turboLv * 0.12,
        gripMult: 1 + this.tuning.tiresLv * 0.06,
        brakeMult: 1 + this.tuning.brakesLv * 0.09,
      },
      dt,
      this.physicsAcc,
    );
    this.revLimiting = Boolean(simState.revLimiting);
    this.shiftUpQueued = false;
    this.shiftDownQueued = false;

    r.x = simState.x;
    r.z = simState.z;
    r.heading = simState.heading;
    r.vx = simState.vx;
    r.vz = simState.vz;
    r.speed = simState.speed;
    r.lateralSpeed = simState.lateralSpeed;
    r.yawRate = simState.yawRate;
    r.steerAngle = simState.steerAngle;
    r.rpm = simState.rpm;
    r.gearNum = simState.gear;
    r.gear = simState.gear < 0 ? 'R' : String(simState.gear);
    r.turboNorm = simState.turboNorm;
    r.pitch = simState.pitch;
    r.roll = simState.roll;
    r.pitchVel = simState.pitchVel;
    r.rollVel = simState.rollVel;
    r.tireTempC = simState.tireTempC;
    r.tireWear = simState.tireWear;
    r.brakeTempNorm = simState.brakeTempNorm;
    r.aquaplane = simState.aquaplane;
    r.longG = simState.longG;
    r.latG = simState.latG;
    r.backfireEvent = simState.backfireEvent;
    if (simState.backfireEvent > 0.5) {
      this.lastBackfire = true;
    }

    const nfx = Math.sin(r.heading);
    const nfz = Math.cos(r.heading);
    const nrx = Math.cos(r.heading);
    const nrz = -Math.sin(r.heading);
    const forwardVel = r.speed;

    // Track projection, guardrail collision, banking elevation & boost pads
    this.handleTrackSurfaceAndBounds(r, dt);

    // 2-Stage Drift-to-Boost (Stage 1: 1.2s cyan-blue Mini-Turbo, Stage 2: 2.5s orange-magenta Super-Turbo)
    const slipAbs = Math.abs(r.lateralSpeed);
    const holdingDrift = handbrake && forwardVel > 13 && (r.drifting || Math.abs(steerInput) > 0.08);
    const isDrifting = (slipAbs > 4.2 || holdingDrift) && forwardVel > 13;
    if (isDrifting) {
      r.drifting = true;
      const prevStage = this.driftStage;
      const prevHold = this.driftHoldSec;
      this.driftHoldSec = Math.min(2.6, this.driftHoldSec + dt);
      this.driftCharge = Math.min(1, this.driftHoldSec / 2.5);
      this.driftStage = this.driftHoldSec >= 2.5 ? 2 : this.driftHoldSec >= 1.2 ? 1 : 0;

      // Refresh chain countdown while actively drifting so chaining corners feels fair
      if (this.driftChain > 0 && this.driftChainTimer > 0) {
        this.driftChainTimer = Math.min(this.driftChainMaxTimer, this.driftChainTimer + dt * 0.55);
      }

      // Stage-up burst + crisp synth chime at 1.2s and 2.5s
      if (this.driftStage > prevStage && (prevHold < 1.2 || prevHold < 2.5)) {
        const rearX = r.x - nfx * 1.4;
        const rearZ = r.z - nfz * 1.4;
        const stageColors = this.driftStage === 2 ? ['#ff5a00', '#ff1fa3'] : ['#00f0ff', '#38bdf8'];
        this.audio.playDriftStageChime(this.driftStage as 1 | 2);
        this.vibrate(this.driftStage === 2 ? 32 : 18);
        for (let k = 0; k < (this.driftStage === 2 ? 12 : 8); k++) {
          const s = k % 2 === 0 ? -0.95 : 0.95;
          this.spawnGlowParticle(
            rearX + nrx * s,
            r.y + 0.34,
            rearZ + nrz * s,
            -nfx * (5 + Math.random() * 5) + (Math.random() - 0.5) * 6,
            2.4 + Math.random() * 3.6,
            -nfz * (5 + Math.random() * 5) + (Math.random() - 0.5) * 6,
            stageColors[k % 2],
            this.driftStage === 2 ? 0.5 : 0.38
          );
        }
      }

      const cornerMult = Math.min(5, 1 + Math.floor(r.driftScoreCurrent / 350));
      const chainMult = Math.max(1, this.driftChain);
      const pts = Math.max(4.5, slipAbs) * 20 * cornerMult * dt;
      r.driftScoreCurrent += pts;
      r.nos = Math.min(r.spec.nosCapacity, r.nos + r.spec.nosRechargeRate * (this.driftStage === 2 ? 1.35 : 1.0) * dt);
      r.driftEmitTimer += dt;
      this.skidEmitTimer += dt;
      const carW = r.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
      const rearHalfTrack = carW * 0.495 + (r.isPlayer ? this.tuning.wheelOffset : 0);
      const rearX = r.x - nfx * 1.32;
      const rearZ = r.z - nfz * 1.32;
      const tireY = (this.playerOnGround ? r.y : r.y - this.playerAirY) + 0.036;
      if (this.playerOnGround && this.skidEmitTimer > 0.022) {
        this.skidEmitTimer = 0;
        const lx = rearX - nrx * rearHalfTrack;
        const lz = rearZ - nrz * rearHalfTrack;
        const rx = rearX + nrx * rearHalfTrack;
        const rz = rearZ + nrz * rearHalfTrack;
        this.placeSkidSegment(r, 'L', lx, tireY, lz, 0.68);
        this.placeSkidSegment(r, 'R', rx, tireY, rz, 0.68);
      }
      const sparkInterval = this.driftStage === 2 ? 0.028 : this.driftStage === 1 ? 0.036 : 0.048;
      if (this.playerOnGround && r.driftEmitTimer > sparkInterval) {
        r.driftEmitTimer = 0;
        const groundRef = r.y + 0.03;
        for (const s of [-rearHalfTrack, rearHalfTrack]) {
          const sx = rearX + nrx * s;
          const sz = rearZ + nrz * s;
          const sparkCol =
            this.driftStage === 2
              ? (Math.random() < 0.52 ? '#ff6a00' : '#ff1fa3')
              : this.driftStage === 1
                ? (Math.random() < 0.55 ? '#00f0ff' : '#38bdf8')
                : '#f8fafc';
          const sparkSize = this.driftStage === 2 ? 0.44 : this.driftStage === 1 ? 0.36 : 0.25;
          this.spawnGlowParticle(
            sx, r.y + 0.24, sz,
            -nfx * (7.2 + this.driftStage * 2.1) + (Math.random() - 0.5) * 4.5,
            2.1 + Math.random() * (2.6 + this.driftStage * 1.1),
            -nfz * (7.2 + this.driftStage * 2.1) + (Math.random() - 0.5) * 4.5,
            sparkCol, sparkSize, groundRef, 19.5, 0.5
          );
          if (this.driftStage === 2) {
            this.spawnGlowParticle(
              sx, r.y + 0.22, sz,
              -nfx * 10.5 + (Math.random() - 0.5) * 5.2,
              1.6 + Math.random() * 3.0,
              -nfz * 10.5 + (Math.random() - 0.5) * 5.2,
              Math.random() < 0.5 ? '#ff9d00' : '#ff36a3',
              0.32, groundRef, 20.0, 0.48
            );
          }
          // Stylized volumetric drift smoke: white -> cyan -> fiery orange
          const smokeCol =
            this.driftStage === 2
              ? (Math.random() < 0.55 ? '#ff7b00' : '#ff5500')
              : this.driftStage === 1
                ? (Math.random() < 0.55 ? '#22d3ee' : '#38bdf8')
                : '#f1f5f9';
          const smokeScale = this.driftStage === 2 ? 1.05 : this.driftStage === 1 ? 0.92 : 0.8;
          const smokeOpacity = this.driftStage === 2 ? 0.56 : this.driftStage === 1 ? 0.5 : 0.44;
          this.spawnSmoke(
            sx,
            r.y + 0.18,
            sz,
            -nfx * 1.8 + (Math.random() - 0.5) * 2.1,
            1.15 + Math.random() * 0.85,
            -nfz * 1.8 + (Math.random() - 0.5) * 2.1,
            smokeCol,
            smokeScale,
            smokeOpacity
          );
        }
      }
      void chainMult;
    } else {
      r.prevSkidL = null;
      r.prevSkidR = null;
      if (r.drifting && (r.driftScoreCurrent > 100 || this.driftStage > 0)) {
        const releasedStage = this.driftStage;
        const baseScore = Math.round(r.driftScoreCurrent);
        if (releasedStage === 1 || releasedStage === 2) {
          this.driftChain = Math.min(10, this.driftChain + 1);
          this.driftChainMaxTimer = releasedStage === 2 ? 6.0 : 5.2;
          this.driftChainTimer = this.driftChainMaxTimer;

          const chainBonusDur = Math.min(0.45, (this.driftChain - 1) * (releasedStage === 2 ? 0.1 : 0.06));
          const boostDur = (releasedStage === 2 ? 1.95 : 1.15) + chainBonusDur;
          this.driftBoostStage = releasedStage;
          this.driftBoostTimer = Math.max(this.driftBoostTimer, boostDur);
          r.boostPadTimer = Math.max(r.boostPadTimer, releasedStage === 2 ? 0.55 : 0.25);

          const chainNos = Math.min(16, (this.driftChain - 1) * 2);
          r.nos = Math.min(r.spec.nosCapacity, r.nos + (releasedStage === 2 ? 28 : 14) + chainNos);
          const totalScore = Math.round(baseScore * this.driftChain);
          r.driftPointsTotal += totalScore;

          // Camera FOV punch + kick + rear exhaust shockwave ring(s)
          this.fovPunch = Math.max(this.fovPunch, releasedStage === 2 ? 14.0 : 7.5);
          this.cameraShake = Math.max(this.cameraShake, releasedStage === 2 ? 0.24 : 0.12);
          this.lastBackfire = true;
          this.spawnExhaustShockwave(r, releasedStage);
          this.audio.playDriftBoostRelease(releasedStage);
          this.vibrate(releasedStage === 2 ? 42 : 24);

          const label = releasedStage === 2 ? 'SUPER-TURBO!' : 'MINI-TURBO!';
          const detail = this.driftChain >= 2 ? `×${this.driftChain} CHAIN · +${totalScore}` : `+${totalScore}`;
          this.pushToast(label, detail, releasedStage === 2 ? 'amber' : 'cyan', 1.6);
          if (totalScore >= 1500) {
            this.unlockAchievement('drift_king', 'Drift King', `${totalScore} pt drift combo`);
          }
        } else {
          r.driftPointsTotal += baseScore;
          this.pushToast('Drift', `+${baseScore}`, 'amber', 1.25);
        }
      }
      r.drifting = false;
      r.driftScoreCurrent = 0;
      this.driftHoldSec = 0;
      this.driftStage = 0;
      this.driftCharge = Math.max(0, this.driftCharge - dt * 3.0);
    }

    // Record 5-second rewind history at 20Hz
    this.rewindRecordTimer += dt;
    if (this.rewindRecordTimer >= 0.05) {
      this.rewindRecordTimer = 0;
      this.rewindBuffer.push({
        x: r.x, y: r.y, z: r.z, heading: r.heading,
        vx: r.vx, vz: r.vz, speed: r.speed, lateralSpeed: r.lateralSpeed,
        pitch: r.pitch, roll: r.roll, nos: r.nos, rpm: r.rpm, gearNum: r.gearNum,
        trackIdx: r.trackIdx, trackT: r.trackT, raceTime: this.raceTime,
      });
      if (this.rewindBuffer.length > 100) this.rewindBuffer.shift();
    }

    // Check oil slicks, speed trap gate, and achievements
    for (const op of this.oilPatches) {
      const dist = Math.hypot(r.x - op.x, r.z - op.z);
      if (dist < op.radius && this.oilTimer <= 0.1) {
        this.oilTimer = 1.15;
        this.vibrate(45);
        this.pushToast('Oil Slick!', 'Low Grip', 'rose', 1.3);
      }
    }
    if (this.speedTrapCooldown <= 0 && Math.abs(r.trackT - this.speedTrapT) < 0.008) {
      this.speedTrapCooldown = 8.0;
      const spd = Math.round(Math.abs(r.speed) * 3.6);
      this.audio.playShutter();
      this.vibrate(30);
      if (spd > this.speedTrapBest) {
        this.speedTrapBest = spd;
        this.pushToast('Speed Trap Record', `${spd} km/h`, 'cyan', 2.0);
      } else {
        this.pushToast('Speed Trap', `${spd} km/h`, 'amber', 1.6);
      }
      if (spd >= 185) {
        this.addHeat(spd >= 250 ? 1.45 : 0.85, 'Speeding Citation');
      }
      if (spd >= 260) {
        this.unlockAchievement('speed_trap', 'Radar Flash', `${spd} km/h at speed trap`);
      }
    }

    // Off-road gravel dust & wet-weather tire water-wake spray plumes
    this.sprayEmitTimer += dt;
    if (this.playerOnGround && Math.abs(forwardVel) > 16 && this.sprayEmitTimer > 0.065) {
      this.sprayEmitTimer = 0;
      const rearX = r.x - nfx * 1.4;
      const rearZ = r.z - nfz * 1.4;
      if (this.playerOffroad) {
        for (const s of [-0.92, 0.92]) {
          this.spawnSmoke(
            rearX + nrx * s, r.y + 0.14, rearZ + nrz * s,
            -nfx * 2.5 + (Math.random() - 0.5) * 1.8, 0.85 + Math.random() * 0.65, -nfz * 2.5 + (Math.random() - 0.5) * 1.8,
            '#9a7a56', 0.68
          );
        }
      } else if (this.weather === 'rain' || this.track.spec.isWet) {
        for (const s of [-0.96, 0.96]) {
          this.spawnSmoke(
            rearX + nrx * s, r.y + 0.12, rearZ + nrz * s,
            -nfx * 3.5 + (Math.random() - 0.5) * 1.4, 0.65 + Math.random() * 0.55, -nfz * 3.5 + (Math.random() - 0.5) * 1.4,
            '#cbd5e1', 0.55
          );
        }
      }
    }

    // Dynamic twin blue/orange Nitrous & Turbo exhaust flame particles
    if (r.nosActive || r.boostPadTimer > 0) {
      const exX = r.x - nfx * 2.55;
      const exZ = r.z - nfz * 2.55;
      for (const s of [-0.46, 0.46]) {
        if (Math.random() > 0.25) {
          const isOrange = r.boostPadTimer > 0 || Math.random() > 0.52;
          this.spawnGlowParticle(
            exX + nrx * s + (Math.random() - 0.5) * 0.14,
            r.y + 0.34 + (Math.random() - 0.5) * 0.08,
            exZ + nrz * s + (Math.random() - 0.5) * 0.14,
            -nfx * (9.5 + Math.random() * 4.5) + (Math.random() - 0.5) * 1.4,
            0.35 + Math.random() * 0.75,
            -nfz * (9.5 + Math.random() * 4.5) + (Math.random() - 0.5) * 1.4,
            isOrange ? '#fb923c' : '#38bdf8',
            0.46
          );
        }
      }
      this.cameraShake = THREE.MathUtils.damp(this.cameraShake, r.boostPadTimer > 0 ? 0.18 : 0.08, 14, dt);
    } else {
      const vib = Math.max(0, (Math.abs(forwardVel) - 65) / 95) * 0.024;
      this.cameraShake = THREE.MathUtils.damp(this.cameraShake, vib, 10, dt);
    }

    // Hard braking persistent skid marks & subtle white tire smoke
    const isHardBraking = this.playerOnGround && !holdingDrift && brake > 0 && forwardVel > 13.5;
    if (isHardBraking) {
      r.hardBrakeEmitTimer += dt;
      if (r.hardBrakeEmitTimer > 0.024) {
        r.hardBrakeEmitTimer = 0;
        const carW = r.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
        const rearHalfTrack = carW * 0.495 + (r.isPlayer ? this.tuning.wheelOffset : 0);
        const rxBack = r.x - nfx * 1.32;
        const rzBack = r.z - nfz * 1.32;
        const ty = r.y + 0.036;
        this.placeSkidSegment(r, 'L', rxBack - nrx * rearHalfTrack, ty, rzBack - nrz * rearHalfTrack, 0.56);
        this.placeSkidSegment(r, 'R', rxBack + nrx * rearHalfTrack, ty, rzBack + nrz * rearHalfTrack, 0.56);
        if (forwardVel > 20) {
          for (const s of [-rearHalfTrack, rearHalfTrack]) {
            this.spawnSmoke(
              rxBack + nrx * s,
              r.y + 0.16,
              rzBack + nrz * s,
              (Math.random() - 0.5) * 1.2,
              0.8 + Math.random() * 0.55,
              (Math.random() - 0.5) * 1.2,
              '#e2e8f0',
              0.68,
              0.38
            );
          }
        }
      }
    } else if (!holdingDrift) {
      r.hardBrakeEmitTimer = 0;
      r.prevSkidL = null;
      r.prevSkidR = null;
    }

    // Brake lights, reverse lights, amber turn signals, cherry-red glowing rotors & HDR flames
    const blinkOn = Math.floor(this.simTime * 2.8) % 2 === 0;
    r.car.setBraking(brake > 0 || handbrake);
    r.car.setReversing(r.gear === 'R');
    r.car.setIndicators(this.indicator, blinkOn);
    r.car.setBrakeTemp(r.brakeTempNorm);
    const flameStrength =
      r.boostPadTimer > 0 ? 1.35 :
      r.nosActive ? 1.05 :
      r.backfireEvent > 0.45 ? 0.55 :
      throttle > 0 && r.rpm > 0.92 ? 0.32 : 0;
    r.car.setFlameIntensity(flameStrength, r.boostPadTimer > 0 && !r.nosActive);

    const speedKmh = Math.abs(r.speed) * 3.6;
    if (speedKmh > r.topSpeedReached) r.topSpeedReached = speedKmh;
    if (speedKmh >= 300) {
      this.unlockAchievement('300_club', '300 km/h Club', 'Hypercar velocity unlocked');
    }
  }

  private updateAIRacer(r: RacerState, dt: number) {
    if (!this.track) return;
    const diffCfg = DIFFICULTY_CONFIG[this.difficulty];
    const samples = this.track.samples;
    const N = samples.length;
    const curSample = samples[r.trackIdx];
    const halfRoad = this.track.spec.roadWidth * 0.5;
    const personality = r.personality ?? 'tactician';

    // Look ahead along track spline (tacticians read corners slightly further ahead)
    const lookAheadBase = personality === 'tactician' ? 10 : 8;
    const lookAheadSteps = Math.max(lookAheadBase, Math.floor(r.speed * 0.5));
    const targetSample = samples[(r.trackIdx + lookAheadSteps) % N];

    // Baseline cruising lane changes
    r.aiLaneTimer -= dt;
    if (r.aiLaneTimer <= 0) {
      r.aiLaneTimer = 2.4 + Math.random() * 2.5;
      r.aiLaneOffset = (Math.random() - 0.5) * (this.track.spec.roadWidth * 0.54);
    }

    let desiredLane = r.aiLaneOffset;

    // 1. Decision-making: Actively aim for upcoming Boost Pads & Energy Crystals / Power Orbs
    let bestScore = Infinity;
    const seekBoostWeight = personality === 'speedster' ? 1.35 : 1.0;
    const seekCrystalWeight = personality === 'tactician' ? 1.4 : 1.0;
    const fwdX = curSample.tangent.x;
    const fwdZ = curSample.tangent.z;
    const rightX = curSample.right.x;
    const rightZ = curSample.right.z;

    for (const pad of this.track.boostPads) {
      const dx = pad.pos.x - r.x;
      const dz = pad.pos.z - r.z;
      const fwd = dx * fwdX + dz * fwdZ;
      if (fwd > 4 && fwd < 56) {
        const across = dx * rightX + dz * rightZ;
        if (Math.abs(across) < halfRoad * 0.92) {
          const score = fwd / seekBoostWeight + Math.abs(across) * 0.6;
          if (score < bestScore) {
            bestScore = score;
            desiredLane = THREE.MathUtils.clamp(pad.lateral, -halfRoad * 0.72, halfRoad * 0.72);
          }
        }
      }
    }

    for (const gp of this.groundPickups) {
      if (gp.respawnTimer > 0) continue;
      if (gp.kind !== 'crystal' && gp.kind !== 'power') continue;
      const dx = gp.x - r.x;
      const dz = gp.z - r.z;
      const dSq = dx * dx + dz * dz;
      // Collect crystal/power orb when AI drives through it
      if (dSq < 9.6 && Math.abs(r.y - gp.baseY) < 4.2 && this.phase === 'racing') {
        gp.respawnTimer = gp.kind === 'power' ? 6.5 : 8.5;
        gp.group.visible = false;
        if (gp.kind === 'crystal') {
          r.aiNosTimer = Math.max(r.aiNosTimer, 1.35);
          r.boostPadTimer = Math.max(r.boostPadTimer, 0.55);
          this.spawnGlowParticle(gp.x, gp.baseY + 0.9, gp.z, 0, 3.0, 0, '#22d3ee', 0.65);
        } else {
          r.boostPadTimer = Math.max(r.boostPadTimer, 1.0);
          r.rivalFireCooldown = Math.max(0.4, r.rivalFireCooldown - 2.2);
          this.spawnGlowParticle(gp.x, gp.baseY + 1.0, gp.z, 0, 3.2, 0, '#f472b6', 0.65);
        }
        continue;
      }
      if (dSq < 2500) {
        const fwd = dx * fwdX + dz * fwdZ;
        if (fwd > 4 && fwd < 50) {
          const across = dx * rightX + dz * rightZ;
          if (Math.abs(across) < halfRoad * 0.88) {
            const weight = gp.kind === 'crystal' ? seekCrystalWeight : 1.15;
            const score = fwd / weight + Math.abs(across) * 0.7;
            if (score < bestScore) {
              bestScore = score;
              desiredLane = THREE.MathUtils.clamp(r.lateral + across, -halfRoad * 0.72, halfRoad * 0.72);
            }
          }
        }
      }
    }

    // Basher personality: contest & crowd the player aggressively when side-by-side
    if (
      personality === 'basher' &&
      this.phase === 'racing' &&
      this.player &&
      !this.playerWrecked &&
      r.stunTimer <= 0 &&
      r.slowTimer <= 0
    ) {
      const dxp = this.player.x - r.x;
      const dzp = this.player.z - r.z;
      const dp = Math.hypot(dxp, dzp);
      const along = dxp * fwdX + dzp * fwdZ;
      if (dp < 16 && Math.abs(along) < 5.5) {
        desiredLane = THREE.MathUtils.clamp(this.player.lateral, -halfRoad * 0.75, halfRoad * 0.75);
      }
    }

    const tx = targetSample.pos.x + targetSample.right.x * desiredLane;
    const tz = targetSample.pos.z + targetSample.right.z * desiredLane;

    const desiredHeading = Math.atan2(tx - r.x, tz - r.z);
    let angleDiff = desiredHeading - r.heading;
    while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

    // 2. Corner Drifting: AI slides around sharp curves with sparks & mini-boost on exit
    const sharpCurve = Math.abs(targetSample.curvature) > 0.044 || Math.abs(angleDiff) > 0.24;
    const canDrift = this.phase === 'racing' && r.speed > 22 && r.stunTimer <= 0 && sharpCurve;
    if (canDrift) {
      const dir = angleDiff >= 0 ? 1 : -1;
      r.aiDriftSlip = THREE.MathUtils.damp(r.aiDriftSlip, dir * 0.34, 6.5, dt);
      r.aiDriftHoldTimer += dt;
      r.drifting = true;
      r.driftEmitTimer -= dt;
      if (r.driftEmitTimer <= 0) {
        r.driftEmitTimer = 0.06;
        const carW = r.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
        const rearHalfTrack = carW * 0.495;
        const backX = r.x - Math.sin(r.heading) * 1.32;
        const backZ = r.z - Math.cos(r.heading) * 1.32;
        const rx = Math.cos(r.heading) * rearHalfTrack;
        const rz = -Math.sin(r.heading) * rearHalfTrack;
        const aiStage = r.aiDriftHoldTimer > 2.2 ? 2 : r.aiDriftHoldTimer > 1.0 ? 1 : 0;
        const sparkColor = aiStage === 2 ? '#ff6a00' : aiStage === 1 ? '#22d3ee' : '#f8fafc';
        const smokeColor = aiStage === 2 ? '#ff7b00' : aiStage === 1 ? '#38bdf8' : '#e2e8f0';
        this.placeSkidSegment(r, 'L', backX - rx, r.y + 0.036, backZ - rz, 0.56);
        this.placeSkidSegment(r, 'R', backX + rx, r.y + 0.036, backZ + rz, 0.56);
        this.spawnSmoke(backX + rx, r.y + 0.18, backZ + rz, 0, 0.85, 0, smokeColor, 0.72, 0.42);
        this.spawnSmoke(backX - rx, r.y + 0.18, backZ - rz, 0, 0.85, 0, smokeColor, 0.72, 0.42);
        this.spawnGlowParticle(backX + rx, r.y + 0.25, backZ + rz, (Math.random() - 0.5) * 4, 2.2, (Math.random() - 0.5) * 4, sparkColor, 0.30, r.y + 0.03, 19.5, 0.48);
        this.spawnGlowParticle(backX - rx, r.y + 0.25, backZ - rz, (Math.random() - 0.5) * 4, 2.2, (Math.random() - 0.5) * 4, sparkColor, 0.30, r.y + 0.03, 19.5, 0.48);
      }
    } else {
      r.prevSkidL = null;
      r.prevSkidR = null;
      if (r.aiDriftHoldTimer > 0.75 && this.phase === 'racing') {
        r.boostPadTimer = Math.max(r.boostPadTimer, r.aiDriftHoldTimer > 1.4 ? 1.05 : 0.65);
      }
      r.aiDriftHoldTimer = 0;
      r.drifting = false;
      r.aiDriftSlip = THREE.MathUtils.damp(r.aiDriftSlip, 0, 8.5, dt);
    }

    const steer = THREE.MathUtils.clamp(angleDiff * 2.65, -1, 1);
    r.steerAngle = THREE.MathUtils.damp(r.steerAngle, steer * 0.44, 9.5, dt);
    const turnGain = canDrift ? 1.24 : 1.06;
    r.heading += steer * r.spec.handling * turnGain * Math.min(1, Math.abs(r.speed) / 10) * dt;

    // 3. Smart dynamic rubber-banding relative to player (tightens on final lap)
    let rubber = 1.0;
    if (this.player && !r.finished && this.phase === 'racing') {
      const gap = this.player.totalProgress - r.totalProgress;
      const finalLapMult = this.player.lap >= this.totalLaps ? 1.18 : 1.0;
      const personalityBand = personality === 'speedster' ? 1.1 : personality === 'basher' ? 1.05 : 1.0;
      rubber = THREE.MathUtils.clamp(
        1 + gap * 2.9 * diffCfg.rubberBand * finalLapMult * personalityBand,
        0.84,
        1.34,
      );
    }

    // Tacticians carry noticeably more speed through bends
    const curveFactor = personality === 'tactician' ? 1.05 : 1.42;
    const curveSlow = 1 - Math.min(0.18, Math.abs(targetSample.curvature) * curveFactor);
    const desiredSpeedMs = (r.spec.topSpeedKmh / 3.6) * diffCfg.aiPace * r.aiPaceMod * rubber * curveSlow;

    // Smart AI Nitrous bursts on straights, corner exits, and when trailing
    if (r.aiNosTimer > 0) {
      r.aiNosTimer -= dt;
      r.nosActive = true;
    } else if (
      this.phase === 'racing' &&
      Math.abs(targetSample.curvature) < 0.042 &&
      Math.random() < diffCfg.aiNosRate * dt * (rubber > 1.03 ? 1.25 : 0.55) * (personality === 'speedster' ? 1.28 : 1.0)
    ) {
      r.aiNosTimer = (personality === 'speedster' ? 2.4 : 1.9) + Math.random() * 0.9;
      r.nosActive = true;
    } else {
      r.nosActive = false;
    }

    // Combat status timers: Stun spin-out (Plasma Cannon / Shield Bash) & 50% EMP/Freeze slow
    if (r.bashedByPlayerTimer > 0) r.bashedByPlayerTimer = Math.max(0, r.bashedByPlayerTimer - dt);
    let combatSpeedMult = 1.0;
    if (r.stunTimer > 0) {
      r.stunTimer = Math.max(0, r.stunTimer - dt);
      r.stunSpinAngle += dt * 11.5;
      combatSpeedMult = 0.22;
      if (Math.random() < 0.35) {
        this.spawnGlowParticle(
          r.x + (Math.random() - 0.5) * 1.4, r.y + 0.9, r.z + (Math.random() - 0.5) * 1.4,
          (Math.random() - 0.5) * 5, 2.2 + Math.random() * 2.5, (Math.random() - 0.5) * 5,
          '#00f0ff', 0.34
        );
      }
      if (r.stunTimer === 0) r.stunSpinAngle = 0;
    } else if (r.stunSpinAngle !== 0) {
      r.stunSpinAngle = 0;
    }
    if (r.slowTimer > 0) {
      r.slowTimer = Math.max(0, r.slowTimer - dt);
      combatSpeedMult = Math.min(combatSpeedMult, 0.50); // 50% speed slow for 3 seconds!
      if (Math.random() < 0.28) {
        this.spawnGlowParticle(
          r.x + (Math.random() - 0.5) * 1.6, r.y + 0.75, r.z + (Math.random() - 0.5) * 1.6,
          (Math.random() - 0.5) * 2.5, 1.4 + Math.random() * 2.0, (Math.random() - 0.5) * 2.5,
          '#7dd3fc', 0.32
        );
      }
    }

    // 4. Tactical offensive LOS firing — tags projectile with rival name for player warning banner
    if (this.phase === 'racing' && this.player && !this.playerWrecked && r.stunTimer <= 0 && r.slowTimer <= 0) {
      r.rivalFireCooldown -= dt;
      if (r.rivalFireCooldown <= 0) {
        r.rivalFireCooldown =
          personality === 'tactician'
            ? 6.2 + Math.random() * 3.6
            : personality === 'basher'
              ? 6.8 + Math.random() * 3.8
              : 9.0 + Math.random() * 4.5;
        const dxp = this.player.x - r.x;
        const dzp = this.player.z - r.z;
        const dp = Math.hypot(dxp, dzp);
        const fwdDot = (dxp * Math.sin(r.heading) + dzp * Math.cos(r.heading)) / Math.max(0.1, dp);
        if (dp > 14 && dp < 95 && fwdDot > 0.78) {
          this.ensurePowerAssets();
          const mesh = new THREE.Mesh(this.boltGeo!, this.enemyBoltMat!);
          const bx = r.x + Math.sin(r.heading) * 2.5;
          const by = r.y + 0.65;
          const bz = r.z + Math.cos(r.heading) * 2.5;
          mesh.position.set(bx, by, bz);
          mesh.rotation.y = Math.atan2(dxp, dzp);
          this.scene.add(mesh);
          const bSpd = Math.max(72, Math.abs(this.player.speed) + 30);
          this.projectiles.push({
            mesh,
            kind: 'enemyBolt',
            x: bx,
            y: by,
            z: bz,
            vx: (dxp / dp) * bSpd,
            vy: 0,
            vz: (dzp / dp) * bSpd,
            life: 2.35,
            homing: true,
            fromName: r.name,
          });
          this.audio.playPlasmaShot();
        }
      }
    }

    const boostMult = (r.nosActive ? 1.26 : 1.0) * (r.boostPadTimer > 0 ? 1.32 : 1.0) * combatSpeedMult;
    if (r.boostPadTimer > 0) r.boostPadTimer = Math.max(0, r.boostPadTimer - dt);

    r.speed = THREE.MathUtils.damp(r.speed, desiredSpeedMs * boostMult, r.speed < desiredSpeedMs ? 2.6 : 4.2, dt);
    r.vx = Math.sin(r.heading) * r.speed;
    r.vz = Math.cos(r.heading) * r.speed;
    r.lateralSpeed = 0;

    r.x += r.vx * dt;
    r.z += r.vz * dt;

    this.handleTrackSurfaceAndBounds(r, dt);
    this.updateGearAndRpm(r);
    r.car.setFlameIntensity(r.nosActive || r.boostPadTimer > 0 ? 0.9 : 0, r.boostPadTimer > 0);
    r.car.setBraking((Math.abs(targetSample.curvature) > 0.08 && !r.drifting) || r.slowTimer > 0 || r.stunTimer > 0);
  }

  private handleTrackSurfaceAndBounds(r: RacerState, dt: number) {
    if (!this.track) return;
    const prevT = r.trackT;
    const proj = this.track.projectOntoTrack(r.x, r.z, r.trackIdx);
    r.trackIdx = proj.index;
    r.trackT = proj.sample.t;
    r.lateral = proj.lateral;

    // Ground smoothly on banked road surface height + stunt jump ballistic arc
    const roadY = proj.sample.pos.y + proj.sample.right.y * proj.lateral;
    if (r.isPlayer) {
      this.rampCooldown = Math.max(0, this.rampCooldown - dt);
      this.wallDamageCooldown = Math.max(0, this.wallDamageCooldown - dt);
      const roadHalf = this.track.spec.roadWidth * 0.5;
      this.playerOffroad = Math.abs(proj.lateral) > roadHalf * 0.78 && this.playerOnGround;
      if (this.playerOffroad && Math.abs(r.speed) > 8) {
        r.speed *= Math.pow(0.76, dt);
      }

      // Check stunt ramp launch triggers
      if (this.playerOnGround && this.rampCooldown <= 0 && r.speed > 26) {
        for (const ramp of this.stuntRamps) {
          const dx = r.x - ramp.x;
          const dz = r.z - ramp.z;
          const along = Math.abs(dx * ramp.tangentX + dz * ramp.tangentZ);
          const across = Math.abs(dx * ramp.rightX + dz * ramp.rightZ);
          if (along < ramp.halfLength && across < ramp.halfWidth) {
            this.playerOnGround = false;
            this.playerAirY = 0.22;
            this.playerAirVy = THREE.MathUtils.clamp(r.speed * 0.24, 7.5, 16.5);
            this.playerAirtime = 0;
            this.rampCooldown = 1.6;
            r.pitch = -0.18;
            this.audio.playJumpTakeoff();
            this.vibrate(25);
            this.pushToast('Airborne!', 'Stunt Jump', 'cyan', 1.1);
            break;
          }
        }
      }

      if (!this.playerOnGround) {
        this.playerAirtime += dt;
        this.playerAirVy -= (this.megajumpActive ? 18.8 : 20.5) * dt;
        this.playerAirY += this.playerAirVy * dt;

        // Animated 360° Ramp Aerial Trick (Barrel Roll or Flat Spin)
        if (this.aerialTrickActive !== 'none') {
          this.aerialTrickProgress += dt / 0.52;
          const pFrac = Math.min(1, this.aerialTrickProgress);
          const angle = pFrac * Math.PI * 2;
          if (this.aerialTrickActive === 'rollLeft') {
            this.trickRollAngle = -angle;
          } else if (this.aerialTrickActive === 'rollRight') {
            this.trickRollAngle = angle;
          } else {
            this.trickSpinAngle = angle;
          }
          if (Math.random() < 0.65) {
            this.spawnGlowParticle(
              r.x + (Math.random() - 0.5) * 1.4, r.y + 0.55, r.z + (Math.random() - 0.5) * 1.4,
              (Math.random() - 0.5) * 4, 1.2, (Math.random() - 0.5) * 4,
              '#34d399', 0.36
            );
          }
          if (this.aerialTrickProgress >= 1) {
            const doneType = this.aerialTrickActive === 'spin' ? '360° SPIN!' : 'BARREL ROLL!';
            this.aerialTrickActive = 'none';
            this.aerialTrickProgress = 0;
            this.trickRollAngle = 0;
            this.trickSpinAngle = 0;
            this.aerialTricksDone++;
            this.audio.playDriftStageChime(2);
            this.pushToast(doneType, 'Land for Speed Burst!', 'emerald', 1.2);
          }
        }

        // Mid-air steering, barrel-roll & pitch-flip stunt controls
        const airSteer = ((this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touch.left) ? 1 : 0) -
          ((this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touch.right) ? 1 : 0);
        const airPitchInput = ((this.keys.has('KeyS') || this.keys.has('ArrowDown')) ? 1 : 0) -
          ((this.keys.has('KeyW') || this.keys.has('ArrowUp')) ? 1 : 0);
        if (airSteer !== 0) {
          r.heading += airSteer * 0.85 * dt;
          if (this.megajumpActive || this.playerAirY > 1.8) {
            this.airRollAccum += Math.abs(airSteer) * dt * 4.2;
            if (this.aerialTrickActive === 'none') this.airRollVisual += -airSteer * dt * 6.8;
          } else {
            r.roll = THREE.MathUtils.damp(r.roll, airSteer * -0.18, 6, dt);
          }
        } else {
          this.airRollVisual = THREE.MathUtils.damp(this.airRollVisual, 0, 5.5, dt);
        }
        if (airPitchInput !== 0 && (this.megajumpActive || this.playerAirY > 1.8)) {
          this.airPitchAccum += Math.abs(airPitchInput) * dt * 3.8;
          this.airPitchVisual += airPitchInput * dt * 5.6;
        } else {
          this.airPitchVisual = THREE.MathUtils.damp(this.airPitchVisual, 0, 5.5, dt);
        }
        const targetPitch = THREE.MathUtils.clamp(-this.playerAirVy * 0.015 + airPitchInput * 0.14, -0.28, 0.24);
        r.pitch = THREE.MathUtils.damp(r.pitch, targetPitch, 7, dt);
        if (this.playerAirY <= 0) {
          const airDur = this.playerAirtime;
          const tricks = this.aerialTricksDone;
          const didStunt = tricks > 0 || this.airRollAccum >= 1.1 || this.airPitchAccum >= 1.0;
          const wasMega = this.megajumpActive;
          this.playerAirY = 0;
          this.playerAirVy = 0;
          this.playerOnGround = true;
          this.megajumpActive = false;
          this.aerialTrickActive = 'none';
          this.aerialTrickProgress = 0;
          this.aerialTricksDone = 0;
          this.trickRollAngle = 0;
          this.trickSpinAngle = 0;
          this.airRollAccum = 0;
          this.airPitchAccum = 0;
          this.airRollVisual = 0;
          this.airPitchVisual = 0;
          if (tricks > 0) {
            this.driftBoostStage = 2;
            this.driftBoostTimer = Math.max(this.driftBoostTimer, 1.7 + tricks * 0.25);
            r.boostPadTimer = Math.max(r.boostPadTimer, 1.35);
            r.nos = Math.min(r.spec.nosCapacity, r.nos + 20 * tricks);
            this.fovPunch = Math.max(this.fovPunch, 12.5);
            this.spawnExhaustShockwave(r, 2);
            this.audio.playDriftBoostRelease(2);
            this.addUltimateCharge(22);
            this.pushToast('TRICK LANDING BOOST!', `${tricks}× Trick · +${20 * tricks} NOS`, 'emerald', 1.9);
          }
          this.cameraShake = Math.max(this.cameraShake, didStunt || wasMega ? 0.32 : 0.24);
          r.pitch = 0.12;
          this.audio.playHeavyLanding(Math.min(1, airDur));
          this.vibrate(didStunt ? [35, 25, 55] : [30, 30, 45]);
          const nosGain = Math.min(40, Math.round(airDur * 18) + (didStunt ? 12 : 0));
          r.nos = Math.min(r.spec.nosCapacity, r.nos + nosGain);
          const sparkCount = didStunt ? 22 : airDur > 0.35 ? 16 : 10;
          const bfx = Math.sin(r.heading);
          const bfz = Math.cos(r.heading);
          const brx = Math.cos(r.heading);
          const brz = -Math.sin(r.heading);
          for (let k = 0; k < sparkCount; k++) {
            const side = k % 2 === 0 ? -1 : 1;
            const axle = k % 4 < 2 ? 1.15 : -1.15;
            const carW = r.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
            const px = r.x + brx * side * (carW * 0.38) + bfx * axle;
            const pz = r.z + brz * side * (carW * 0.38) + bfz * axle;
            const col = didStunt && k % 3 === 0 ? '#34d399' : k % 3 === 1 ? '#fff7d6' : '#fbbf24';
            this.spawnGlowParticle(
              px, roadY + 0.12, pz,
              brx * side * (3.5 + Math.random() * 6.5) - bfx * (2 + Math.random() * 6),
              2.6 + Math.random() * 4.8,
              brz * side * (3.5 + Math.random() * 6.5) - bfz * (2 + Math.random() * 6),
              col, didStunt ? 0.44 : 0.36, roadY + 0.03, 21.5, 0.52
            );
          }
          if (didStunt || (wasMega && airDur >= 0.65)) {
            this.driftBoostStage = didStunt ? 2 : 1;
            this.driftBoostTimer = Math.max(this.driftBoostTimer, didStunt ? 1.55 : 1.05);
            r.boostPadTimer = Math.max(r.boostPadTimer, didStunt ? 1.2 : 0.75);
            this.fovPunch = Math.max(this.fovPunch, didStunt ? 11.0 : 7.0);
            this.spawnExhaustShockwave(r, didStunt ? 2 : 1);
            this.audio.playDriftBoostRelease(didStunt ? 2 : 1);
            this.addUltimateCharge(didStunt ? 20 : 12);
            this.pushToast('LANDING BOOST!', didStunt ? 'Clean Stunt · +20% ULT' : `+${nosGain} NOS`, 'emerald', 1.9);
          } else if (airDur >= 0.45) {
            this.addUltimateCharge(8);
            this.pushToast('Airtime', `${airDur.toFixed(1)}s · +${nosGain} NOS`, 'emerald', 1.6);
          }
          this.playerAirtime = 0;
        }
      } else {
        this.airRollVisual = THREE.MathUtils.damp(this.airRollVisual, 0, 12, dt);
        this.airPitchVisual = THREE.MathUtils.damp(this.airPitchVisual, 0, 12, dt);
      }
      r.y = THREE.MathUtils.damp(r.y, roadY + this.playerAirY, this.playerOnGround ? 22 : 40, dt);
    } else {
      r.y = THREE.MathUtils.damp(r.y, roadY, 22, dt);
    }
    r.roadBank = THREE.MathUtils.damp(r.roadBank, proj.sample.bank, 14, dt);

    // Guardrail containment — true smooth tangential WALL SLIDING (never stops 350 -> 0!)
    const maxLat = this.track.spec.roadWidth * 0.5 + 0.55;
    if (Math.abs(proj.lateral) > maxLat) {
      const sign = Math.sign(proj.lateral);
      const excess = Math.abs(proj.lateral) - maxLat;
      r.x -= proj.sample.right.x * sign * excess;
      r.z -= proj.sample.right.z * sign * excess;

      // Preserve ~94% of forward speed along barrier tangent (time-scaled, never frame-compounding!)
      const tangDot = r.vx * proj.sample.tangent.x + r.vz * proj.sample.tangent.z;
      const keepSpeed = Math.max(Math.abs(tangDot), Math.abs(r.speed) * 0.86);
      const wallGlide = Math.pow(0.86, Math.min(0.1, dt) * 3.2);
      const forwardSign = tangDot >= -1 ? 1 : -1;
      const finalSpeed = keepSpeed * wallGlide * forwardSign;
      r.vx = proj.sample.tangent.x * finalSpeed;
      r.vz = proj.sample.tangent.z * finalSpeed;
      r.speed = Math.abs(finalSpeed) * (r.speed < -0.5 ? -1 : 1);
      r.lateralSpeed = -sign * Math.min(2.5, Math.abs(r.lateralSpeed) * 0.25);

      // Gently align car nose parallel to the guardrail so player never gets wedged into wall
      const wallYaw = Math.atan2(proj.sample.tangent.x, proj.sample.tangent.z);
      let yawDelta = wallYaw - r.heading;
      while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
      while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
      r.heading += yawDelta * Math.min(1, dt * 8.5);

      if (!r.isPlayer && r.bashedByPlayerTimer > 0 && this.player && this.phase === 'racing') {
        // Wall-slam TAKEDOWN! Slow-mo micro-shake + 50% Nitro refill!
        r.bashedByPlayerTimer = 0;
        r.stunTimer = 2.0;
        r.speed *= 0.25;
        this.kills++;
        this.trafficScore += 750;
        this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + this.player.spec.nosCapacity * 0.50);
        this.addUltimateCharge(25);
        this.hitstopTimer = 0.28;
        this.cameraShake = Math.max(this.cameraShake, 0.44);
        this.spawnExplosionBurst(r.x, r.y + 0.6, r.z, 28);
        this.audio.playExplosion(1.0);
        this.audio.playCrowdCheer(0.32);
        this.vibrate([50, 30, 80]);
        this.pushToast('TAKEDOWN!', `${r.name} · +50% NITRO`, 'amber', 2.2);
      }

      if (r.isPlayer && Math.abs(r.speed) > 10) {
        this.cameraShake = Math.max(this.cameraShake, 0.11);
        // Wall contact breaks any active Drift Chain multiplier
        if (this.driftChain > 0) {
          const brokenChain = this.driftChain;
          this.driftChain = 0;
          this.driftChainTimer = 0;
          if (brokenChain >= 2) {
            this.pushToast('Chain Broken!', `Lost ×${brokenChain}`, 'rose', 1.4);
          }
        }
        if (this.wallDamageCooldown <= 0) {
          this.wallDamageCooldown = 0.65;
          this.audio.playCollision(Math.min(0.65, 0.25 + excess * 0.35));
          if (Math.abs(r.speed) > 22) {
            this.applyPlayerDamage(Math.min(7, 2 + Math.abs(r.speed) * 0.04), 'Wall Scrape');
          }
        }
        // Directional metallic spark shower bouncing off asphalt on guardrail scrape
        const wallSign = sign;
        const carW = r.spec.bodyStyle === 'hyper' ? 2.10 : 2.04;
        const railX = r.x + proj.sample.right.x * wallSign * (carW * 0.5 + 0.08);
        const railZ = r.z + proj.sample.right.z * wallSign * (carW * 0.5 + 0.08);
        const scrapeSpd = Math.min(24, Math.max(9, Math.abs(r.speed) * 0.42));
        for (let k = 0; k < 10; k++) {
          const sparkCol = k % 3 === 0 ? '#fff7d6' : k % 2 === 0 ? '#fde047' : '#fb923c';
          this.spawnGlowParticle(
            railX + (Math.random() - 0.5) * 0.45,
            r.y + 0.35 + Math.random() * 0.35,
            railZ + (Math.random() - 0.5) * 0.45,
            -proj.sample.tangent.x * (scrapeSpd + Math.random() * 7) - proj.sample.right.x * wallSign * (2.5 + Math.random() * 4.5),
            2.2 + Math.random() * 5.2,
            -proj.sample.tangent.z * (scrapeSpd + Math.random() * 7) - proj.sample.right.z * wallSign * (2.5 + Math.random() * 4.5),
            sparkCol,
            0.28 + Math.random() * 0.16,
            roadY + 0.03,
            22.0,
            0.54
          );
        }
      }
    }

    // Wrong way check
    const fwdDot = Math.sin(r.heading) * proj.sample.tangent.x + Math.cos(r.heading) * proj.sample.tangent.z;
    r.wrongWay = r.isPlayer && r.speed > 4 && fwdDot < -0.35;

    // Boost Pad triggers (disabled in Open-World Traffic mode)
    if (this.gameMode !== 'traffic') for (const pad of this.track.boostPads) {
      const dx = r.x - pad.pos.x;
      const dz = r.z - pad.pos.z;
      if (dx * dx + dz * dz < pad.halfLength * pad.halfLength + pad.halfWidth * pad.halfWidth) {
        const along = Math.abs(dx * pad.tangent.x + dz * pad.tangent.z);
        const across = Math.abs(dx * pad.right.x + dz * pad.right.z);
        if (along < pad.halfLength && across < pad.halfWidth && r.boostPadTimer < 0.8) {
          r.boostPadTimer = 1.25;
          r.nos = Math.min(r.spec.nosCapacity, r.nos + 22);
          if (r.isPlayer) {
            this.audio.playBoostPad();
            this.pushToast('Boost Pad', '+Turbo Surge', 'cyan', 1.4);
          }
        }
      }
    }

    // Sector tracking & lap completion
    const sector = Math.floor(r.trackT * 4);
    if (this.gameMode === 'traffic') {
      // Endless open-world traffic mode: never increment laps, trigger Final Lap, or finish by looping
      r.totalProgress = r.trackT;
      return;
    }

    if (r.maxSectorReached === -1) {
      if (prevT > 0.8 && r.trackT < 0.25) {
        // Initial crossing from grid
        r.maxSectorReached = 0;
        r.lapStartTime = this.raceTime;
      }
    } else {
      if (sector > r.maxSectorReached && sector <= r.maxSectorReached + 1) {
        r.maxSectorReached = sector;
      }
      if (prevT > 0.8 && r.trackT < 0.2 && r.maxSectorReached >= 2) {
        const lapTime = this.raceTime - r.lapStartTime;
        r.lapStartTime = this.raceTime;
        r.maxSectorReached = 0;

        if (r.bestLapTime === null || lapTime < r.bestLapTime) {
          r.bestLapTime = lapTime;
          if (r.isPlayer) {
            if (this.currentLapGhost.length > 10) {
              this.bestLapGhost = [...this.currentLapGhost];
            }
            const prevRec = this.bestRecords[this.currentTrackId];
            if (!prevRec || lapTime < prevRec) {
              this.bestRecords[this.currentTrackId] = lapTime;
              this.isNewBestLap = true;
              this.callbacks.onBestLapUpdate(this.currentTrackId, lapTime);
            }
          }
        }
        if (r.isPlayer) {
          this.currentLapGhost = [];
        }

        if (r.lap >= this.totalLaps && !r.finished) {
          r.finished = true;
          r.finishTime = this.raceTime;
          if (r.isPlayer) {
            this.phase = 'finished';
            this.audio.playLapChime(true);
            this.audio.playCrowdCheer(0.45);
            // Estimate finish times for rivals still behind
            this.estimateUnfinishedRivals();
            this.emitHud();
          } else if (
            this.player &&
            !this.player.finished &&
            this.racers.some((rc) => !rc.isPlayer) &&
            this.racers.every((rc) => rc.isPlayer || rc.finished)
          ) {
            this.player.finished = true;
            this.player.finishTime = this.raceTime;
            this.phase = 'finished';
            this.pushToast('RACE OVER', 'All rivals finished!', 'rose', 2.4);
            this.audio.playLapChime(false);
            this.emitHud();
          }
        } else {
          r.lap += 1;
          if (r.isPlayer) {
            this.audio.playLapChime(false);
            this.pushToast(
              r.lap === this.totalLaps ? 'Final Lap' : `Lap ${r.lap}`,
              `Last ${formatTime(lapTime)}`,
              r.lap === this.totalLaps ? 'rose' : 'emerald',
              2.2
            );
          }
        }
      }
    }

    r.totalProgress = r.finished
      ? this.totalLaps + 1 + (1000 - r.finishTime) * 0.0001
      : r.maxSectorReached === -1
        ? r.trackT - 1
        : (r.lap - 1) + r.trackT;
  }

  private estimateUnfinishedRivals() {
    for (const r of this.racers) {
      if (!r.finished && this.player) {
        const rem = Math.max(0.05, this.totalLaps - r.totalProgress);
        const estSpeed = Math.max(35, r.spec.topSpeedKmh / 3.6 * 0.72);
        const remDist = rem * (this.track?.totalLength ?? 3200);
        r.finishTime = this.raceTime + remDist / estSpeed;
        if (r.bestLapTime === null) r.bestLapTime = (this.player.bestLapTime ?? 60) * (1.01 + Math.random() * 0.07);
      }
    }
  }

  private triggerSideBash(dir: -1 | 1) {
    if (!this.player) return;
    this.sideBashDir = dir;
    this.sideBashTimer = 0.24;
    this.sideBashWindow = 0.45;
    this.sideBashCooldown = 0.85;
    this.player.roll = dir * -0.22;
    this.cameraShake = Math.max(this.cameraShake, 0.14);
    this.audio.playPowerZap(1.15);
    this.vibrate(24);
  }

  private resolveCarCollisions() {
    for (let i = 0; i < this.racers.length; i++) {
      for (let j = i + 1; j < this.racers.length; j++) {
        const a = this.racers[i];
        const b = this.racers[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dist = Math.hypot(dx, dz);
        const minDist = 3.15;
        if (dist > 0.01 && dist < minDist) {
          // Mega Jump cleanly vaults over rivals on the road!
          if ((a.isPlayer || b.isPlayer) && this.playerAirY > 1.75) continue;
          const nx = dx / dist;
          const nz = dz / dist;
          const push = (minDist - dist) * 0.52;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;

          const relVx = b.vx - a.vx;
          const relVz = b.vz - a.vz;
          const impact = relVx * nx + relVz * nz;
          if (impact < 0) {
            const impulse = -impact * 0.58;
            a.vx -= nx * impulse;
            a.vz -= nz * impulse;
            b.vx += nx * impulse;
            b.vz += nz * impulse;
            if (a.isPlayer || b.isPlayer) {
              const playerRacer = a.isPlayer ? a : b;
              const rivalRacer = a.isPlayer ? b : a;
              const dirSign = a.isPlayer ? 1 : -1;
              if (this.sideBashWindow > 0 && !this.playerWrecked && this.phase === 'racing') {
                // Active double-tap Side-Bash launches rival hard toward the wall!
                rivalRacer.vx += nx * dirSign * 30;
                rivalRacer.vz += nz * dirSign * 30;
                rivalRacer.lateral += Math.sign(rivalRacer.lateral - playerRacer.lateral || 1) * 6.5;
                rivalRacer.bashedByPlayerTimer = 2.6;
                rivalRacer.stunTimer = Math.max(rivalRacer.stunTimer, 0.85);
                this.cameraShake = Math.max(this.cameraShake, 0.24);
                this.audio.playCollision(0.9);
                this.vibrate(45);
                for (let k = 0; k < 12; k++) {
                  this.spawnGlowParticle(
                    rivalRacer.x, rivalRacer.y + 0.8, rivalRacer.z,
                    nx * dirSign * (8 + Math.random() * 12), 2 + Math.random() * 4, nz * dirSign * (8 + Math.random() * 12),
                    '#fbbf24', 0.44
                  );
                }
                this.pushToast('SIDE-BASH!', 'Slam into wall for KO!', 'amber', 1.3);
                continue;
              }
              if (this.shieldTimer > 0 && !this.playerWrecked && this.phase === 'racing') {
                // Aegis Shield knocks rival away on side-collision & grants a speed surge!
                rivalRacer.vx += nx * dirSign * 22;
                rivalRacer.vz += nz * dirSign * 22;
                rivalRacer.lateral += Math.sign(rivalRacer.lateral - playerRacer.lateral || 1) * 4.5;
                rivalRacer.speed *= 0.52;
                rivalRacer.stunTimer = Math.max(rivalRacer.stunTimer, 1.0);
                playerRacer.boostPadTimer = Math.max(playerRacer.boostPadTimer, 0.95);
                this.driftBoostStage = Math.max(this.driftBoostStage, 1) as 0 | 1 | 2;
                this.driftBoostTimer = Math.max(this.driftBoostTimer, 0.85);
                this.fovPunch = Math.max(this.fovPunch, 5.5);
                playerRacer.nos = Math.min(playerRacer.spec.nosCapacity, playerRacer.nos + 14);
                this.addUltimateCharge(14);
                this.audio.playShieldBlock();
                this.cameraShake = Math.max(this.cameraShake, 0.22);
                this.vibrate(38);
                for (let k = 0; k < 10; k++) {
                  this.spawnGlowParticle(
                    rivalRacer.x, rivalRacer.y + 0.9, rivalRacer.z,
                    nx * dirSign * (6 + Math.random() * 10) + (Math.random() - 0.5) * 6,
                    2 + Math.random() * 4,
                    nz * dirSign * (6 + Math.random() * 10) + (Math.random() - 0.5) * 6,
                    '#38bdf8', 0.45
                  );
                }
                this.pushToast('SHIELD BASH!', 'Speed Surge!', 'cyan', 1.4);
                continue;
              }
              const canTakedown =
                this.shockwaveTimer > 0 ||
                playerRacer.nosActive ||
                playerRacer.boostPadTimer > 0 ||
                this.hyperTimer > 0 ||
                (playerRacer.drifting && Math.abs(playerRacer.speed) > 22);
              if (canTakedown && !this.playerWrecked && this.phase === 'racing') {
                this.kills++;
                this.trafficScore += 500;
                playerRacer.nos = Math.min(playerRacer.spec.nosCapacity, playerRacer.nos + 25);
                this.addUltimateCharge(22);
                this.spawnExplosionBurst(rivalRacer.x, rivalRacer.y, rivalRacer.z, 22);
                this.audio.playExplosion(0.9);
                this.audio.playCrowdCheer(0.24);
                this.cameraShake = Math.max(this.cameraShake, 0.36);
                this.vibrate(55);
                this.pushToast('TAKEDOWN!', `${rivalRacer.name} · +25 NOS`, 'amber', 1.8);
                rivalRacer.trackT = (rivalRacer.trackT - 0.045 + 1) % 1;
                if (this.track) {
                  const rs = this.track.sampleAtT(rivalRacer.trackT);
                  rivalRacer.x = rs.pos.x + rs.right.x * rivalRacer.lateral;
                  rivalRacer.y = rs.pos.y;
                  rivalRacer.z = rs.pos.z + rs.right.z * rivalRacer.lateral;
                  rivalRacer.speed *= 0.45;
                }
              } else {
                this.cameraShake = Math.max(this.cameraShake, 0.16);
                this.audio.playCollision(Math.min(1, Math.abs(impact) / 16));
                if (Math.abs(impact) > 5) {
                  this.applyPlayerDamage(Math.min(16, Math.abs(impact) * 0.9), 'Rival Impact');
                }
              }
            }
          }
        }
      }
    }
  }

  private updateGearAndRpm(r: RacerState) {
    const kmh = r.speed * 3.6;
    if (kmh < -1) {
      r.gear = 'R';
      r.rpm = THREE.MathUtils.clamp(Math.abs(kmh) / 60, 0.2, 0.95);
      return;
    }
    const maxK = r.spec.topSpeedKmh + r.spec.nosBonusKmh * 0.7;
    const gearBands = [0, 0.17, 0.33, 0.49, 0.66, 0.83, 1.15];
    const ratio = Math.max(0, kmh / maxK);
    let g = 1;
    for (let i = 1; i <= 6; i++) {
      if (ratio < gearBands[i]) {
        g = i;
        break;
      }
      g = 6;
    }
    const low = gearBands[g - 1];
    const high = gearBands[g];
    r.gear = String(g);
    r.rpm = THREE.MathUtils.clamp(0.18 + ((ratio - low) / Math.max(0.05, high - low)) * 0.78, 0.15, 0.98);
  }

  private syncRacerTransform(r: RacerState, dt: number) {
    r.car.group.position.set(r.x, r.y, r.z);
    r.car.setGroundShadowHeight(r.isPlayer ? this.playerAirY : 0);
    r.car.group.rotation.order = 'YXZ';
    r.car.group.rotation.y =
      r.heading +
      (r.isPlayer ? this.shockwaveSpinAngle + this.trickSpinAngle : r.stunTimer > 0 ? r.stunSpinAngle : r.aiDriftSlip);
    r.car.group.rotation.z = -r.roadBank;

    // Gentle body tilt for acceleration pitch, cornering roll, & mid-air 360° barrel roll / Mega Jump stunts
    r.car.bodyTilt.rotation.x = r.pitch + (r.isPlayer ? this.airPitchVisual : 0);
    r.car.bodyTilt.rotation.z = r.roll + (r.isPlayer ? (this.airRollVisual + this.trickRollAngle) : 0);

    // Spin wheels proportionally to real ground speed
    r.wheelSpin += (r.speed / 0.36) * dt;
    for (const w of r.car.wheelMeshes) {
      w.rotation.x = r.wheelSpin;
    }
    for (const p of r.car.frontWheelPivots) {
      p.rotation.y = r.steerAngle;
    }
    // Live rotating interior steering wheel (visible in Cockpit Interior Cam)
    r.car.steeringWheel.rotation.z = -r.steerAngle * 2.8;
  }

  private updateCamera(dt: number) {
    if (!this.player) return;
    const p = this.player;
    const fx = Math.sin(p.heading);
    const fz = Math.cos(p.heading);
    const rx = Math.cos(p.heading);
    const rz = -Math.sin(p.heading);

    const speedNorm = Math.min(1, Math.abs(p.speed) / 95);
    const driftBoosting = this.driftBoostTimer > 0;
    const boosting = p.nosActive || p.boostPadTimer > 0 || driftBoosting;

    void speedNorm;
    void boosting;
    void driftBoosting;

    if (this.cameraMode === 'chase') {
      // Strictly constant camera distance & height at all speeds, accelerations, and boosts
      const dist = 7.3;
      const height = 2.68;
      const driftSwing = THREE.MathUtils.clamp(p.lateralSpeed * 0.08 + p.latG * 0.18, -1.25, 1.25);

      // Lock exact radial distance behind the car so high speed never stretches the camera gap
      _vecA.set(
        p.x - fx * dist + rx * driftSwing,
        p.y + height,
        p.z - fz * dist + rz * driftSwing
      );
      _vecB.set(p.x + fx * 11.5, p.y + 1.22, p.z + fz * 11.5);

      this.camPos.copy(_vecA);
      this.camLook.copy(_vecB);
    } else if (this.cameraMode === 'bumper') {
      _vecA.set(p.x + fx * 2.1, p.y + 0.85, p.z + fz * 2.1);
      _vecB.set(p.x + fx * 28, p.y + 0.78, p.z + fz * 28);
      this.camPos.copy(_vecA);
      this.camLook.copy(_vecB);
    } else if (this.cameraMode === 'hood') {
      // Hood view
      _vecA.set(p.x + fx * 0.35, p.y + 1.42, p.z + fz * 0.35);
      _vecB.set(p.x + fx * 26, p.y + 1.05, p.z + fz * 26);
      this.camPos.copy(_vecA);
      this.camLook.copy(_vecB);
    } else {
      // Detailed Cockpit Interior Cam behind the working steering wheel
      const seatX = p.x + rx * 0.36 - fx * 0.08;
      const seatY = p.y + 1.07 + this.tuning.rideHeight;
      const seatZ = p.z + rz * 0.36 - fz * 0.08;
      _vecA.set(seatX, seatY, seatZ);
      _vecB.set(seatX + fx * 24, seatY - 0.14, seatZ + fz * 24);
      this.camPos.copy(_vecA);
      this.camLook.copy(_vecB);
    }

    // Apply micro shake during collisions & subtle cornering camera roll bank
    const shakeX = this.cameraShake > 0.01 ? (Math.random() - 0.5) * this.cameraShake : 0;
    const shakeY = this.cameraShake > 0.01 ? (Math.random() - 0.5) * this.cameraShake : 0;
    this.camera.position.set(this.camPos.x + shakeX, this.camPos.y + shakeY, this.camPos.z);
    this.camera.lookAt(this.camLook);
    if (this.cameraMode === 'chase') {
      const bankTilt = THREE.MathUtils.clamp(-p.latG * 0.016 - p.roadBank * 0.38, -0.08, 0.08);
      this.camera.rotation.z += bankTilt;
    }

    // Constant FOV regardless of speed/boost so apparent camera distance never changes
    const aspectBoost = this.camera.aspect < 1.15 ? Math.min(24, (1.15 - this.camera.aspect) * 34) : 0;
    const targetFov = (this.cameraMode === 'bumper' ? 68 : 58) + aspectBoost;
    if (Math.abs(this.currentFov - targetFov) > 0.01) {
      this.currentFov = targetFov;
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    // Suppress unused helper warnings cleanly
    void _vecC; void _quatA; void _eulerA;
  }

  private updateParticles(dt: number) {
    const stepPool = (pool: Particle[], isSmoke: boolean) => {
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (p.life <= 0) continue;
        p.life -= dt;
        if (p.life <= 0) {
          p.mesh.visible = false;
          continue;
        }
        const t = 1 - p.life / p.maxLife;
        if (p.drag !== undefined) {
          const dPow = Math.pow(p.drag, dt * 60);
          p.vx *= dPow;
          p.vz *= dPow;
        }
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        if (isSmoke) {
          p.vy *= 0.96;
          if (p.rotSpeed) p.mesh.material.rotation += p.rotSpeed * dt;
        } else {
          p.vy -= (p.gravity ?? 19.5) * dt;
          if (p.groundY !== undefined && p.mesh.position.y <= p.groundY + 0.04 && p.vy < 0) {
            p.mesh.position.y = p.groundY + 0.04;
            p.vy = -p.vy * (p.bounce ?? 0.48);
            p.vx *= 0.78;
            p.vz *= 0.78;
          }
        }
        const sc = THREE.MathUtils.lerp(p.startScale, p.endScale, t);
        p.mesh.scale.set(sc, sc, sc);
        let alpha = p.startOpacity * (isSmoke ? Math.pow(1 - t, 1.35) : (1 - t));
        if (isSmoke) {
          const dSq = p.mesh.position.distanceToSquared(this.camera.position);
          if (dSq < 10.24) {
            alpha *= Math.max(0, (dSq - 2.25) / 7.99);
          }
        }
        p.mesh.material.opacity = alpha;
      }
    };
    stepPool(this.smokePool, true);
    stepPool(this.sparkPool, false);
  }

  private emitHud() {
    if (!this.player) return;
    const sorted = [...this.racers].sort((a, b) => b.totalProgress - a.totalProgress);
    const pos = sorted.findIndex((r) => r.isPlayer) + 1;

    // Update rival floating position badges only when rank changes
    sorted.forEach((r, idx) => {
      if (!r.isPlayer && idx + 1 !== r.aiLastBadgePos) {
        this.drawRivalNameplate(r, idx + 1);
      }
    });

    const finishResults = this.phase === 'finished'
      ? sorted.map((r, i) => ({
          id: r.id,
          name: r.name,
          color: r.color,
          isPlayer: r.isPlayer,
          position: i + 1,
          finishTime: r.finished ? r.finishTime : this.raceTime + (i + 1) * 1.4,
          bestLap: r.bestLapTime ?? (this.player?.bestLapTime ?? 0),
          carName: r.spec.name,
        }))
      : [];

    this.callbacks.onHudUpdate({
      phase: this.phase,
      countdownValue: Math.max(0, Math.ceil(this.countdownTimer)),
      speedKmh: Math.round(Math.abs(this.player.speed) * 3.6),
      rpm: this.player.rpm,
      gear: this.player.gear,
      turboPsi: Math.round(this.player.turboNorm * 24),
      turboNorm: this.player.turboNorm,
      nos: Math.round(this.player.nos),
      nosActive: this.player.nosActive,
      boostPadActive: this.player.boostPadTimer > 0,
      drifting: this.player.drifting,
      driftScore: Math.round(this.player.driftScoreCurrent),
      slipstream: this.player.slipstream,
      wrongWay: this.player.wrongWay,
      lap: this.player.lap,
      totalLaps: this.totalLaps,
      position: pos,
      totalRacers: this.racers.length,
      raceTime: this.raceTime,
      currentLapTime: this.player.maxSectorReached === -1 ? 0 : Math.max(0, this.raceTime - this.player.lapStartTime),
      bestLapTime: this.player.bestLapTime ?? this.bestRecords[this.currentTrackId] ?? null,
      topSpeedReached: Math.round(this.player.topSpeedReached),
      totalDriftPoints: this.player.driftPointsTotal,
      cameraMode: this.cameraMode,
      muted: this.audio.isMuted(),
      underglow: this.underglowEnabled,
      tireTempC: Math.round(this.player.tireTempC),
      brakeTempNorm: this.player.brakeTempNorm,
      aquaplane: this.player.aquaplane,
      nearMissCount: this.nearMissCount,
      manualMode: this.manualMode,
      driftMultiplier: Math.min(5, 1 + Math.floor(this.player.driftScoreCurrent / 350)),
      weather: this.weather,
      radioStation: this.audio.getRadioStationName(),
      speedTrapBest: this.speedTrapBest,
      rewinding: this.rewinding || this.keys.has('KeyB'),
      indicator: this.indicator,
      revLimiting: this.revLimiting,
      photoMode: this.photoMode,
      photoFilter: this.photoFilter,
      sunElevationDeg: Math.round(this.sunElevationDeg),
      dayCycleActive: this.dayCycleActive,
      heatLevel: this.heatLevel,
      policeChasing: this.heatLevel > 0 && this.closestPoliceDist < 120,
      airtime: this.playerOnGround ? 0 : this.playerAirtime,
      offroad: this.playerOffroad,
      health: Math.round(this.playerHealth),
      wrecked: this.playerWrecked,
      wreckTimer: Math.max(0, this.wreckTimer),
      shieldActive: this.shieldTimer > 0 || this.spawnInvuln > 0,
      freezeActive: this.freezeTimer > 0,
      phaseActive: this.phaseTimer > 0,
      magnetActive: this.magnetTimer > 0,
      kills: this.kills,
      heldPower: this.heldPower,
      coins: this.coins,
      driftCharge: this.driftCharge,
      driftStage: this.driftStage,
      driftHoldSec: this.driftHoldSec,
      driftChain: this.driftChain,
      driftChainTimer: this.driftChainTimer,
      driftChainMaxTimer: this.driftChainMaxTimer,
      driftBoostStage: this.driftBoostTimer > 0 ? this.driftBoostStage : 0,
      gameMode: this.gameMode,
      lives: this.lives,
      maxLives: this.maxLives,
      trafficScore: this.trafficScore,
      trafficCombo: this.trafficCombo,
      shockwaveActive: this.shockwaveTimer > 0,
      shockwaveCooldown: Math.max(0, this.shockwaveCooldown),
      ultimateCharge: Math.round(this.ultimateCharge),
      crystalsCollected: this.crystalsCollected,
      targetLock: this.targetLockHud,
      incomingAttack: this.incomingAttackHud,
      megajumpStuntReady: !this.playerOnGround && (this.airRollAccum >= 1.1 || this.airPitchAccum >= 1.0),
      empDomeActive: this.shockDomes.length > 0,
      launchMeter: this.launchMeter,
      launchStalled: this.launchStallTimer > 0,
      slipstreamCharge: this.slipstreamCharge,
      aerialTricksDone: this.aerialTricksDone,
      roomCode: this.mpRoomCode,
      onlineCount: this.mpOnlineCount,
      mpConnected: this.mpConnected,
      powerCooldowns: { ...this.powerCooldowns },
      powerMaxCooldowns: { ...this.powerMaxCooldowns },
      activePowers: [
        ...(this.shieldTimer > 0 ? ['shield'] : []),
        ...(this.hyperTimer > 0 ? ['hyper'] : []),
        ...(this.freezeTimer > 0 ? ['freeze'] : []),
        ...(this.magnetTimer > 0 ? ['magnet'] : []),
        ...(this.phaseTimer > 0 ? ['phase'] : []),
      ],
      achievement: this.activeAchievement
        ? { id: this.activeAchievement.id, title: this.activeAchievement.title, subtitle: this.activeAchievement.subtitle }
        : null,
      toast: this.currentToast
        ? { id: this.currentToast.id, label: this.currentToast.label, detail: this.currentToast.detail, tone: this.currentToast.tone }
        : null,
      minimapRacers: this.racers.map((r) => ({
        x: r.x, z: r.z, heading: r.heading, color: r.color, isPlayer: r.isPlayer,
      })),
      minimapPolice: this.policeUnits
        .filter((p) => p.active)
        .map((p) => ({ x: p.mesh.position.x, z: p.mesh.position.z, flashing: p.flashing })),
      finishResults,
      isNewBestLap: this.isNewBestLap,
    });
  }

  private applyPerfTier() {
    const shadowsOn = !this.isSoftwareGl && this.perfTier < 2;
    this.renderer.shadowMap.enabled = shadowsOn;
    this.sunLight.castShadow = shadowsOn;
    if (this.ssaoPass) {
      this.ssaoPass.enabled = this.perfTier < 2;
    }
    if (this.motionBlurPass) {
      this.motionBlurPass.enabled = this.perfTier === 0;
    }
    if (this.planarReflection) {
      const enableRefl =
        this.perfTier === 0 &&
        (this.weather === 'rain' || (Boolean(this.track?.spec.isWet) && this.gameMode !== 'traffic'));
      this.planarReflection.setEnabled(enableRefl);
    }
    this.lastResizeW = 0;
    this.lastResizeH = 0;
    this.handleResize();
  }

  private handleResize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0 || (w === this.lastResizeW && h === this.lastResizeH)) return;
    this.lastResizeW = w;
    this.lastResizeH = h;
    const maxPr = this.perfTier === 0 ? 1.25 : this.perfTier === 1 ? 1.0 : 0.85;
    const pr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, maxPr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(pr);
    if (this.composer) {
      this.composer.setPixelRatio(pr);
      this.composer.setSize(w, h);
    }
    if (this.ssaoPass) {
      this.ssaoPass.setSize(Math.round(w * pr), Math.round(h * pr));
      const depthTex = this.ssaoPass.getDepthTexture();
      if (depthTex) {
        this.volumetricFogPass?.setDepthTexture(depthTex);
        this.motionBlurPass?.setDepthTexture(depthTex);
      }
    }
    if (this.motionBlurPass) {
      this.motionBlurPass.setSize(Math.round(w * pr), Math.round(h * pr));
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(Math.max(128, Math.round(w * pr * 0.5)), Math.max(128, Math.round(h * pr * 0.5)));
    }
    if (this.agxOutputPass) {
      this.agxOutputPass.setSize(Math.round(w * pr), Math.round(h * pr));
    }
    if (this.planarReflection) {
      this.planarReflection.setSize(Math.round(w * pr), Math.round(h * pr));
    }
  }

  private rebuildTrafficCars() {
    for (const tc of this.trafficCars) this.scene.remove(tc.mesh);
    this.trafficCars = [];
    for (const d of this.trafficDisposables) d.dispose();
    this.trafficDisposables = [];
    if (!this.track) return;

    const mergeParts = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => {
      const normalized = parts.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
      const merged = mergeGeometries(normalized, false);
      normalized.forEach((g) => g.dispose());
      parts.forEach((g) => g.dispose());
      if (!merged) throw new Error('mergeGeometries failed');
      merged.computeVertexNormals();
      return merged;
    };
    const makePlaced = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0) => {
      const g = geo.clone();
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      return g;
    };

    const glassMat = new THREE.MeshStandardMaterial({ color: '#061026', roughness: 0.04, metalness: 0.96, envMapIntensity: 1.75 });
    const tireMat = new THREE.MeshStandardMaterial({ color: '#0d1016', roughness: 0.88, metalness: 0.08 });
    const rimMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.12, metalness: 0.96, envMapIntensity: 1.8 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#131924', roughness: 0.42, metalness: 0.55, envMapIntensity: 1.3 });
    const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fffbeb').multiplyScalar(2.4) });
    const shadowGeo = new THREE.PlaneGeometry(3.1, 5.6);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.trafficShadowTex,
      transparent: true,
      opacity: 0.90,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const wheelBase = new THREE.CylinderGeometry(0.34, 0.34, 0.25, 12);
    wheelBase.rotateZ(Math.PI / 2);
    const rimBase = new THREE.CylinderGeometry(0.21, 0.21, 0.265, 10);
    rimBase.rotateZ(Math.PI / 2);
    const mirrorBase = new THREE.BoxGeometry(0.24, 0.11, 0.16);
    const hlBase = new THREE.BoxGeometry(0.46, 0.11, 0.08);
    const tailBarGeo = new THREE.BoxGeometry(1.66, 0.09, 0.08);
    const blinkGeo = new THREE.BoxGeometry(0.20, 0.12, 0.10);
    const roofRailBase = new THREE.BoxGeometry(0.08, 0.08, 2.3);
    const spoilerBase = new THREE.BoxGeometry(1.78, 0.08, 0.28);
    const scoopBase = new THREE.BoxGeometry(0.75, 0.14, 0.82);

    // 5 distinct high-detail glossy archetypes — merged per material (cuts ~960 draw calls → ~380!)
    const archetypes = [
      { name: 'coupe', body: [1.96, 0.64, 4.55], cab: [1.62, 0.48, 2.0], cabY: 1.08, cabZ: -0.22, hasSpoiler: true, hasRails: false, hasScoop: false },
      { name: 'sedan', body: [1.92, 0.72, 4.72], cab: [1.66, 0.56, 2.45], cabY: 1.18, cabZ: -0.10, hasSpoiler: false, hasRails: false, hasScoop: false },
      { name: 'suv', body: [2.08, 0.96, 4.86], cab: [1.86, 0.68, 2.95], cabY: 1.52, cabZ: -0.35, hasSpoiler: false, hasRails: true, hasScoop: false },
      { name: 'muscle', body: [2.02, 0.70, 4.68], cab: [1.66, 0.50, 2.05], cabY: 1.12, cabZ: -0.28, hasSpoiler: true, hasRails: false, hasScoop: true },
      { name: 'hatch', body: [1.84, 0.74, 3.92], cab: [1.60, 0.56, 2.22], cabY: 1.18, cabZ: -0.30, hasSpoiler: false, hasRails: false, hasScoop: false },
    ] as const;

    const archMerged = archetypes.map((a) => {
      const halfBW = a.body[0] * 0.5;
      const wz = a.body[2] * 0.30;
      const bodyGeo = new THREE.BoxGeometry(a.body[0], a.body[1], a.body[2]);
      bodyGeo.translate(0, 0.34 + a.body[1] * 0.5, 0);
      const hoodGeo = new THREE.BoxGeometry(a.body[0] * 0.94, 0.14, 1.35);
      hoodGeo.rotateX(0.08);
      hoodGeo.translate(0, 0.34 + a.body[1] + 0.02, a.body[2] * 0.28);
      const paintGeo = mergeParts([
        bodyGeo,
        hoodGeo,
        makePlaced(mirrorBase, -halfBW - 0.06, 0.34 + a.body[1] + 0.04, a.body[2] * 0.16),
        makePlaced(mirrorBase, halfBW + 0.06, 0.34 + a.body[1] + 0.04, a.body[2] * 0.16),
      ]);

      const cabGeo = new THREE.BoxGeometry(a.cab[0], a.cab[1], a.cab[2]);
      cabGeo.translate(0, a.cabY, a.cabZ);

      const trimParts: THREE.BufferGeometry[] = [
        makePlaced(new THREE.BoxGeometry(a.body[0] * 0.68, 0.24, 0.08), 0, 0.52, a.body[2] * 0.5 + 0.01),
      ];
      if (a.hasSpoiler) trimParts.push(makePlaced(spoilerBase, 0, 0.38 + a.body[1] + 0.14, -a.body[2] * 0.44));
      if (a.hasScoop) trimParts.push(makePlaced(scoopBase, 0, 0.34 + a.body[1] + 0.11, a.body[2] * 0.22));
      const trimGeo = mergeParts(trimParts);

      const tireParts: THREE.BufferGeometry[] = [];
      const rimParts: THREE.BufferGeometry[] = [];
      for (const sx of [-halfBW + 0.06, halfBW - 0.06]) {
        for (const sz of [-wz, wz]) {
          tireParts.push(makePlaced(wheelBase, sx, 0.34, sz));
          rimParts.push(makePlaced(rimBase, sx, 0.34, sz));
        }
      }
      if (a.hasRails) {
        rimParts.push(makePlaced(roofRailBase, -a.cab[0] * 0.42, a.cabY + a.cab[1] * 0.5 + 0.05, a.cabZ));
        rimParts.push(makePlaced(roofRailBase, a.cab[0] * 0.42, a.cabY + a.cab[1] * 0.5 + 0.05, a.cabZ));
      }
      const tiresGeo = mergeParts(tireParts);
      const rimsGeo = mergeParts(rimParts);

      const headsGeo = mergeParts([
        makePlaced(hlBase, -a.body[0] * 0.34, 0.66, a.body[2] * 0.5 + 0.02),
        makePlaced(hlBase, a.body[0] * 0.34, 0.66, a.body[2] * 0.5 + 0.02),
      ]);
      return { paintGeo, cabGeo, trimGeo, tiresGeo, rimsGeo, headsGeo };
    });
    wheelBase.dispose(); rimBase.dispose(); mirrorBase.dispose(); hlBase.dispose();
    roofRailBase.dispose(); spoilerBase.dispose(); scoopBase.dispose();

    this.trafficDisposables.push(
      glassMat, tireMat, rimMat, trimMat, headMat, shadowGeo, shadowMat, tailBarGeo, blinkGeo,
      ...archMerged.flatMap((g) => [g.paintGeo, g.cabGeo, g.trimGeo, g.tiresGeo, g.rimsGeo, g.headsGeo]),
    );

    const palette = [
      '#ff2e63', '#00a8ff', '#ffb800', '#00d68f', '#8b5cf6', '#f97316',
      '#f1f5f9', '#ff4dd2', '#14b8a6', '#e11d48', '#38bdf8', '#64748b',
    ];
    const roadW = this.track.spec.roadWidth;
    const isOpenTraffic = this.gameMode === 'traffic';
    const trafficCount = isOpenTraffic ? 48 : this.gameMode === 'pursuit' ? 18 : 8;
    const laneCount = isOpenTraffic ? 8 : this.gameMode === 'pursuit' ? 6 : 4;
    const laneOffsets = Array.from({ length: laneCount }, (_, idx) => {
      const f = (idx + 0.5) / laneCount - 0.5;
      return f * (roadW * 0.84);
    });

    for (let i = 0; i < trafficCount; i++) {
      const aIdx = i % archetypes.length;
      const arch = archetypes[aIdx];
      const geos = archMerged[aIdx];
      const grp = new THREE.Group();
      grp.rotation.order = 'YXZ';

      const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
      contactShadow.position.y = 0.02;
      contactShadow.scale.set(arch.body[0] / 2.0, 1, arch.body[2] / 4.6);
      contactShadow.renderOrder = 1;
      grp.add(contactShadow);

      const paint = new THREE.MeshStandardMaterial({
        color: palette[i % palette.length],
        metalness: 0.72,
        roughness: 0.14,
        envMapIntensity: 1.7,
      });
      this.trafficDisposables.push(paint);

      const body = new THREE.Mesh(geos.paintGeo, paint);
      body.receiveShadow = true;
      grp.add(body);
      grp.add(new THREE.Mesh(geos.cabGeo, glassMat));
      grp.add(new THREE.Mesh(geos.trimGeo, trimMat));
      grp.add(new THREE.Mesh(geos.tiresGeo, tireMat));
      grp.add(new THREE.Mesh(geos.rimsGeo, rimMat));
      grp.add(new THREE.Mesh(geos.headsGeo, headMat));

      const leftBlinkMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
      const rightBlinkMat = new THREE.MeshBasicMaterial({ color: '#451a03' });
      const tailMat = new THREE.MeshBasicMaterial({ color: '#ef4444' });
      this.trafficDisposables.push(leftBlinkMat, rightBlinkMat, tailMat);

      const halfBW = arch.body[0] * 0.5;
      const tb = new THREE.Mesh(tailBarGeo, tailMat);
      tb.scale.x = arch.body[0] / 1.96;
      tb.position.set(0, 0.72, -arch.body[2] * 0.5 - 0.02);
      grp.add(tb);

      const lbRear = new THREE.Mesh(blinkGeo, leftBlinkMat);
      lbRear.position.set(-halfBW + 0.14, 0.72, -arch.body[2] * 0.5 - 0.025);
      const rbRear = new THREE.Mesh(blinkGeo, rightBlinkMat);
      rbRear.position.set(halfBW - 0.14, 0.72, -arch.body[2] * 0.5 - 0.025);
      grp.add(lbRear, rbRear);

      const laneIdx = (i * 3) % laneOffsets.length;
      const startLat = laneOffsets[laneIdx];
      // Spread cars continuously across the entire loop, keeping a clear bumper buffer right at the player spawn (t=0)
      const rawT = (0.016 + (i / trafficCount) * 0.968) % 1;
      const sInit = this.track.sampleAtT(rawT);
      grp.position.set(
        sInit.pos.x + sInit.right.x * startLat,
        sInit.pos.y + sInit.right.y * startLat,
        sInit.pos.z + sInit.right.z * startLat,
      );
      grp.rotation.order = 'YXZ';
      grp.rotation.y = Math.atan2(sInit.tangent.x, sInit.tangent.z);
      grp.rotation.z = -sInit.bank;
      grp.frustumCulled = true;
      this.scene.add(grp);

      const baseSpd = (isOpenTraffic ? 12.5 : 17) + (aIdx === 0 || aIdx === 3 ? 7.5 : aIdx === 2 ? 2.5 : 4.8) + (i % 4) * 2.1;
      this.trafficCars.push({
        mesh: grp,
        trackT: rawT,
        lateral: startLat,
        targetLateral: startLat,
        laneTimer: 2.8 + (i % 6) * 1.4,
        speed: baseSpd,
        baseSpeed: baseSpd,
        yawOffset: 0,
        braking: false,
        nearMissed: false,
        leftBlinkMat,
        rightBlinkMat,
        tailMat,
        blinkSide: 0,
      });
    }
  }

  private updateTrafficCars(dt: number) {
    if (!this.track || this.trafficCars.length === 0) return;
    const len = Math.max(100, this.track.totalLength);
    const roadW = this.track.spec.roadWidth;
    const maxLat = roadW * 0.42;
    const laneCount = this.gameMode === 'traffic' ? 8 : this.gameMode === 'pursuit' ? 6 : 4;
    const laneWidth = (roadW * 0.84) / laneCount;
    const blinkOn = Math.floor(this.simTime * 3.2) % 2 === 0;

    for (let i = 0; i < this.trafficCars.length; i++) {
      const tc = this.trafficCars[i];
      // Smart autonomous lane-change AI: shifts cleanly across multi-lane city highway with blinkers & yaw turn
      tc.laneTimer -= dt;
      if (tc.laneTimer <= 0) {
        tc.laneTimer = 3.8 + Math.random() * 5.2;
        const step = Math.random() < 0.65 ? (Math.random() > 0.5 ? 1 : -1) : 0;
        const nextLat = THREE.MathUtils.clamp(tc.targetLateral + step * laneWidth, -maxLat, maxLat);
        if (Math.abs(nextLat - tc.targetLateral) > 1.0) {
          tc.blinkSide = nextLat > tc.targetLateral ? 1 : -1;
          tc.targetLateral = nextLat;
        }
      }

      const prevLat = tc.lateral;
      tc.lateral = THREE.MathUtils.damp(tc.lateral, tc.targetLateral, 2.35, dt);
      const latVel = (tc.lateral - prevLat) / Math.max(0.008, dt);
      tc.yawOffset = THREE.MathUtils.damp(tc.yawOffset, THREE.MathUtils.clamp(latVel * 0.045, -0.26, 0.26), 9, dt);
      if (Math.abs(tc.lateral - tc.targetLateral) < 0.24) {
        tc.blinkSide = 0;
      }

      tc.leftBlinkMat.color.set(tc.blinkSide === -1 && blinkOn ? '#fbbf24' : '#451a03');
      tc.rightBlinkMat.color.set(tc.blinkSide === 1 && blinkOn ? '#fbbf24' : '#451a03');

      let desiredSpd = tc.baseSpeed;
      tc.braking = false;

      // Smart car-following spacing + opportunistic lane change so traffic flows organically without bunching or popping
      let blockedAhead = false;
      for (let j = 0; j < this.trafficCars.length; j++) {
        if (i === j) continue;
        const other = this.trafficCars[j];
        let dT = other.trackT - tc.trackT;
        if (dT < -0.5) dT += 1;
        if (dT <= 0 || dT > 0.04) continue;
        if (dT * len < 19 && Math.abs(other.lateral - tc.lateral) < 2.6) {
          desiredSpd = Math.min(desiredSpd, other.speed * 0.86);
          tc.braking = true;
          blockedAhead = true;
          break;
        }
      }
      if (blockedAhead && Math.abs(tc.lateral - tc.targetLateral) < 0.35 && tc.laneTimer > 0.8) {
        const tryDir = Math.random() > 0.5 ? 1 : -1;
        const nextLat = THREE.MathUtils.clamp(tc.targetLateral + tryDir * laneWidth, -maxLat, maxLat);
        if (Math.abs(nextLat - tc.targetLateral) > 1.0) {
          tc.blinkSide = nextLat > tc.targetLateral ? 1 : -1;
          tc.targetLateral = nextLat;
          tc.laneTimer = 2.6 + Math.random() * 3.0;
        }
      }

      // Defensive braking if player rushes straight behind traffic car
      if (this.player && this.phase === 'racing') {
        const dx = tc.mesh.position.x - this.player.x;
        const dz = tc.mesh.position.z - this.player.z;
        const dist = Math.hypot(dx, dz);
        if (dist < 17 && dist > 4.5 && Math.abs(this.player.lateral - tc.lateral) < 2.2) {
          desiredSpd *= 0.68;
          tc.braking = true;
        }

        // Pure-skill distance-tiered Near-Miss detection (closer pass = huge bonus!)
        const nearDist = this.gameMode === 'traffic' ? 5.0 : 3.7;
        if (dist < nearDist && dist > 2.15 && Math.abs(this.player.speed) > 18 && !tc.nearMissed && this.nearMissCooldown <= 0) {
          tc.nearMissed = true;
          this.nearMissTimer = 0.14;
          this.nearMissCooldown = this.gameMode === 'traffic' ? 0.22 : 1.25;
          this.nearMissCount++;
          this.trafficCombo = Math.min(12, this.trafficCombo + 1);
          this.trafficComboTimer = 4.8;
          const isExtreme = dist < 2.85;
          const isTight = dist < 3.65;
          const basePts = isExtreme ? 500 : isTight ? 250 : 120;
          const spdBonus = Math.round(Math.abs(this.player.speed) * 2.2);
          const pts = (basePts + spdBonus) * this.trafficCombo;
          this.trafficScore += pts;
          this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + (isExtreme ? 24 : 15));
          this.audio.playNearMiss();
          this.vibrate(isExtreme ? 35 : 22);
          const label = isExtreme ? `EXTREME CLOSE ×${this.trafficCombo}` : isTight ? `CLOSE PASS ×${this.trafficCombo}` : `NEAR MISS ×${this.trafficCombo}`;
          this.pushToast(label, `+${pts.toLocaleString()} PTS`, isExtreme ? 'amber' : 'cyan', 1.3);
          if (this.nearMissCount >= 3) {
            this.unlockAchievement('near_miss_ace', 'Near-Miss Ace', '3 razor-thin passes');
          }
        } else if (dist > 14) {
          tc.nearMissed = false;
        }

        // Elastic crash collision (Traffic mode NEVER allows superpower smashing!)
        if (dist < 2.55 && this.playerAirY < 1.3 && this.phaseTimer <= 0 && !this.playerWrecked) {
          const canSmash = this.gameMode !== 'traffic' && (this.shockwaveTimer > 0 || this.player.nosActive || this.hyperTimer > 0);
          if (canSmash) {
            this.kills++;
            this.trafficScore += 400;
            this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 20);
            this.spawnExplosionBurst(tc.mesh.position.x, tc.mesh.position.y, tc.mesh.position.z, 18);
            this.audio.playExplosion(0.85);
            this.cameraShake = Math.max(this.cameraShake, 0.34);
            this.pushToast('TRAFFIC SMASH!', '+400 PTS · +20 NOS', 'amber', 1.5);
            tc.trackT = (tc.trackT + 0.25) % 1;
          } else {
            const inv = 1 / Math.max(0.01, dist);
            this.player.vx -= dx * inv * 6.5;
            this.player.vz -= dz * inv * 6.5;
            this.player.speed *= 0.78;
            this.cameraShake = Math.max(this.cameraShake, 0.26);
            this.audio.playCollision(0.85);
            this.trafficCombo = 1;
            this.trafficComboTimer = 0;
            if (this.gameMode === 'traffic' && this.spawnInvuln <= 0) {
              this.lives = Math.max(0, this.lives - 1);
              this.spawnInvuln = 2.0;
              this.applyPlayerDamage(22, `${this.lives} Lives Left`);
              this.pushToast('CRASH!', `${this.lives} / ${this.maxLives} Lives Left`, 'rose', 1.8);
              if (this.lives <= 0) {
                this.player.finished = true;
                this.player.finishTime = this.raceTime;
                this.phase = 'finished';
                this.emitHud();
              }
            } else {
              this.applyPlayerDamage(18, 'Traffic Crash');
              this.addHeat(0.95, 'Hit & Run');
            }
          }
        }
      }

      tc.speed = THREE.MathUtils.damp(tc.speed, desiredSpd, tc.braking ? 5.0 : 2.2, dt);
      tc.tailMat.color.set(tc.braking ? '#ff1e3a' : '#991b1b');

      tc.trackT = (tc.trackT + (tc.speed / len) * dt) % 1;
      const s = this.track.sampleAtT(tc.trackT);
      tc.mesh.position.set(
        s.pos.x + s.right.x * tc.lateral,
        s.pos.y + s.right.y * tc.lateral,
        s.pos.z + s.right.z * tc.lateral,
      );
      tc.mesh.rotation.order = 'YXZ';
      tc.mesh.rotation.y = Math.atan2(s.tangent.x, s.tangent.z) + tc.yawOffset;
      tc.mesh.rotation.z = -s.bank;
    }
  }

  private addHeat(amount: number, reason: string) {
    if (this.phase !== 'racing' || this.gameMode !== 'pursuit') return;
    const prev = this.heatLevel;
    this.heatPoints = Math.min(5, this.heatPoints + amount);
    this.heatLevel = Math.min(5, Math.floor(this.heatPoints + 0.01));
    this.heatCooldownTimer = 11.0;
    if (this.heatLevel > prev) {
      this.pushToast(`Heat ★${this.heatLevel}`, reason, 'rose', 2.0);
      if (this.heatLevel === 1) {
        this.unlockAchievement('most_wanted', 'Outrun Pursuit', 'Evaded police patrol');
      }
      this.policeUnits.forEach((p, idx) => {
        if (!p.active && idx < Math.min(this.policeUnits.length, 1 + this.heatLevel) && this.player) {
          p.active = true;
          p.mesh.visible = true;
          p.trackT = (this.player.trackT - 0.04 - idx * 0.02 + 1) % 1;
          p.lateral = (idx % 2 === 0 ? -1 : 1) * (3.2 + Math.floor(idx / 2) * 2.4);
          p.speed = Math.max(34, this.player.speed * 0.96);
        }
      });
    }
  }

  private rebuildPoliceUnits() {
    for (const p of this.policeUnits) this.scene.remove(p.mesh);
    this.policeUnits = [];
    for (const d of this.policeDisposables) d.dispose();
    this.policeDisposables = [];
    if (!this.track || this.gameMode !== 'pursuit') return;

    const mergePol = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => {
      const normalized = parts.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
      const merged = mergeGeometries(normalized, false);
      normalized.forEach((g) => g.dispose());
      parts.forEach((g) => g.dispose());
      if (!merged) throw new Error('mergeGeometries failed');
      merged.computeVertexNormals();
      return merged;
    };
    const placePol = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0) => {
      const g = geo.clone();
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      return g;
    };

    const bodyGeo = placePol(new THREE.BoxGeometry(2.06, 0.72, 4.78), 0, 0.64, 0);
    const hoodGeo = placePol(new THREE.BoxGeometry(1.94, 0.14, 1.48), 0, 1.02, 1.48, 0.07);
    const wingGeo = placePol(new THREE.BoxGeometry(1.86, 0.09, 0.30), 0, 1.16, -2.22);
    const mergedBlackGeo = mergePol([bodyGeo, hoodGeo, wingGeo]);

    const mergedWhiteGeo = mergePol([
      placePol(new THREE.BoxGeometry(2.09, 0.18, 4.80), 0, 0.70, 0),
      placePol(new THREE.BoxGeometry(1.62, 0.09, 1.82), 0, 1.52, -0.14),
    ]);
    const cabinGeo = placePol(new THREE.BoxGeometry(1.74, 0.54, 2.28), 0, 1.22, -0.14);
    const mergedBarGeo = mergePol([
      placePol(new THREE.BoxGeometry(1.76, 0.48, 0.24), 0, 0.58, 2.48),
      placePol(new THREE.BoxGeometry(1.32, 0.14, 0.30), 0, 1.60, -0.05),
    ]);
    const wheelBase = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 12);
    wheelBase.rotateZ(Math.PI / 2);
    const rimBase = new THREE.CylinderGeometry(0.22, 0.22, 0.30, 10);
    rimBase.rotateZ(Math.PI / 2);
    const pTireParts: THREE.BufferGeometry[] = [];
    const pRimParts: THREE.BufferGeometry[] = [];
    for (const sx of [-0.98, 0.98]) {
      for (const sz of [-1.44, 1.44]) {
        pTireParts.push(placePol(wheelBase, sx, 0.36, sz));
        pRimParts.push(placePol(rimBase, sx, 0.36, sz));
      }
    }
    wheelBase.dispose(); rimBase.dispose();
    const mergedTiresGeo = mergePol(pTireParts);
    const mergedRimsGeo = mergePol(pRimParts);
    const hlBase = new THREE.BoxGeometry(0.48, 0.12, 0.09);
    const mergedHeadsGeo = mergePol([placePol(hlBase, -0.68, 0.70, 2.40), placePol(hlBase, 0.68, 0.70, 2.40)]);
    const mergedTailsGeo = mergePol([placePol(hlBase, -0.68, 0.74, -2.40), placePol(hlBase, 0.68, 0.74, -2.40)]);
    hlBase.dispose();
    const shadowGeo = new THREE.PlaneGeometry(3.2, 5.8);
    shadowGeo.rotateX(-Math.PI / 2);
    const beaconGeo = new THREE.BoxGeometry(0.58, 0.18, 0.34);

    const blackMat = new THREE.MeshStandardMaterial({ color: '#090e1a', metalness: 0.78, roughness: 0.14, envMapIntensity: 1.7 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', metalness: 0.38, roughness: 0.16, envMapIntensity: 1.5 });
    const glassMat = new THREE.MeshStandardMaterial({ color: '#020617', roughness: 0.04, metalness: 0.96, envMapIntensity: 1.75 });
    const tireMat = new THREE.MeshStandardMaterial({ color: '#0d0f14', roughness: 0.88 });
    const rimMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.96, roughness: 0.12, envMapIntensity: 1.8 });
    const barMat = new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.85, roughness: 0.25 });
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.trafficShadowTex, transparent: true, opacity: 0.92, depthWrite: false, fog: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#f0f9ff').multiplyScalar(2.6) });
    const tailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff1e3a').multiplyScalar(2.1) });
    this.policeDisposables.push(
      mergedBlackGeo, mergedWhiteGeo, cabinGeo, mergedBarGeo, mergedTiresGeo, mergedRimsGeo,
      mergedHeadsGeo, mergedTailsGeo, shadowGeo, beaconGeo,
      blackMat, whiteMat, glassMat, tireMat, rimMat, barMat, shadowMat, headMat, tailMat,
    );

    const policeCount = this.gameMode === 'pursuit' ? 6 : 2;
    for (let i = 0; i < policeCount; i++) {
      const grp = new THREE.Group();
      grp.rotation.order = 'YXZ';
      const sh = new THREE.Mesh(shadowGeo, shadowMat);
      sh.position.y = 0.02;
      sh.renderOrder = 1;
      grp.add(sh);
      const body = new THREE.Mesh(mergedBlackGeo, blackMat);
      body.receiveShadow = true;
      grp.add(body);
      grp.add(new THREE.Mesh(mergedWhiteGeo, whiteMat));
      grp.add(new THREE.Mesh(cabinGeo, glassMat));
      grp.add(new THREE.Mesh(mergedBarGeo, barMat));
      grp.add(new THREE.Mesh(mergedTiresGeo, tireMat));
      grp.add(new THREE.Mesh(mergedRimsGeo, rimMat));
      grp.add(new THREE.Mesh(mergedHeadsGeo, headMat));
      grp.add(new THREE.Mesh(mergedTailsGeo, tailMat));

      const redBeaconMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff1e38').multiplyScalar(2.6) });
      const blueBeaconMat = new THREE.MeshBasicMaterial({ color: '#1d4ed8' });
      this.policeDisposables.push(redBeaconMat, blueBeaconMat);
      const redB = new THREE.Mesh(beaconGeo, redBeaconMat);
      redB.position.set(-0.34, 1.68, -0.05);
      const blueB = new THREE.Mesh(beaconGeo, blueBeaconMat);
      blueB.position.set(0.34, 1.68, -0.05);
      grp.add(redB, blueB);

      grp.visible = false;
      this.scene.add(grp);
      this.policeUnits.push({
        mesh: grp,
        trackT: 0,
        lateral: 0,
        speed: 42,
        yawOffset: 0,
        redBeaconMat,
        blueBeaconMat,
        flashing: false,
        active: false,
      });
    }
  }

  private updatePoliceUnits(dt: number) {
    if (!this.track || !this.player || this.policeUnits.length === 0) return;
    if (this.heatLevel <= 0 || this.gameMode !== 'pursuit') {
      this.closestPoliceDist = 999;
      for (const p of this.policeUnits) {
        p.active = false;
        p.mesh.visible = false;
      }
      return;
    }

    const len = Math.max(100, this.track.totalLength);
    const maxLat = this.track.spec.roadWidth * 0.42;
    const strobeRed = Math.floor(this.simTime * 12) % 2 === 0;
    let minD = 999;

    for (let i = 0; i < this.policeUnits.length; i++) {
      const p = this.policeUnits[i];
      if (!p.active) continue;
      p.flashing = strobeRed;
      p.redBeaconMat.color.set(strobeRed ? '#ff1e38' : '#3b0712');
      p.blueBeaconMat.color.set(!strobeRed ? '#38bdf8' : '#0b1e42');

      let deltaT = this.player.trackT - p.trackT;
      if (deltaT > 0.5) deltaT -= 1;
      if (deltaT < -0.5) deltaT += 1;
      const distAhead = deltaT * len;

      // Aggressive pursuit AI: tracks every move, accelerates hard to flank & intercept player
      const desiredSpeed = Math.max(
        32,
        Math.min(
          104 + this.heatLevel * 4.5,
          Math.abs(this.player.speed) + THREE.MathUtils.clamp(distAhead * 0.58, -12, 32),
        ),
      );
      p.speed = THREE.MathUtils.damp(p.speed, desiredSpeed, 4.8, dt);
      p.trackT = (p.trackT + (p.speed / len) * dt) % 1;

      const flankOffset = i % 2 === 0 ? -1.15 : 1.15;
      const leadLat = this.player.lateral + this.player.lateralSpeed * 0.25 + flankOffset * (distAhead > 10 ? 2.4 : 0.75);
      const prevLat = p.lateral;
      p.lateral = THREE.MathUtils.damp(p.lateral, THREE.MathUtils.clamp(leadLat, -maxLat, maxLat), 3.6, dt);
      const latVel = (p.lateral - prevLat) / Math.max(0.008, dt);
      p.yawOffset = THREE.MathUtils.damp(p.yawOffset, THREE.MathUtils.clamp(latVel * 0.04, -0.28, 0.28), 10, dt);

      const s = this.track.sampleAtT(p.trackT);
      const px = s.pos.x + s.right.x * p.lateral;
      const pz = s.pos.z + s.right.z * p.lateral;
      const py = s.pos.y + s.right.y * p.lateral;
      p.mesh.position.set(px, py, pz);
      p.mesh.rotation.order = 'YXZ';
      p.mesh.rotation.y = Math.atan2(s.tangent.x, s.tangent.z) + p.yawOffset;
      p.mesh.rotation.z = -s.bank;

      const d = Math.hypot(px - this.player.x, pz - this.player.z);
      minD = Math.min(minD, d);

      // PIT contact nudge OR Takedown!
      if (d < 3.1 && this.playerAirY < 1.2 && this.phaseTimer <= 0 && !this.playerWrecked) {
        const canTakedownCop =
          this.shockwaveTimer > 0 ||
          this.player.nosActive ||
          this.player.boostPadTimer > 0 ||
          this.hyperTimer > 0 ||
          (this.player.drifting && Math.abs(this.player.speed) > 22);
        if (canTakedownCop) {
          this.kills++;
          this.trafficScore += 650;
          this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 35);
          this.spawnExplosionBurst(px, py, pz, 20);
          this.audio.playExplosion(1.0);
          this.cameraShake = Math.max(this.cameraShake, 0.40);
          this.vibrate(65);
          this.pushToast('COP TAKEDOWN!', '+35 NOS · +650 PTS', 'amber', 1.8);
          p.trackT = (this.player.trackT - 0.08 + 1) % 1;
        } else {
          const dx = this.player.x - px;
          const dz = this.player.z - pz;
          const inv = 1 / Math.max(0.01, d);
          this.player.vx += dx * inv * 6.0;
          this.player.vz += dz * inv * 6.0;
          this.cameraShake = Math.max(this.cameraShake, 0.24);
          this.audio.playCollision(0.7);
          this.applyPlayerDamage(12, 'PIT Ram');
          this.vibrate(40);
          for (let k = 0; k < 6; k++) {
            this.spawnGlowParticle(px, py + 0.5, pz, (Math.random() - 0.5) * 10, 2.2 + Math.random() * 3.8, (Math.random() - 0.5) * 10, '#fde047', 0.34, py + 0.03, 21.0, 0.52);
          }
        }
      }
    }

    this.closestPoliceDist = minD;
    if (minD > 115) {
      this.heatCooldownTimer -= dt;
      if (this.heatCooldownTimer <= 0) {
        const bonus = this.heatLevel * 20;
        this.heatLevel = 0;
        this.heatPoints = 0;
        this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + bonus);
        this.pushToast('Pursuit Evaded', `+${bonus} NOS`, 'emerald', 2.4);
      }
    } else {
      this.heatCooldownTimer = Math.min(12, this.heatCooldownTimer + dt * 0.35);
    }
  }

  private updateDayNightCycle(dt: number) {
    if (!this.dayCycleActive || !this.track) return;
    // Complete full dramatic day-to-night cycle every ~140 seconds
    this.dayCyclePhase = (this.dayCyclePhase + dt * 0.0072) % 1;
    const elevRad = Math.sin(this.dayCyclePhase * Math.PI * 2) * 0.72 + 0.28;
    const elevDeg = THREE.MathUtils.clamp((elevRad * 180) / Math.PI, 4, 62);
    this.sunElevationDeg = elevDeg;
    const rad = (elevDeg * Math.PI) / 180;
    const base = this.track.spec.sunDirection;
    const horiz = Math.hypot(base[0], base[2]) || 1;
    const ch = Math.cos(rad);
    this.track.spec.sunDirection = [(base[0] / horiz) * ch, Math.sin(rad), (base[2] / horiz) * ch];

    // Blend sun & ambient warmth smoothly between crisp midday, golden dusk, and cool twilight
    const warmth = THREE.MathUtils.clamp(1 - (elevDeg - 4) / 36, 0, 1);
    const dusk = elevDeg < 13 ? (13 - elevDeg) / 9 : 0;
    this.sunLight.color.setRGB(
      1.0 - dusk * 0.16,
      0.95 - warmth * 0.24 - dusk * 0.12,
      0.88 - warmth * 0.44 + dusk * 0.28,
    );
    this.sunLight.intensity = THREE.MathUtils.lerp(4.0, 1.55, dusk);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.62, 0.38, dusk);
    this.ssaoPass?.setSunDirection(this.track.spec.sunDirection);
    this.syncVolumetricFog();
  }

  private initSkidPool() {
    this.skidTex = this.createSkidTexture();
    // Exact rear tire width (0.33m) matching carModel.ts
    this.skidGeo = new THREE.PlaneGeometry(0.33, 1.0);
    this.skidGeo.rotateX(-Math.PI / 2);
    this.skidMatBase = new THREE.MeshBasicMaterial({
      map: this.skidTex,
      color: '#07090d',
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    for (let i = 0; i < 340; i++) {
      const m = new THREE.Mesh(this.skidGeo, this.skidMatBase.clone());
      m.visible = false;
      m.renderOrder = 2;
      this.scene.add(m);
      this.skidPool.push({ mesh: m, life: 0, maxLife: 15.0, baseOpacity: 0.65 });
    }
  }

  private placeSkidSegment(r: RacerState, side: 'L' | 'R', x: number, y: number, z: number, opacity = 0.65) {
    if (this.skidPool.length === 0) return;
    const prevKey = side === 'L' ? 'prevSkidL' : 'prevSkidR';
    const prev = r[prevKey];
    r[prevKey] = { x, y, z };
    if (!prev) return;
    const dx = x - prev.x;
    const dz = z - prev.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.25 || segLen > 6.5) return;

    const item = this.skidPool[this.skidCursor];
    this.skidCursor = (this.skidCursor + 1) % this.skidPool.length;
    item.mesh.position.set((x + prev.x) * 0.5, (y + prev.y) * 0.5, (z + prev.z) * 0.5);
    item.mesh.rotation.order = 'YXZ';
    item.mesh.rotation.y = Math.atan2(dx, dz);
    item.mesh.rotation.z = -r.roadBank;
    item.mesh.scale.set(1, 1, Math.max(0.85, segLen * 1.18));
    item.mesh.visible = true;
    item.baseOpacity = opacity;
    item.maxLife = 15.0;
    item.life = 15.0;
    (item.mesh.material as THREE.MeshBasicMaterial).opacity = opacity;
  }

  private clearSkidMarks() {
    for (const s of this.skidPool) {
      s.life = 0;
      s.mesh.visible = false;
    }
    for (const r of this.racers) {
      r.prevSkidL = null;
      r.prevSkidR = null;
    }
    this.resetLightRibbons();
  }

  private updateSkidMarks(dt: number) {
    for (const s of this.skidPool) {
      if (s.life <= 0) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.mesh.visible = false;
      } else if (s.life < 4.0) {
        (s.mesh.material as THREE.MeshBasicMaterial).opacity = (s.life / 4.0) * s.baseOpacity;
      }
    }
  }

  private initRainSystem() {
    const count = 260;
    const arr = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const rx = (Math.random() - 0.5) * 48;
      const ry = Math.random() * 20;
      const rz = (Math.random() - 0.5) * 48;
      arr[i * 6] = rx; arr[i * 6 + 1] = ry; arr[i * 6 + 2] = rz;
      arr[i * 6 + 3] = rx; arr[i * 6 + 4] = ry - 0.95; arr[i * 6 + 5] = rz;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.LineBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.18 });
    this.rainLines = new THREE.LineSegments(geo, mat);
    this.rainLines.visible = false;
    this.rainPositions = arr;
    this.scene.add(this.rainLines);
  }

  private updateRain(dt: number) {
    if (!this.rainLines || !this.rainPositions || !this.player) return;
    this.rainLines.visible = this.weather === 'rain';
    if (!this.rainLines.visible) return;
    this.rainLines.position.set(this.player.x, this.player.y, this.player.z);
    const arr = this.rainPositions;
    for (let i = 0; i < arr.length; i += 6) {
      arr[i + 1] -= 34 * dt;
      arr[i + 4] = arr[i + 1] - 1.15;
      if (arr[i + 1] < -2) {
        arr[i + 1] = 18 + Math.random() * 4;
        arr[i + 4] = arr[i + 1] - 1.15;
      }
    }
    (this.rainLines.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  private initGhostMesh() {
    const grp = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.28, depthWrite: false });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.72, 4.4), mat);
    body.position.y = 0.56;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.48, 2.0), mat);
    roof.position.set(0, 1.05, -0.1);
    grp.add(body, roof);
    grp.visible = false;
    this.ghostMesh = grp;
    this.scene.add(grp);
  }

  private updateGhostCar(dt: number) {
    if (!this.player || !this.ghostMesh || this.phase !== 'racing') return;
    // Record current lap ghost
    this.ghostRecordTimer += dt;
    if (this.ghostRecordTimer >= 0.08 && this.player.maxSectorReached >= 0) {
      this.ghostRecordTimer = 0;
      this.currentLapGhost.push({
        t: this.player.trackT,
        x: this.player.x,
        y: this.player.y,
        z: this.player.z,
        heading: this.player.heading,
      });
    }
    if (this.bestLapGhost.length < 10) {
      this.ghostMesh.visible = false;
      return;
    }
    this.ghostMesh.visible = true;
    // Find nearest spline sample along ghost lap
    let best = this.bestLapGhost[0];
    let minDiff = 2;
    for (let i = 0; i < this.bestLapGhost.length; i++) {
      const d = Math.abs(this.bestLapGhost[i].t - this.player.trackT);
      if (d < minDiff) {
        minDiff = d;
        best = this.bestLapGhost[i];
      }
    }
    this.ghostMesh.position.set(best.x, best.y, best.z);
    this.ghostMesh.rotation.y = best.heading;
  }

  private clearTrackExtras() {
    for (const d of this.destructibles) this.scene.remove(d.mesh);
    this.destructibles = [];
    for (const o of this.oilPatches) this.scene.remove(o.mesh);
    this.oilPatches = [];
    for (const ramp of this.stuntRamps) this.scene.remove(ramp.mesh);
    this.stuntRamps = [];
    for (const rock of this.fallingRocks) {
      this.scene.remove(rock.mesh);
      this.scene.remove(rock.warnRing);
    }
    this.fallingRocks = [];
    for (const gp of this.groundPickups) this.scene.remove(gp.group);
    this.groundPickups = [];
    for (const d of this.pickupDisposables) d.dispose();
    this.pickupDisposables = [];
    if (this.speedTrapMesh) {
      this.scene.remove(this.speedTrapMesh);
      this.speedTrapMesh = null;
    }
  }

  private rebuildTrackExtras() {
    this.clearTrackExtras();
    if (!this.track || this.gameMode === 'traffic') return;
    const roadW = this.track.spec.roadWidth;

    // 1. Destructible traffic cones & water barrels along corners
    const coneGeo = new THREE.ConeGeometry(0.24, 0.72, 10);
    const coneMat = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.45 });
    const barrelGeo = new THREE.CylinderGeometry(0.32, 0.34, 0.86, 12);
    const barrelMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.42 });
    const propTs = [0.08, 0.14, 0.22, 0.31, 0.41, 0.48, 0.59, 0.68, 0.77, 0.86];
    propTs.forEach((baseT, idx) => {
      const side = idx % 2 === 0 ? -1 : 1;
      for (let k = 0; k < 2; k++) {
        const s = this.track!.sampleAtT((baseT + k * 0.008) % 1);
        const lat = side * (roadW * 0.43);
        const isBarrel = idx % 3 === 0;
        const m = new THREE.Mesh(isBarrel ? barrelGeo : coneGeo, isBarrel ? barrelMat : coneMat);
        const px = s.pos.x + s.right.x * lat;
        const pz = s.pos.z + s.right.z * lat;
        const py = s.pos.y + (isBarrel ? 0.43 : 0.36);
        m.position.set(px, py, pz);
        m.castShadow = !this.isSoftwareGl;
        this.scene.add(m);
        this.destructibles.push({
          mesh: m, x: px, y: py, z: pz, baseY: py, vx: 0, vy: 0, vz: 0, spinX: 0, spinZ: 0, hit: false,
          initX: px, initY: py, initZ: pz,
        });
      }
    });

    // 2. Slippery iridescent oil slick patches on the road
    const oilGeo = new THREE.CircleGeometry(2.35, 18);
    oilGeo.rotateX(-Math.PI / 2);
    const oilMat = new THREE.MeshPhysicalMaterial({
      color: '#0b0e14',
      roughness: 0.05,
      metalness: 0.85,
      iridescence: 1.0,
      iridescenceIOR: 1.5,
      transparent: true,
      opacity: 0.82,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    for (const ot of [0.27, 0.63, 0.82]) {
      const s = this.track.sampleAtT(ot);
      const lat = (ot === 0.63 ? -1 : 1) * (roadW * 0.19);
      const ox = s.pos.x + s.right.x * lat;
      const oz = s.pos.z + s.right.z * lat;
      const om = new THREE.Mesh(oilGeo, oilMat);
      om.position.set(ox, s.pos.y + 0.035, oz);
      this.scene.add(om);
      this.oilPatches.push({ mesh: om, x: ox, z: oz, radius: 2.35 });
    }

    // 3. Speed Trap radar gate at t = 0.52
    const st = this.track.sampleAtT(this.speedTrapT);
    const trap = new THREE.Group();
    const poleGeo = new THREE.BoxGeometry(0.32, 6.2, 0.32);
    const poleMat = new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.6, roughness: 0.4 });
    const beaconMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    for (const sgn of [-1, 1]) {
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(sgn * (roadW * 0.52), 3.1, 0);
      trap.add(pole);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(roadW + 1.1, 0.55, 0.4), poleMat);
    bar.position.set(0, 6.0, 0);
    trap.add(bar);
    const lens = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.24, 0.46), beaconMat);
    lens.position.set(0, 5.95, 0);
    trap.add(lens);
    trap.position.set(st.pos.x, st.pos.y, st.pos.z);
    trap.rotation.y = Math.atan2(st.tangent.x, st.tangent.z);
    this.speedTrapMesh = trap;
    this.scene.add(trap);

    // 4. Stunt Launch Ramps with glowing guide strips & grounded shadow bases
    const rampDeckMat = new THREE.MeshStandardMaterial({ color: '#1e293b', metalness: 0.72, roughness: 0.35 });
    const rampGlowMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const rampShadowMat = new THREE.MeshBasicMaterial({
      color: '#000000', transparent: true, opacity: 0.65, depthWrite: false, fog: false,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    for (const rt of [0.19, 0.44, 0.74]) {
      const s = this.track.sampleAtT(rt);
      const lat = rt === 0.44 ? -roadW * 0.2 : roadW * 0.16;
      const rx = s.pos.x + s.right.x * lat;
      const ry = s.pos.y + s.right.y * lat;
      const rz = s.pos.z + s.right.z * lat;

      const rGrp = new THREE.Group();
      rGrp.rotation.order = 'YXZ';
      const deck = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.24, 6.2), rampDeckMat);
      deck.position.set(0, 0.72, 0);
      deck.rotation.x = -0.22;
      deck.castShadow = !this.isSoftwareGl;
      deck.receiveShadow = true;
      rGrp.add(deck);
      for (const sx of [-2.12, 2.12]) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 6.1), rampGlowMat);
        strip.position.set(sx, 0.74, 0);
        strip.rotation.x = -0.22;
        rGrp.add(strip);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.35, 0.45), poleMat);
        leg.position.set(sx * 0.9, 0.67, 2.35);
        rGrp.add(leg);
      }
      const rShadow = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 6.8), rampShadowMat);
      rShadow.rotation.x = -Math.PI / 2;
      rShadow.position.y = 0.025;
      rGrp.add(rShadow);

      rGrp.position.set(rx, ry, rz);
      rGrp.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
      rGrp.rotation.z = -s.bank;
      this.scene.add(rGrp);
      this.stuntRamps.push({
        mesh: rGrp, t: rt, lateral: lat, halfLength: 3.1, halfWidth: 2.35,
        x: rx, y: ry, z: rz,
        tangentX: s.tangent.x, tangentZ: s.tangent.z,
        rightX: s.right.x, rightZ: s.right.z,
      });
    }

    // 5. Dynamic falling boulder hazards on mountain passes (Alpine & Canyon)
    if (this.track.spec.id === 'alpine' || this.track.spec.id === 'canyon') {
      const rockGeo = new THREE.DodecahedronGeometry(1.15, 0);
      const rockMat = new THREE.MeshStandardMaterial({
        color: this.track.spec.id === 'canyon' ? '#9a4d32' : '#64748b',
        roughness: 0.9,
        flatShading: true,
      });
      const warnGeo = new THREE.RingGeometry(1.1, 1.65, 24);
      warnGeo.rotateX(-Math.PI / 2);
      const warnMat = new THREE.MeshBasicMaterial({ color: '#f97316', transparent: true, opacity: 0.72, side: THREE.DoubleSide });
      for (const bt of [0.34, 0.66]) {
        const s = this.track.sampleAtT(bt);
        const lat = bt === 0.34 ? -roadW * 0.28 : roadW * 0.28;
        const bx = s.pos.x + s.right.x * lat;
        const bz = s.pos.z + s.right.z * lat;
        const by = s.pos.y + s.right.y * lat;
        const rock = new THREE.Mesh(rockGeo, rockMat);
        rock.castShadow = !this.isSoftwareGl;
        rock.visible = false;
        const ring = new THREE.Mesh(warnGeo, warnMat);
        ring.position.set(bx, by + 0.06, bz);
        ring.visible = false;
        this.scene.add(rock, ring);
        this.fallingRocks.push({
          mesh: rock, warnRing: ring, baseT: bt,
          x: bx, y: by + 22, z: bz, roadY: by,
          vx: 0, vy: 0, vz: 0, radius: 1.15,
          state: 'idle', timer: 0,
        });
      }
    }

    // 6. Disney Speedstorm Ground Power-Up Orbs (10 glowing rows x 3 lanes = 30 track pickups!)
    const allPowers: PowerId[] = [
      'cannon', 'shield', 'hyper', 'emp', 'freeze', 'megajump',
      'magnet', 'lightning', 'phase', 'repair', 'slam', 'starstorm',
    ];
    const orbPalette = ['#00e1ff', '#ff36a3', '#ffd000', '#34d399', '#a855f7', '#fb7185'];
    const crystalGeo = new THREE.OctahedronGeometry(0.95, 0);
    const haloGeo = new THREE.TorusGeometry(1.28, 0.11, 8, 22);
    const floorPadGeo = new THREE.RingGeometry(0.85, 1.55, 24);
    floorPadGeo.rotateX(-Math.PI / 2);
    const coinGeo = new THREE.CylinderGeometry(0.68, 0.68, 0.18, 16);
    coinGeo.rotateZ(Math.PI / 2);
    const coinMat = new THREE.MeshStandardMaterial({
      color: '#ffd000',
      emissive: '#f59e0b',
      emissiveIntensity: 0.9,
      metalness: 0.85,
      roughness: 0.15,
    });
    const orbMats = orbPalette.map((hex) => new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(1.95),
    }));
    const haloMats = orbPalette.map((hex) => new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(2.4),
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }));
    this.pickupDisposables.push(crystalGeo, haloGeo, floorPadGeo, coinGeo, coinMat, ...orbMats, ...haloMats);

    const orbRowCount = 10;
    for (let ri = 0; ri < orbRowCount; ri++) {
      const rt = (0.06 + (ri / orbRowCount) * 0.90) % 1;
      const s = this.track.sampleAtT(rt);
      const laneFracs = [-0.28, 0, 0.28];
      laneFracs.forEach((lf, li) => {
        const lat = lf * roadW;
        const px = s.pos.x + s.right.x * lat;
        const pz = s.pos.z + s.right.z * lat;
        const py = s.pos.y + s.right.y * lat;
        const grp = new THREE.Group();
        const colIdx = (ri + li) % orbPalette.length;
        const core = new THREE.Mesh(crystalGeo, orbMats[colIdx]);
        core.position.y = 1.45;
        const ring = new THREE.Mesh(haloGeo, haloMats[colIdx]);
        ring.position.y = 1.45;
        const pad = new THREE.Mesh(floorPadGeo, haloMats[colIdx]);
        pad.position.y = 0.08;
        grp.add(core, ring, pad);
        grp.position.set(px, py, pz);
        this.scene.add(grp);
        const powerId = allPowers[(ri * 3 + li) % allPowers.length];
        this.groundPickups.push({
          group: grp, core, ring, kind: 'power', powerId,
          x: px, y: py, z: pz, baseY: py,
          phase: ri * 0.8 + li * 1.1,
          respawnTimer: 0,
        });
      });
    }

    // 7. Lines of Spinning Golden Turbo Coins along exciting curves!
    for (let ci = 0; ci < 6; ci++) {
      const startT = (0.11 + ci * 0.16) % 1;
      const laneSign = ci % 2 === 0 ? -0.22 : 0.22;
      for (let k = 0; k < 4; k++) {
        const ct = (startT + k * 0.011) % 1;
        const s = this.track.sampleAtT(ct);
        const lat = laneSign * roadW;
        const cx = s.pos.x + s.right.x * lat;
        const cz = s.pos.z + s.right.z * lat;
        const cy = s.pos.y + s.right.y * lat;
        const grp = new THREE.Group();
        const coin = new THREE.Mesh(coinGeo, coinMat);
        coin.position.y = 1.15;
        grp.add(coin);
        grp.position.set(cx, cy, cz);
        this.scene.add(grp);
        this.groundPickups.push({
          group: grp, core: coin, ring: null, kind: 'coin', powerId: 'hyper',
          x: cx, y: cy, z: cz, baseY: cy,
          phase: ci + k * 0.65,
          respawnTimer: 0,
        });
      }
    }

    // 8. Energy Crystals (charge Ultimate Skill bar + reduce cooldowns!)
    const energyCrystalGeo = new THREE.OctahedronGeometry(0.68, 0);
    energyCrystalGeo.scale(0.75, 1.55, 0.75);
    const energyCrystalMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#22d3ee').multiplyScalar(2.4),
    });
    const energyRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#c026d3').multiplyScalar(2.0),
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.pickupDisposables.push(energyCrystalGeo, energyCrystalMat, energyRingMat);

    const crystalCount = 18;
    for (let xi = 0; xi < crystalCount; xi++) {
      const ct = (0.04 + (xi / crystalCount) * 0.94) % 1;
      const s = this.track.sampleAtT(ct);
      const lanePattern = [-0.30, 0, 0.30, 0.16, -0.16];
      const lat = lanePattern[xi % lanePattern.length] * roadW;
      const ex = s.pos.x + s.right.x * lat;
      const ez = s.pos.z + s.right.z * lat;
      const ey = s.pos.y + s.right.y * lat;
      const grp = new THREE.Group();
      const core = new THREE.Mesh(energyCrystalGeo, energyCrystalMat);
      core.position.y = 1.38;
      const pad = new THREE.Mesh(floorPadGeo, energyRingMat);
      pad.position.y = 0.08;
      pad.scale.setScalar(0.75);
      grp.add(core, pad);
      grp.position.set(ex, ey, ez);
      this.scene.add(grp);
      this.groundPickups.push({
        group: grp, core, ring: null, kind: 'crystal', powerId: 'hyper',
        x: ex, y: ey, z: ez, baseY: ey,
        phase: xi * 0.95,
        respawnTimer: 0,
      });
    }
  }

  public useHeldPower() {
    if (!this.player || this.phase !== 'racing' || this.playerWrecked || this.gameMode === 'traffic') return;
    if (this.heldPower) {
      const pId = this.heldPower;
      this.heldPower = null;
      this.powerCooldowns[pId] = 0; // Ground pickups fire immediately with zero cooldown wait!
      this.activatePower(pId);
      return;
    }
    this.activatePower('cannon');
  }

  private updateGroundPickups(dt: number) {
    if (!this.player) return;
    const t = this.simTime;
    const powerNames: Record<PowerId, string> = {
      cannon: 'Plasma Cannon',
      shield: 'Aegis Shield',
      hyper: 'Hyper Drive',
      emp: 'EMP Wave',
      freeze: 'Time Freeze',
      megajump: 'Mega Jump',
      magnet: 'Energy Magnet',
      lightning: 'Sky Lightning',
      phase: 'Phase Ghost',
      repair: 'Nano Repair',
      slam: 'Gravity Slam',
      starstorm: 'Star Storm',
    };
    const allPowers: PowerId[] = [
      'cannon', 'shield', 'hyper', 'emp', 'freeze', 'megajump',
      'magnet', 'lightning', 'phase', 'repair', 'slam', 'starstorm',
    ];

    for (const gp of this.groundPickups) {
      if (gp.respawnTimer > 0) {
        gp.respawnTimer = Math.max(0, gp.respawnTimer - dt);
        if (gp.respawnTimer === 0) {
          gp.group.visible = true;
          if (gp.kind === 'power') {
            gp.powerId = allPowers[Math.floor(Math.random() * allPowers.length)];
          }
        }
        continue;
      }

      // Lively floating, bobbing & spinning arcade animation
      gp.core.rotation.y += dt * (gp.kind === 'crystal' ? 3.8 : gp.kind === 'power' ? 2.4 : 3.2);
      const bob = Math.sin(t * 3.4 + gp.phase) * 0.28;
      gp.core.position.y = (gp.kind === 'power' ? 1.48 : gp.kind === 'crystal' ? 1.38 : 1.18) + bob;
      if (gp.ring) {
        gp.ring.rotation.x = t * 1.9 + gp.phase;
        gp.ring.rotation.y = -t * 1.4;
        gp.ring.position.y = 1.48 + bob;
      }

      // Magnetic pull toward car when Energy Magnet is active
      if (this.magnetTimer > 0 && (gp.kind === 'crystal' || gp.kind === 'coin')) {
        const mdx = this.player.x - gp.x;
        const mdz = this.player.z - gp.z;
        const md = Math.hypot(mdx, mdz);
        if (md > 0.5 && md < 18) {
          gp.x += (mdx / md) * 28 * dt;
          gp.z += (mdz / md) * 28 * dt;
          gp.group.position.x = gp.x;
          gp.group.position.z = gp.z;
        }
      }

      // Player pickup collision
      const d = Math.hypot(gp.x - this.player.x, gp.z - this.player.z);
      if (d < 3.25 && Math.abs(this.player.y - gp.baseY) < 4.5 && !this.playerWrecked) {
        gp.respawnTimer = gp.kind === 'power' ? 5.0 : gp.kind === 'crystal' ? 9.5 : 8.0;
        gp.group.visible = false;
        if (gp.kind === 'coin') {
          this.coins++;
          this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 9);
          this.addUltimateCharge(6);
          this.audio.playPowerZap(1.75);
          for (let i = 0; i < 6; i++) {
            this.spawnGlowParticle(
              gp.x, gp.baseY + 1.1, gp.z,
              (Math.random() - 0.5) * 6, 3 + Math.random() * 4, (Math.random() - 0.5) * 6,
              '#fde047', 0.35
            );
          }
        } else if (gp.kind === 'crystal') {
          this.crystalsCollected++;
          const gain = this.magnetTimer > 0 ? 28 : 22;
          const wasReady = this.ultimateCharge >= 100;
          this.addUltimateCharge(gain);
          const nowReady = this.ultimateCharge >= 100;
          this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 10);
          // Shave 1.0s off all tactical ability cooldowns
          (Object.keys(this.powerCooldowns) as PowerId[]).forEach((k) => {
            if (this.powerCooldowns[k] > 0) this.powerCooldowns[k] = Math.max(0, this.powerCooldowns[k] - 1.0);
          });
          this.audio.playCrystalPickup(!wasReady && nowReady);
          this.vibrate(!wasReady && nowReady ? [25, 20, 35] : 16);
          for (let i = 0; i < 10; i++) {
            this.spawnGlowParticle(
              gp.x, gp.baseY + 1.35, gp.z,
              (Math.random() - 0.5) * 8, 2.5 + Math.random() * 4.5, (Math.random() - 0.5) * 8,
              i % 2 === 0 ? '#22d3ee' : '#e879f9', 0.42
            );
          }
          if (!wasReady && nowReady) {
            this.pushToast('ULTIMATE READY!', 'Press Q to unleash', 'amber', 2.0);
          } else {
            this.pushToast('Energy Crystal', `+${gain}% ULT`, 'cyan', 1.1);
          }
          this.emitHud();
        } else {
          this.audio.playAchievement();
          this.vibrate(25);
          for (let i = 0; i < 12; i++) {
            this.spawnGlowParticle(
              gp.x, gp.baseY + 1.3, gp.z,
              (Math.random() - 0.5) * 9, 3.5 + Math.random() * 5, (Math.random() - 0.5) * 9,
              i % 2 === 0 ? '#38bdf8' : '#ff36a3', 0.45
            );
          }
          if (!this.heldPower) {
            this.heldPower = gp.powerId;
            this.pushToast('POWER ORB!', `${powerNames[gp.powerId]} (F)`, 'cyan', 2.0);
          } else {
            this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 22);
            this.addUltimateCharge(14);
            this.pushToast('ORB BONUS!', '+22 NOS Surge', 'amber', 1.4);
          }
          this.emitHud();
        }
      }
    }
  }

  private updateFallingRocks(dt: number) {
    if (!this.player || this.fallingRocks.length === 0) return;
    for (const r of this.fallingRocks) {
      const dist = Math.hypot(r.x - this.player.x, r.z - this.player.z);
      if (r.state === 'idle' && dist < 82) {
        r.state = 'warning';
        r.timer = 1.1;
        r.warnRing.visible = true;
      } else if (r.state === 'warning') {
        r.timer -= dt;
        const pulse = 1 + Math.sin(this.simTime * 16) * 0.16;
        r.warnRing.scale.setScalar(pulse);
        if (r.timer <= 0) {
          r.state = 'falling';
          r.y = r.roadY + 18;
          r.vy = -6;
          r.mesh.visible = true;
          r.mesh.position.set(r.x, r.y, r.z);
        }
      } else if (r.state === 'falling') {
        r.vy -= 26 * dt;
        r.y += r.vy * dt;
        r.mesh.rotation.x += dt * 4;
        r.mesh.rotation.z += dt * 3;
        if (r.y <= r.roadY + r.radius) {
          r.y = r.roadY + r.radius;
          r.vy = -r.vy * 0.35;
          r.state = 'rolling';
          r.warnRing.visible = false;
          r.vx = (Math.random() - 0.5) * 4;
          r.vz = (Math.random() - 0.5) * 4;
          this.audio.playHeavyLanding(0.5);
        }
        r.mesh.position.set(r.x, r.y, r.z);
      } else if (r.state === 'rolling') {
        r.x += r.vx * dt;
        r.z += r.vz * dt;
        r.vx *= 0.96;
        r.vz *= 0.96;
        r.mesh.position.set(r.x, r.y, r.z);
        if (dist < 2.25 && this.playerAirY < 1.2 && this.phaseTimer <= 0 && !this.playerWrecked) {
          this.player.speed *= 0.78;
          this.cameraShake = Math.max(this.cameraShake, 0.28);
          this.audio.playCollision(0.85);
          this.applyPlayerDamage(24, 'Rockfall');
          this.vibrate(50);
          this.pushToast('Rockfall!', 'Watch Out', 'rose', 1.2);
          r.vx = this.player.vx * 1.1;
          r.vz = this.player.vz * 1.1;
        }
        if (dist > 140) {
          r.state = 'idle';
          r.mesh.visible = false;
        }
      }
    }
  }

  private updateDestructibles(dt: number) {
    if (!this.player) return;
    for (const p of this.destructibles) {
      if (!p.hit) {
        const d = Math.hypot(p.x - this.player.x, p.z - this.player.z);
        if (d < 1.85 && Math.abs(this.player.speed) > 4) {
          p.hit = true;
          p.vx = this.player.vx * 1.15 + (Math.random() - 0.5) * 6;
          p.vz = this.player.vz * 1.15 + (Math.random() - 0.5) * 6;
          p.vy = 5.5 + Math.random() * 4.5;
          p.spinX = (Math.random() - 0.5) * 14;
          p.spinZ = (Math.random() - 0.5) * 14;
          this.audio.playCollision(0.28);
          this.vibrate(18);
        }
      } else {
        p.vy -= 14.5 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.y < p.baseY) {
          p.y = p.baseY;
          p.vy *= -0.35;
          p.vx *= 0.82;
          p.vz *= 0.82;
          p.spinX *= 0.78;
          p.spinZ *= 0.78;
        }
        p.mesh.position.set(p.x, p.y, p.z);
        p.mesh.rotation.x += p.spinX * dt;
        p.mesh.rotation.z += p.spinZ * dt;
      }
    }
  }

  private ensurePowerAssets() {
    if (!this.boltGeo) {
      this.boltGeo = new THREE.CylinderGeometry(0.11, 0.14, 2.3, 8);
      this.boltGeo.rotateX(Math.PI / 2);
      this.boltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 9.5, 14.0) });
      this.starGeo = new THREE.OctahedronGeometry(0.42, 0);
      this.starMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(12.5, 8.8, 1.8) });
      this.ringGeo = new THREE.RingGeometry(0.75, 1.0, 36);
      this.ringGeo.rotateX(-Math.PI / 2);
      this.ringEmpMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.5, 6.2, 11.0),
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      this.ringSlamMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(11.0, 5.2, 0.8),
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const boltSkyGeo = new THREE.CylinderGeometry(0.28, 0.45, 58, 10);
      this.lightningMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(5.5, 10.5, 14.5),
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.lightningMesh = new THREE.Mesh(boltSkyGeo, this.lightningMat);
      this.lightningMesh.visible = false;
      this.scene.add(this.lightningMesh);
      this.domeGeo = new THREE.SphereGeometry(1, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.5);
      this.enemyBoltMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(12.0, 2.2, 5.5) });
    }
  }

  private addUltimateCharge(amount: number) {
    this.ultimateCharge = Math.max(0, Math.min(100, this.ultimateCharge + amount));
  }

  private spawnShockDome(x: number, y: number, z: number, colorHex: number, maxRadius: number, speed: number, slowDuration: number) {
    this.ensurePowerAssets();
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.46,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      wireframe: true,
    });
    const mesh = new THREE.Mesh(this.domeGeo!, mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(1);
    this.scene.add(mesh);
    this.shockDomes.push({
      mesh, x, y, z, radius: 1, maxRadius, speed, slowDuration, hitIds: new Set<string>(),
    });
  }

  private spawnExhaustShockwave(r: RacerState, stage: 1 | 2) {
    if (!this.exhaustWaveGeo) {
      this.exhaustWaveGeo = new THREE.TorusGeometry(0.42, 0.085, 10, 28);
    }
    const fx = Math.sin(r.heading);
    const fz = Math.cos(r.heading);
    const rx = Math.cos(r.heading);
    const rz = -Math.sin(r.heading);
    const forward = new THREE.Vector3(fx, 0, fz).normalize();
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), forward);
    const waveCount = stage === 2 ? 2 : 1;
    for (let i = 0; i < waveCount; i++) {
      const color = stage === 2 ? (i === 0 ? 0xff5a00 : 0xff1fa3) : 0x00e5ff;
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: stage === 2 ? 0.92 : 0.84,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.exhaustWaveGeo, mat);
      const backDist = 2.05 + i * 0.55;
      mesh.position.set(r.x - fx * backDist, r.y + 0.56, r.z - fz * backDist);
      mesh.quaternion.copy(quat);
      this.scene.add(mesh);
      this.exhaustWaves.push({
        mesh,
        age: 0,
        life: stage === 2 ? 0.44 + i * 0.08 : 0.34,
        vx: -fx * (12 + i * 5) + r.vx * 0.35,
        vy: 0.4,
        vz: -fz * (12 + i * 5) + r.vz * 0.35,
        maxScale: stage === 2 ? 5.6 + i * 1.4 : 3.9,
      });
    }
    // High-velocity rear exhaust spark burst matching boost tier
    const exhaustX = r.x - fx * 2.1;
    const exhaustZ = r.z - fz * 2.1;
    const burstCount = stage === 2 ? 18 : 10;
    for (let k = 0; k < burstCount; k++) {
      const side = (k % 2 === 0 ? -0.45 : 0.45) + (Math.random() - 0.5) * 0.35;
      const col = stage === 2 ? (k % 2 === 0 ? '#ff6a00' : '#ff1fa3') : '#00f0ff';
      this.spawnGlowParticle(
        exhaustX + rx * side,
        r.y + 0.42 + (Math.random() - 0.5) * 0.25,
        exhaustZ + rz * side,
        -fx * (14 + Math.random() * 14) + (Math.random() - 0.5) * 5,
        0.8 + Math.random() * 2.2,
        -fz * (14 + Math.random() * 14) + (Math.random() - 0.5) * 5,
        col,
        stage === 2 ? 0.48 : 0.36
      );
    }
  }

  private clearPowerVisuals() {
    for (const pr of this.projectiles) this.scene.remove(pr.mesh);
    this.projectiles = [];
    for (const rg of this.shockRings) this.scene.remove(rg.mesh);
    this.shockRings = [];
    for (const ew of this.exhaustWaves) {
      this.scene.remove(ew.mesh);
      ew.mesh.material.dispose();
    }
    this.exhaustWaves = [];
    for (const dm of this.shockDomes) {
      this.scene.remove(dm.mesh);
      dm.mesh.material.dispose();
    }
    this.shockDomes = [];
    if (this.lightningMesh) this.lightningMesh.visible = false;
  }

  private spawnExplosionBurst(x: number, y: number, z: number, count = 20) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 14;
      const col = i % 3 === 0 ? '#fde047' : i % 3 === 1 ? '#fb923c' : '#ef4444';
      this.spawnGlowParticle(
        x + (Math.random() - 0.5) * 1.4,
        y + 0.5 + Math.random() * 0.9,
        z + (Math.random() - 0.5) * 1.4,
        Math.cos(ang) * spd,
        3.5 + Math.random() * 9.5,
        Math.sin(ang) * spd,
        col,
        0.55 + Math.random() * 0.35
      );
    }
    for (let i = 0; i < 7; i++) {
      this.spawnSmoke(
        x + (Math.random() - 0.5) * 1.6,
        y + 0.8 + Math.random() * 0.8,
        z + (Math.random() - 0.5) * 1.6,
        (Math.random() - 0.5) * 4,
        2.5 + Math.random() * 3.5,
        (Math.random() - 0.5) * 4,
        '#1f242d',
        1.15
      );
    }
  }

  private applyPlayerDamage(amount: number, reason: string) {
    if (!this.player || this.phase !== 'racing' || this.playerWrecked) return;
    if (this.shieldTimer > 0 || this.spawnInvuln > 0 || this.phaseTimer > 0) {
      if (this.shieldTimer > 0) {
        this.spawnGlowParticle(this.player.x, this.player.y + 1.0, this.player.z, 0, 5, 0, '#38bdf8', 0.38);
      }
      return;
    }
    this.playerHealth = Math.max(0, this.playerHealth - amount);
    const dmgNorm = 1 - this.playerHealth / 100;
    this.player.car.setDamageState(dmgNorm);
    if (this.playerHealth <= 0) {
      this.playerWrecked = true;
      this.wreckTimer = 2.2;
      this.audio.playExplosion(1.0);
      this.cameraShake = Math.max(this.cameraShake, 0.55);
      this.spawnExplosionBurst(this.player.x, this.player.y, this.player.z, 26);
      this.pushToast('WRECKED!', reason, 'rose', 2.1);
      this.vibrate(90);
      this.emitHud();
    }
  }

  private respawnPlayerAfterWreck() {
    if (!this.player || !this.track) return;
    this.playerWrecked = false;
    this.playerHealth = 100;
    this.spawnInvuln = 2.5;
    this.playerAirY = 0;
    this.playerAirVy = 0;
    this.playerOnGround = true;
    const s = this.track.samples[this.player.trackIdx];
    this.player.x = s.pos.x;
    this.player.y = s.pos.y;
    this.player.z = s.pos.z;
    this.player.heading = Math.atan2(s.tangent.x, s.tangent.z);
    this.player.vx = s.tangent.x * 20;
    this.player.vz = s.tangent.z * 20;
    this.player.speed = 20;
    this.player.lateralSpeed = 0;
    this.player.lateral = 0;
    this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + 40);
    this.player.car.setDamageState(0);
    this.player.car.setShieldActive(true, this.simTime);
    this.audio.playShieldActivate();
    this.pushToast('Respawned', '100% Armor + Shield', 'emerald', 1.8);
    this.emitHud();
  }

  public activatePower(id: PowerId) {
    if (!this.player || this.phase !== 'racing' || this.playerWrecked || this.gameMode === 'traffic') return;
    if (this.powerCooldowns[id] > 0) return;
    this.ensurePowerAssets();
    this.powerCooldowns[id] = this.powerMaxCooldowns[id];
    const p = this.player;
    const fx = Math.sin(p.heading);
    const fz = Math.cos(p.heading);
    const rx = Math.cos(p.heading);
    const rz = -Math.sin(p.heading);

    switch (id) {
      case 'cannon': {
        this.audio.playPlasmaShot();
        p.car.flashCannons();
        const lockId = this.lockedRivalId ?? undefined;
        const mesh = new THREE.Mesh(this.boltGeo!, this.boltMat!);
        const bx = p.x + fx * 2.6;
        const by = p.y + 0.65;
        const bz = p.z + fz * 2.6;
        mesh.position.set(bx, by, bz);
        mesh.rotation.y = p.heading;
        mesh.scale.set(1.45, 1.45, 1.45);
        this.scene.add(mesh);
        const boltSpd = Math.max(105, Math.abs(p.speed) + 82);
        this.projectiles.push({
          mesh, kind: 'bolt', x: bx, y: by, z: bz,
          vx: fx * boltSpd, vy: 0, vz: fz * boltSpd, life: 2.6,
          targetId: lockId, homing: true,
        });
        this.pushToast('PLASMA CANNON', lockId ? 'Homing Lock Fired!' : 'Pulse Fired!', 'cyan', 1.2);
        break;
      }
      case 'shield': {
        this.shieldTimer = 6.0;
        this.audio.playShieldActivate();
        this.pushToast('Aegis Shield', 'Reflect + Knockback 6s', 'cyan', 1.8);
        break;
      }
      case 'hyper': {
        this.hyperTimer = 2.6;
        p.boostPadTimer = Math.max(p.boostPadTimer, 2.4);
        p.nos = Math.min(p.spec.nosCapacity, p.nos + 35);
        this.audio.playPowerZap(1.35);
        this.cameraShake = Math.max(this.cameraShake, 0.28);
        this.pushToast('Hyper Drive', 'Warp Surge!', 'amber', 1.6);
        break;
      }
      case 'emp': {
        const ring = new THREE.Mesh(this.ringGeo!, this.ringEmpMat!);
        ring.position.set(p.x, p.y + 0.25, p.z);
        this.scene.add(ring);
        this.shockRings.push({ mesh: ring, x: p.x, y: p.y + 0.25, z: p.z, radius: 1, maxRadius: 56, speed: 62 });
        this.spawnShockDome(p.x, p.y, p.z, 0x22d3ee, 56, 60, 3.0);
        this.audio.playPowerZap(0.75);
        this.cameraShake = Math.max(this.cameraShake, 0.30);
        this.pushToast('EMP DOME!', 'Rivals Slowed 50% · 3s', 'cyan', 1.8);
        break;
      }
      case 'freeze': {
        this.freezeTimer = 3.0;
        this.spawnShockDome(p.x, p.y, p.z, 0x7dd3fc, 64, 68, 3.0);
        this.audio.playShieldActivate();
        this.pushToast('TIME FREEZE!', 'Rivals Slowed 50% · 3s', 'cyan', 1.8);
        break;
      }
      case 'megajump': {
        if (this.playerOnGround || this.playerAirY < 1.2) {
          this.playerAirVy = 22.8;
          this.playerOnGround = false;
          this.megajumpActive = true;
          this.airRollAccum = 0;
          this.airPitchAccum = 0;
          this.playerAirtime = 0;
          this.audio.playJumpTakeoff();
          this.pushToast('MEGA JUMP!', 'A/D or W/S Stunt!', 'emerald', 1.5);
        }
        break;
      }
      case 'magnet': {
        this.magnetTimer = 5.0;
        this.audio.playPowerZap(1.1);
        this.pushToast('Energy Magnet', 'Draining NOS 5s', 'emerald', 1.7);
        break;
      }
      case 'lightning': {
        // Strike nearest rival or police cruiser with a sky bolt
        let tx = p.x + fx * 26;
        let ty = p.y;
        let tz = p.z + fz * 26;
        let bestD = 95;
        let hitTarget: (() => void) | null = null;
        for (const r of this.racers) {
          if (r.isPlayer) continue;
          const d = Math.hypot(r.x - p.x, r.z - p.z);
          if (d < bestD) {
            bestD = d; tx = r.x; ty = r.y; tz = r.z;
            hitTarget = () => {
              r.speed *= 0.25;
              r.vx *= 0.25;
              r.vz *= 0.25;
              this.kills++;
              p.nos = Math.min(p.spec.nosCapacity, p.nos + 25);
              this.spawnExplosionBurst(r.x, r.y, r.z, 18);
            };
          }
        }
        for (const pol of this.policeUnits) {
          if (!pol.active) continue;
          const d = Math.hypot(pol.mesh.position.x - p.x, pol.mesh.position.z - p.z);
          if (d < bestD) {
            bestD = d; tx = pol.mesh.position.x; ty = pol.mesh.position.y; tz = pol.mesh.position.z;
            hitTarget = () => {
              pol.speed = 0;
              pol.trackT = (pol.trackT - 0.04 + 1) % 1;
              this.kills++;
              p.nos = Math.min(p.spec.nosCapacity, p.nos + 30);
              this.spawnExplosionBurst(tx, ty, tz, 20);
            };
          }
        }
        if (this.lightningMesh) {
          this.lightningMesh.position.set(tx, ty + 29, tz);
          this.lightningMesh.visible = true;
          this.lightningTimer = 0.34;
        }
        if (hitTarget) hitTarget();
        this.audio.playExplosion(0.8);
        this.cameraShake = Math.max(this.cameraShake, 0.25);
        this.pushToast('Sky Lightning', 'Direct Strike!', 'cyan', 1.6);
        break;
      }
      case 'phase': {
        this.phaseTimer = 5.0;
        p.car.setGhostMode(true);
        this.audio.playShieldActivate();
        this.pushToast('Phase Ghost', 'Intangible 5s', 'cyan', 1.7);
        break;
      }
      case 'repair': {
        this.playerHealth = Math.min(100, this.playerHealth + 55);
        p.car.setDamageState(1 - this.playerHealth / 100);
        this.audio.playAchievement();
        for (let i = 0; i < 14; i++) {
          this.spawnGlowParticle(
            p.x + (Math.random() - 0.5) * 2.2,
            p.y + 0.6 + Math.random() * 1.2,
            p.z + (Math.random() - 0.5) * 2.2,
            (Math.random() - 0.5) * 3, 2.5 + Math.random() * 3.5, (Math.random() - 0.5) * 3,
            '#34d399', 0.65
          );
        }
        this.pushToast('Nano Repair', '+55% Armor', 'emerald', 1.6);
        break;
      }
      case 'slam': {
        const ring = new THREE.Mesh(this.ringGeo!, this.ringSlamMat!);
        ring.position.set(p.x, p.y + 0.22, p.z);
        this.scene.add(ring);
        this.shockRings.push({ mesh: ring, x: p.x, y: p.y + 0.22, z: p.z, radius: 1, maxRadius: 36, speed: 52 });
        this.audio.playHeavyLanding(1.0);
        this.cameraShake = Math.max(this.cameraShake, 0.36);
        this.blastNearbyTargets(p.x, p.z, 30, 32);
        this.pushToast('Gravity Slam', 'Shockwave!', 'amber', 1.6);
        break;
      }
      case 'starstorm': {
        this.audio.playPowerZap(1.55);
        for (let i = -2; i <= 2; i++) {
          const ang = p.heading + i * 0.14;
          const mesh = new THREE.Mesh(this.starGeo!, this.starMat!);
          const bx = p.x + Math.sin(ang) * 2.4;
          const by = p.y + 1.0;
          const bz = p.z + Math.cos(ang) * 2.4;
          mesh.position.set(bx, by, bz);
          this.scene.add(mesh);
          const spd = Math.max(88, Math.abs(p.speed) + 64);
          this.projectiles.push({
            mesh, kind: 'star', x: bx, y: by, z: bz,
            vx: Math.sin(ang) * spd, vy: 0, vz: Math.cos(ang) * spd, life: 2.3,
          });
        }
        this.pushToast('Star Storm', '5x Homing Orbs!', 'amber', 1.7);
        break;
      }
    }
    this.emitHud();
  }

  private blastNearbyTargets(cx: number, cz: number, radius: number, pushPower: number) {
    for (const r of this.racers) {
      if (r.isPlayer) continue;
      const d = Math.hypot(r.x - cx, r.z - cz);
      if (d < radius) {
        const inv = 1 / Math.max(0.5, d);
        r.vx += (r.x - cx) * inv * pushPower;
        r.vz += (r.z - cz) * inv * pushPower;
        r.speed *= 0.42;
        this.spawnExplosionBurst(r.x, r.y, r.z, 10);
      }
    }
    for (const tc of this.trafficCars) {
      const d = Math.hypot(tc.mesh.position.x - cx, tc.mesh.position.z - cz);
      if (d < radius) {
        tc.lateral += Math.sign(tc.lateral || 1) * 3.5;
        tc.trackT = (tc.trackT - 0.015 + 1) % 1;
        this.spawnExplosionBurst(tc.mesh.position.x, tc.mesh.position.y, tc.mesh.position.z, 10);
        this.kills++;
      }
    }
    for (const pol of this.policeUnits) {
      if (!pol.active) continue;
      const d = Math.hypot(pol.mesh.position.x - cx, pol.mesh.position.z - cz);
      if (d < radius) {
        pol.speed = 0;
        pol.trackT = (pol.trackT - 0.03 + 1) % 1;
        this.spawnExplosionBurst(pol.mesh.position.x, pol.mesh.position.y, pol.mesh.position.z, 12);
        this.kills++;
      }
    }
    for (const prop of this.destructibles) {
      if (prop.hit) continue;
      const d = Math.hypot(prop.x - cx, prop.z - cz);
      if (d < radius) {
        const inv = 1 / Math.max(0.5, d);
        prop.hit = true;
        prop.vx = (prop.x - cx) * inv * 18;
        prop.vz = (prop.z - cz) * inv * 18;
        prop.vy = 8 + Math.random() * 5;
        prop.spinX = (Math.random() - 0.5) * 18;
        prop.spinZ = (Math.random() - 0.5) * 18;
      }
    }
  }

  private updatePowersAndProjectiles(dt: number) {
    if (!this.player) return;
    const p = this.player;

    // Cooldowns & active buff timers
    (Object.keys(this.powerCooldowns) as PowerId[]).forEach((k) => {
      if (this.powerCooldowns[k] > 0) this.powerCooldowns[k] = Math.max(0, this.powerCooldowns[k] - dt);
    });
    if (this.shieldTimer > 0) this.shieldTimer = Math.max(0, this.shieldTimer - dt);
    if (this.spawnInvuln > 0) this.spawnInvuln = Math.max(0, this.spawnInvuln - dt);
    if (this.hyperTimer > 0) {
      this.hyperTimer = Math.max(0, this.hyperTimer - dt);
      p.speed = Math.min(118, p.speed + 28 * dt);
    }
    if (this.freezeTimer > 0) this.freezeTimer = Math.max(0, this.freezeTimer - dt);
    if (this.phaseTimer > 0) {
      this.phaseTimer = Math.max(0, this.phaseTimer - dt);
      if (this.phaseTimer === 0) p.car.setGhostMode(false);
    }
    if (this.magnetTimer > 0) {
      this.magnetTimer = Math.max(0, this.magnetTimer - dt);
      p.nos = Math.min(p.spec.nosCapacity, p.nos + 22 * dt);
      p.speed = Math.min(108, p.speed + 9 * dt);
    }

    // Update car shield dome visual
    p.car.setShieldActive(this.shieldTimer > 0 || this.spawnInvuln > 0, this.simTime);

    // Damage smoke when HP < 45%
    if (this.playerHealth < 45 && !this.playerWrecked) {
      this.damageSmokeTimer -= dt;
      if (this.damageSmokeTimer <= 0) {
        this.damageSmokeTimer = this.playerHealth < 22 ? 0.06 : 0.14;
        const fx = Math.sin(p.heading);
        const fz = Math.cos(p.heading);
        this.spawnSmoke(p.x + fx * 1.4, p.y + 0.85, p.z + fz * 1.4, (Math.random() - 0.5) * 1.2, 2.2, (Math.random() - 0.5) * 1.2, '#232730', 0.72);
      }
    }

    // Wrecked auto-respawn countdown
    if (this.playerWrecked) {
      this.wreckTimer -= dt;
      if (this.wreckTimer <= 0) {
        this.respawnPlayerAfterWreck();
      }
    }

    // Lightning flash fade
    if (this.lightningTimer > 0 && this.lightningMesh && this.lightningMat) {
      this.lightningTimer -= dt;
      this.lightningMat.opacity = Math.max(0, this.lightningTimer * 3.0);
      if (this.lightningTimer <= 0) this.lightningMesh.visible = false;
    }

    // Expanding shockwave rings
    for (let i = this.shockRings.length - 1; i >= 0; i--) {
      const rg = this.shockRings[i];
      rg.radius += rg.speed * dt;
      rg.mesh.scale.setScalar(rg.radius);
      const frac = 1 - rg.radius / rg.maxRadius;
      (rg.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, frac * 0.9);
      if (rg.radius >= rg.maxRadius) {
        this.scene.remove(rg.mesh);
        this.shockRings.splice(i, 1);
      }
    }

    // Expanding Drift-to-Boost rear exhaust shockwaves
    for (let i = this.exhaustWaves.length - 1; i >= 0; i--) {
      const ew = this.exhaustWaves[i];
      ew.age += dt;
      const t = Math.min(1, ew.age / ew.life);
      const sc = THREE.MathUtils.lerp(0.65, ew.maxScale, 1 - Math.pow(1 - t, 2));
      ew.mesh.scale.setScalar(sc);
      ew.mesh.position.x += ew.vx * dt;
      ew.mesh.position.y += ew.vy * dt;
      ew.mesh.position.z += ew.vz * dt;
      ew.mesh.material.opacity = Math.max(0, (1 - t) * 0.9);
      if (ew.age >= ew.life) {
        this.scene.remove(ew.mesh);
        ew.mesh.material.dispose();
        this.exhaustWaves.splice(i, 1);
      }
    }

    // Compute live Plasma Cannon target lock ahead of player & project reticle screen coords
    let bestTarget: RacerState | null = null;
    let bestScore = 145;
    const pfx = Math.sin(p.heading);
    const pfz = Math.cos(p.heading);
    for (const r of this.racers) {
      if (r.isPlayer) continue;
      const dx = r.x - p.x;
      const dz = r.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d < 4 || d > 145) continue;
      const dot = (dx * pfx + dz * pfz) / d;
      if (dot > 0.38 && d < bestScore) {
        bestScore = d;
        bestTarget = r;
      }
    }
    this.lockedRivalId = bestTarget ? bestTarget.id : null;
    if (bestTarget && this.phase === 'racing') {
      _vecA.set(bestTarget.x, bestTarget.y + 1.45, bestTarget.z).project(this.camera);
      if (_vecA.z < 1 && _vecA.x >= -0.95 && _vecA.x <= 0.95 && _vecA.y >= -0.95 && _vecA.y <= 0.95) {
        this.targetLockHud = {
          x: (_vecA.x * 0.5 + 0.5),
          y: (-_vecA.y * 0.5 + 0.5),
          dist: Math.round(bestScore),
          name: bestTarget.name,
        };
      } else {
        this.targetLockHud = null;
      }
    } else {
      this.targetLockHud = null;
    }

    // Passive Ultimate charge while racing & bonus while drifting
    if (this.phase === 'racing' && !this.playerWrecked) {
      this.addUltimateCharge(dt * (p.drifting ? 4.8 : 1.35));
    }

    // Expanding EMP / Time Freeze shockwave domes (slow rivals by 50% for 3 seconds!)
    for (let i = this.shockDomes.length - 1; i >= 0; i--) {
      const dm = this.shockDomes[i];
      dm.radius += dm.speed * dt;
      dm.mesh.scale.setScalar(dm.radius);
      const frac = 1 - dm.radius / dm.maxRadius;
      dm.mesh.material.opacity = Math.max(0, frac * 0.55);
      for (const r of this.racers) {
        if (r.isPlayer || dm.hitIds.has(r.id)) continue;
        const d = Math.hypot(r.x - dm.x, r.z - dm.z);
        if (d <= dm.radius + 2.0) {
          dm.hitIds.add(r.id);
          r.slowTimer = Math.max(r.slowTimer, dm.slowDuration);
          r.speed *= 0.55;
          this.spawnExplosionBurst(r.x, r.y + 0.4, r.z, 8);
          this.addUltimateCharge(8);
        }
      }
      for (const pol of this.policeUnits) {
        if (!pol.active) continue;
        const pid = `pol_${pol.mesh.id}`;
        if (dm.hitIds.has(pid)) continue;
        const d = Math.hypot(pol.mesh.position.x - dm.x, pol.mesh.position.z - dm.z);
        if (d <= dm.radius + 2.0) {
          dm.hitIds.add(pid);
          pol.speed *= 0.35;
          this.spawnExplosionBurst(pol.mesh.position.x, pol.mesh.position.y, pol.mesh.position.z, 8);
        }
      }
      if (dm.radius >= dm.maxRadius) {
        this.scene.remove(dm.mesh);
        dm.mesh.material.dispose();
        this.shockDomes.splice(i, 1);
      }
    }

    // Active projectiles (homing plasma bolts, enemy bolts & homing starburst orbs)
    let closestThreat: { from: string; dist: number } | null = null;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      pr.life -= dt;
      if (pr.kind === 'enemyBolt') {
        if (pr.homing && !this.playerWrecked) {
          const dx = p.x - pr.x;
          const dz = p.z - pr.z;
          const d = Math.hypot(dx, dz);
          if (d > 0.5 && d < 90) {
            const spd = Math.hypot(pr.vx, pr.vz);
            pr.vx += ((dx / d) * spd - pr.vx) * Math.min(1, dt * 3.8);
            pr.vz += ((dz / d) * spd - pr.vz) * Math.min(1, dt * 3.8);
            pr.mesh.rotation.y = Math.atan2(pr.vx, pr.vz);
          }
        }
        pr.x += pr.vx * dt;
        pr.z += pr.vz * dt;
        pr.mesh.position.set(pr.x, pr.y, pr.z);
        const distToP = Math.hypot(p.x - pr.x, p.z - pr.z);
        let hitP = false;
        if (distToP < 2.9 && this.playerAirY < 1.8) {
          if (this.shieldTimer > 0) {
            // Aegis Shield absorbs incoming bolt & grants speed surge!
            p.boostPadTimer = Math.max(p.boostPadTimer, 1.05);
            this.driftBoostStage = Math.max(this.driftBoostStage, 1) as 0 | 1 | 2;
            this.driftBoostTimer = Math.max(this.driftBoostTimer, 0.95);
            p.nos = Math.min(p.spec.nosCapacity, p.nos + 15);
            this.fovPunch = Math.max(this.fovPunch, 6.5);
            this.addUltimateCharge(16);
            this.audio.playShieldBlock();
            this.spawnExplosionBurst(pr.x, pr.y, pr.z, 10);
            this.pushToast('SHIELD ABSORB!', 'Speed Surge +15 NOS', 'cyan', 1.4);
          } else {
            this.applyPlayerDamage(16, 'Rival Plasma');
            p.speed *= 0.72;
            this.cameraShake = Math.max(this.cameraShake, 0.25);
            this.spawnExplosionBurst(pr.x, pr.y, pr.z, 12);
          }
          hitP = true;
        }
        if (hitP || pr.life <= 0) {
          this.scene.remove(pr.mesh);
          this.projectiles.splice(i, 1);
        } else if (!this.playerWrecked && distToP < 110) {
          if (!closestThreat || distToP < closestThreat.dist) {
            closestThreat = { from: pr.fromName ?? 'RIVAL', dist: Math.round(distToP) };
          }
        }
        continue;
      }

      if (pr.kind === 'star' || (pr.kind === 'bolt' && pr.homing)) {
        if (pr.kind === 'star') {
          pr.mesh.rotation.y += dt * 7;
          pr.mesh.rotation.x += dt * 5;
        }
        let tx = 0, tz = 0, found = false, best = pr.kind === 'bolt' ? 145 : 55;
        if (pr.targetId) {
          const locked = this.racers.find((rr) => rr.id === pr.targetId);
          if (locked) {
            tx = locked.x;
            tz = locked.z;
            best = Math.hypot(tx - pr.x, tz - pr.z);
            found = true;
          }
        }
        if (!found) {
          for (const r of this.racers) {
            if (r.isPlayer) continue;
            const d = Math.hypot(r.x - pr.x, r.z - pr.z);
            if (d < best) { best = d; tx = r.x; tz = r.z; found = true; }
          }
          for (const tc of this.trafficCars) {
            const d = Math.hypot(tc.mesh.position.x - pr.x, tc.mesh.position.z - pr.z);
            if (d < best) { best = d; tx = tc.mesh.position.x; tz = tc.mesh.position.z; found = true; }
          }
        }
        if (found) {
          const spd = Math.hypot(pr.vx, pr.vz);
          const dx = (tx - pr.x) / Math.max(0.1, best);
          const dz = (tz - pr.z) / Math.max(0.1, best);
          const turnRate = pr.kind === 'bolt' ? 11.5 : 6.0;
          pr.vx += (dx * spd - pr.vx) * Math.min(1, dt * turnRate);
          pr.vz += (dz * spd - pr.vz) * Math.min(1, dt * turnRate);
          if (pr.kind === 'bolt') {
            pr.mesh.rotation.y = Math.atan2(pr.vx, pr.vz);
            if (Math.random() < 0.65) {
              this.spawnGlowParticle(pr.x, pr.y, pr.z, 0, 0.5, 0, '#00f0ff', 0.28);
            }
          }
        }
      }
      pr.x += pr.vx * dt;
      pr.z += pr.vz * dt;
      pr.mesh.position.set(pr.x, pr.y, pr.z);

      let hit = false;
      // Hit rivals — stun & spin them out!
      for (const r of this.racers) {
        if (r.isPlayer) continue;
        if (Math.hypot(r.x - pr.x, r.z - pr.z) < 3.1) {
          r.speed *= 0.22;
          r.vx *= 0.22;
          r.vz *= 0.22;
          r.stunTimer = Math.max(r.stunTimer, pr.kind === 'bolt' ? 1.8 : 1.3);
          this.kills++;
          p.nos = Math.min(p.spec.nosCapacity, p.nos + 18);
          this.addUltimateCharge(18);
          this.spawnExplosionBurst(r.x, r.y, r.z, 18);
          this.audio.playExplosion(0.68);
          this.pushToast(pr.kind === 'bolt' ? 'LOCK HIT!' : 'HIT!', `${r.name} Spun Out!`, 'cyan', 1.35);
          hit = true;
          break;
        }
      }
      // Hit traffic
      if (!hit) {
        for (const tc of this.trafficCars) {
          if (Math.hypot(tc.mesh.position.x - pr.x, tc.mesh.position.z - pr.z) < 2.7) {
            this.spawnExplosionBurst(tc.mesh.position.x, tc.mesh.position.y, tc.mesh.position.z, 16);
            tc.trackT = (tc.trackT + 0.12) % 1;
            this.kills++;
            p.nos = Math.min(p.spec.nosCapacity, p.nos + 18);
            this.addUltimateCharge(12);
            this.audio.playExplosion(0.75);
            this.pushToast('BOOM!', 'Traffic KO', 'amber', 1.1);
            hit = true;
            break;
          }
        }
      }
      // Hit police
      if (!hit) {
        for (const pol of this.policeUnits) {
          if (!pol.active) continue;
          if (Math.hypot(pol.mesh.position.x - pr.x, pol.mesh.position.z - pr.z) < 2.9) {
            this.spawnExplosionBurst(pol.mesh.position.x, pol.mesh.position.y, pol.mesh.position.z, 18);
            pol.speed = 0;
            pol.trackT = (pol.trackT - 0.05 + 1) % 1;
            this.kills++;
            p.nos = Math.min(p.spec.nosCapacity, p.nos + 22);
            this.addUltimateCharge(15);
            this.audio.playExplosion(0.85);
            this.pushToast('KO!', 'Interceptor Down', 'emerald', 1.3);
            hit = true;
            break;
          }
        }
      }
      // Hit boulders
      if (!hit) {
        for (const rk of this.fallingRocks) {
          if (rk.state !== 'falling' && rk.state !== 'rolling') continue;
          if (Math.hypot(rk.x - pr.x, rk.z - pr.z) < 2.5) {
            this.spawnExplosionBurst(rk.x, rk.y, rk.z, 12);
            rk.state = 'idle';
            rk.mesh.visible = false;
            this.audio.playExplosion(0.5);
            hit = true;
            break;
          }
        }
      }

      if (hit || pr.life <= 0) {
        this.scene.remove(pr.mesh);
        this.projectiles.splice(i, 1);
      }
    }
    this.incomingAttackHud = closestThreat;
  }

  public setGameMode(mode: GameMode) {
    const prevMode = this.gameMode;
    if (prevMode === mode) return;
    this.gameMode = mode;
    if (mode !== 'multiplayer') {
      this.disconnectMultiplayer();
    }
    if (mode === 'traffic' || mode === 'pursuit' || prevMode === 'traffic' || prevMode === 'pursuit') {
      const targetTrack: TrackId = mode === 'traffic' || mode === 'pursuit' ? 'midnight' : this.currentTrackId;
      this.loadTrack(targetTrack);
    }
    this.emitHud();
  }

  public connectMultiplayerRoom(roomCode: string, playerName: string) {
    const cleanRoom = (roomCode || 'APEX1').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'APEX1';
    const cleanName = (playerName || 'Racer').trim().slice(0, 16) || 'Racer';
    this.mpRoomCode = cleanRoom;
    this.mpPlayerName = cleanName;
    const swatch = PAINT_SWATCHES.find((s) => s.id === this.currentPaintId) ?? PAINT_SWATCHES[0];
    this.mp?.connect({
      room: cleanRoom,
      name: cleanName,
      carId: this.currentCarId,
      paintHex: swatch.hex,
      trackId: this.currentTrackId,
    });
    this.emitHud();
  }

  public disconnectMultiplayer() {
    this.mp?.disconnect();
    for (const id of Array.from(this.mpPeers.keys())) {
      this.removeRemotePeer(id);
    }
    this.mpConnected = false;
    this.mpOnlineCount = 1;
    this.emitHud();
  }

  public triggerShockwave() {
    if (!this.player || this.phase !== 'racing' || this.playerWrecked || this.gameMode === 'traffic') return;
    if (this.shockwaveCooldown > 0 && this.ultimateCharge < 100) return;
    const isUltimate = this.ultimateCharge >= 100;
    if (isUltimate) this.ultimateCharge = 0;
    this.shockwaveTimer = isUltimate ? 2.2 : 1.6;
    this.shockwaveCooldown = isUltimate ? 2.5 : 4.5;
    this.player.nos = Math.min(this.player.spec.nosCapacity, this.player.nos + (isUltimate ? 30 : 15));
    this.player.boostPadTimer = Math.max(this.player.boostPadTimer, isUltimate ? 2.1 : 1.35);
    this.fovPunch = Math.max(this.fovPunch, isUltimate ? 13 : 8);
    this.player.car.setShockwaveActive(true, this.simTime);
    this.spawnShockDome(this.player.x, this.player.y, this.player.z, isUltimate ? 0xe879f9 : 0x38bdf8, isUltimate ? 48 : 30, 62, 3.0);
    this.audio.playShieldActivate();
    this.cameraShake = Math.max(this.cameraShake, isUltimate ? 0.34 : 0.24);
    this.vibrate(isUltimate ? 60 : 40);
    this.pushToast(isUltimate ? 'ULTIMATE SHOCKWAVE!' : 'SHOCKWAVE 360°', isUltimate ? 'Overdrive + Slow!' : 'Smash nearby cars!', 'amber', 1.6);

    // Instant radial knockback & takedown against nearby rivals/police/traffic
    for (const r of this.racers) {
      if (r.isPlayer) continue;
      const d = Math.hypot(r.x - this.player.x, r.z - this.player.z);
      if (d < 9.5) {
        this.kills++;
        this.trafficScore += 500;
        this.spawnExplosionBurst(r.x, r.y, r.z, 20);
        this.audio.playExplosion(0.85);
        r.trackT = (r.trackT - 0.045 + 1) % 1;
        if (this.track) {
          const rs = this.track.sampleAtT(r.trackT);
          r.x = rs.pos.x + rs.right.x * r.lateral;
          r.y = rs.pos.y;
          r.z = rs.pos.z + rs.right.z * r.lateral;
        }
      }
    }
    for (const p of this.policeUnits) {
      if (!p.active) continue;
      const d = Math.hypot(p.mesh.position.x - this.player.x, p.mesh.position.z - this.player.z);
      if (d < 9.5) {
        this.kills++;
        this.trafficScore += 650;
        this.spawnExplosionBurst(p.mesh.position.x, p.mesh.position.y, p.mesh.position.z, 22);
        this.audio.playExplosion(0.95);
        p.trackT = (this.player.trackT - 0.09 + 1) % 1;
      }
    }
    for (const tc of this.trafficCars) {
      const d = Math.hypot(tc.mesh.position.x - this.player.x, tc.mesh.position.z - this.player.z);
      if (d < 8.5) {
        this.kills++;
        this.trafficScore += 400;
        this.spawnExplosionBurst(tc.mesh.position.x, tc.mesh.position.y, tc.mesh.position.z, 16);
        tc.trackT = (tc.trackT + 0.25) % 1;
      }
    }
    this.emitHud();
  }

  private createNameplateSprite(name: string, colorHex: string): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = 'rgba(16, 28, 68, 0.85)';
    ctx.strokeStyle = colorHex;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(12, 8, 232, 48, 20);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 14), 128, 33);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(3.4, 0.85, 1);
    sp.position.set(0, 2.35, 0);
    sp.renderOrder = 10;
    return sp;
  }

  private upsertRemotePeer(peer: RemotePlayerState) {
    const existing = this.mpPeers.get(peer.id);
    if (existing) {
      existing.state = peer;
      existing.targetX = peer.x;
      existing.targetY = peer.y;
      existing.targetZ = peer.z;
      existing.targetHeading = peer.heading;
      existing.car.group.visible = peer.trackId === this.currentTrackId;
      existing.car.setFlameIntensity(peer.nosActive ? 0.95 : 0, false);
      return;
    }
    const spec = CAR_SPECS.find((c) => c.id === peer.carId) ?? CAR_SPECS[0];
    const car = this.createCarModel(spec, peer.paintHex || '#00a8ff', '#ffe04d', false, this.track?.spec.isNight ?? false);
    const label = this.createNameplateSprite(peer.name, peer.paintHex || '#38bdf8');
    car.group.add(label);
    car.group.position.set(peer.x, peer.y, peer.z);
    car.group.rotation.order = 'YXZ';
    car.group.rotation.y = peer.heading;
    car.group.visible = peer.trackId === this.currentTrackId;
    this.scene.add(car.group);
    this.mpPeers.set(peer.id, {
      state: peer,
      car,
      label,
      targetX: peer.x,
      targetY: peer.y,
      targetZ: peer.z,
      targetHeading: peer.heading,
    });
  }

  private removeRemotePeer(id: string) {
    const entry = this.mpPeers.get(id);
    if (!entry) return;
    this.scene.remove(entry.car.group);
    entry.car.dispose();
    const sm = entry.label.material as THREE.SpriteMaterial;
    sm.map?.dispose();
    sm.dispose();
    this.mpPeers.delete(id);
  }

  private updateShockwaveAndMultiplayer(dt: number) {
    if (this.shockwaveCooldown > 0) this.shockwaveCooldown = Math.max(0, this.shockwaveCooldown - dt);
    if (this.shockwaveTimer > 0) {
      this.shockwaveTimer = Math.max(0, this.shockwaveTimer - dt);
      const t = 1 - this.shockwaveTimer / 1.6;
      this.shockwaveSpinAngle = t < 0.45 ? (t / 0.45) * Math.PI * 2 : 0;
      this.player?.car.setShockwaveActive(true, this.simTime);
      if (this.shockwaveTimer <= 0) {
        this.shockwaveSpinAngle = 0;
        this.player?.car.setShockwaveActive(false, this.simTime);
      }
    } else {
      this.shockwaveSpinAngle = 0;
    }

    if (this.trafficComboTimer > 0) {
      this.trafficComboTimer -= dt;
      if (this.trafficComboTimer <= 0) {
        this.trafficCombo = 1;
      }
    }

    // Keep pursuit mode constantly active with patrolling cops
    if (this.gameMode === 'pursuit' && this.phase === 'racing' && this.heatLevel < 2) {
      this.heatLevel = 2;
      this.heatPoints = Math.max(this.heatPoints, 2);
      this.policeUnits.forEach((p) => {
        p.active = true;
        p.mesh.visible = true;
      });
    }

    // Smooth remote peer interpolation + collision takedowns
    for (const [id, peer] of this.mpPeers) {
      if (peer.state.trackId !== this.currentTrackId) {
        peer.car.group.visible = false;
        continue;
      }
      peer.car.group.visible = true;
      peer.car.group.position.x = THREE.MathUtils.damp(peer.car.group.position.x, peer.targetX, 10, dt);
      peer.car.group.position.y = THREE.MathUtils.damp(peer.car.group.position.y, peer.targetY, 10, dt);
      peer.car.group.position.z = THREE.MathUtils.damp(peer.car.group.position.z, peer.targetZ, 10, dt);
      let dH = peer.targetHeading - peer.car.group.rotation.y;
      while (dH > Math.PI) dH -= Math.PI * 2;
      while (dH < -Math.PI) dH += Math.PI * 2;
      peer.car.group.rotation.y += dH * Math.min(1, dt * 10);

      if (this.player && this.phase === 'racing' && (this.shockwaveTimer > 0 || this.player.nosActive)) {
        const lastHit = this.mpTakedownCooldown.get(id) ?? -99;
        if (this.simTime - lastHit >= 2.5) {
          const d = Math.hypot(peer.car.group.position.x - this.player.x, peer.car.group.position.z - this.player.z);
          if (d < 3.2 && this.playerAirY < 1.2) {
            this.mpTakedownCooldown.set(id, this.simTime);
            this.mp?.sendTakedown(id);
          }
        }
      }
    }

    // Broadcast local player state at ~15Hz while active in multiplayer (prevents WebSocket flooding)
    if (this.mpConnected && this.player && (this.phase === 'racing' || this.phase === 'countdown')) {
      this.mpSyncTimer += dt;
      if (this.mpSyncTimer >= 0.066) {
        this.mpSyncTimer = 0;
        this.mp?.sendState({
          x: this.player.x,
          y: this.player.y,
          z: this.player.z,
          heading: this.player.heading,
          speed: this.player.speed,
          drifting: this.player.drifting,
          nosActive: this.player.nosActive,
          health: this.playerHealth,
          kills: this.kills,
          trackId: this.currentTrackId,
        });
      }
    }
  }

  public dispose() {
    this.disposed = true;
    this.stopLoop();
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('orientationchange', this.onResizeBound);
    window.visualViewport?.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('blur', this.onBlurBound);
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLostBound);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestoredBound);
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenuBound);

    this.clearCars();
    this.clearPowerVisuals();
    this.boltGeo?.dispose();
    this.boltMat?.dispose();
    this.starGeo?.dispose();
    this.starMat?.dispose();
    this.ringGeo?.dispose();
    this.ringEmpMat?.dispose();
    this.ringSlamMat?.dispose();
    if (this.lightningMesh) {
      this.scene.remove(this.lightningMesh);
      this.lightningMesh.geometry.dispose();
    }
    this.lightningMat?.dispose();
    this.exhaustWaveGeo?.dispose();
    this.exhaustWaveGeo = null;
    this.domeGeo?.dispose();
    this.domeGeo = null;
    this.enemyBoltMat?.dispose();
    this.enemyBoltMat = null;
    this.mp?.disconnect();
    for (const id of Array.from(this.mpPeers.keys())) this.removeRemotePeer(id);
    this.clearTrackExtras();
    for (const p of this.policeUnits) this.scene.remove(p.mesh);
    this.policeUnits = [];
    this.clearSkidMarks();
    this.skidGeo?.dispose();
    this.skidMatBase?.dispose();
    this.skidTex?.dispose();
    this.skidTex = null;
    this.sparkTex?.dispose();
    this.sparkTex = null;
    for (const rb of this.lightRibbons) {
      this.scene.remove(rb.mesh);
      rb.mesh.geometry.dispose();
      rb.mesh.material.dispose();
    }
    this.lightRibbons = [];
    if (this.rainLines) {
      this.rainLines.geometry.dispose();
      (this.rainLines.material as THREE.Material).dispose();
    }
    if (this.ghostMesh) {
      this.scene.remove(this.ghostMesh);
    }
    if (this.track) {
      this.track.dispose();
      this.track = null;
    }
    this.smokePool.forEach((p) => p.mesh.material.dispose());
    this.sparkPool.forEach((p) => p.mesh.material.dispose());
    this.trafficDisposables.forEach((d) => d.dispose());
    this.trafficDisposables = [];
    this.policeDisposables.forEach((d) => d.dispose());
    this.policeDisposables = [];
    for (const f of this.flareSprites) {
      this.scene.remove(f.sprite);
      (f.sprite.material as THREE.SpriteMaterial).dispose();
    }
    this.flareSprites = [];
    this.flareTextures.forEach((t) => t.dispose());
    this.flareTextures = [];
    if (this.motePoints) {
      this.scene.remove(this.motePoints);
      this.motePoints.geometry.dispose();
      (this.motePoints.material as THREE.Material).dispose();
      this.motePoints = null;
    }
    if (this.nitroLight) this.scene.remove(this.nitroLight);
    if (this.policeStrobeLight) this.scene.remove(this.policeStrobeLight);
    if (this.playerHeadlightSpot) {
      this.scene.remove(this.playerHeadlightSpot, this.playerHeadlightSpot.target);
      this.playerHeadlightSpot = null;
    }
    this.projectileLights.forEach((l) => this.scene.remove(l));
    this.boostPadLights.forEach((l) => this.scene.remove(l));
    this.smokeTex.dispose();
    this.trafficShadowTex.dispose();
    this.sunDisc.material.dispose();
    this.sunDiscTex.dispose();
    this.audio.dispose();
    this.ssaoPass?.dispose();
    this.volumetricFogPass?.dispose();
    this.motionBlurPass?.dispose();
    this.bloomPass?.dispose();
    this.agxOutputPass?.dispose();
    this.planarReflection?.dispose();
    this.envRtCache.forEach((rt) => rt.dispose());
    this.envRtCache.clear();
    this.trackEnvRT = null;
    this.pmremGenerator?.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds % 1) * 100);
  return `${mins}:${secs.toString().padStart(2, '0')}.${hundredths.toString().padStart(2, '0')}`;
}
