import { Component, ErrorInfo, ReactNode, useEffect, useRef, useState } from 'react';
import {
  BestRecords,
  CAR_SPECS,
  CarId,
  CarTuning,
  DEFAULT_TUNING,
  DifficultyId,
  GameMode,
  HudSnapshot,
  PhotoFilter,
  PowerId,
  TRACK_SPECS,
  TrackId,
} from './game/types';
import { RacingEngine, TouchInputState } from './game/engine';
import { TitleGarageOverlay } from './components/TitleGarageOverlay';
import { RacingHUD } from './components/RacingHUD';
import { FinishOverlay } from './components/FinishOverlay';
import { MissionsModal } from './components/MissionsModal';
import { poki } from './game/pokiSdk';
import { preloadAllGameAssets } from './game/assetPreloader';
import { LoadingScreen, LoadingVariant } from './components/LoadingScreen';
import raceLoadingHero from './assets/images/race_loading_hero.jpg';
import modeSwitchShowcase from './assets/images/mode_switch_showcase.jpg';
import {
  claimMissionReward,
  getMissionValue,
  loadProgression,
  MISSIONS,
  PlayerProgression,
  recordRaceResult,
  saveProgression,
} from './game/progression';

const RECORDS_STORAGE_KEY = 'apex_overdrive_best_laps_v1';
const TUNING_STORAGE_KEY = 'apex_overdrive_tuning_v1';

function loadTuning(): CarTuning {
  try {
    const raw = window.localStorage.getItem(TUNING_STORAGE_KEY);
    return raw ? { ...DEFAULT_TUNING, ...(JSON.parse(raw) as Partial<CarTuning>) } : { ...DEFAULT_TUNING };
  } catch {
    return { ...DEFAULT_TUNING };
  }
}

function loadBestRecords(): BestRecords {
  try {
    const raw = window.localStorage.getItem(RECORDS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as BestRecords) : {};
  } catch {
    return {};
  }
}

function saveBestRecords(records: BestRecords) {
  try {
    window.localStorage.setItem(RECORDS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // ignore storage errors
  }
}

const INITIAL_HUD: HudSnapshot = {
  phase: 'menu',
  countdownValue: 3,
  speedKmh: 0,
  rpm: 0.14,
  gear: '1',
  turboPsi: 0,
  turboNorm: 0,
  nos: 100,
  nosActive: false,
  boostPadActive: false,
  drifting: false,
  driftScore: 0,
  slipstream: false,
  wrongWay: false,
  lap: 1,
  totalLaps: 3,
  position: 4,
  totalRacers: 4,
  raceTime: 0,
  currentLapTime: 0,
  bestLapTime: null,
  topSpeedReached: 0,
  totalDriftPoints: 0,
  cameraMode: 'chase',
  muted: false,
  underglow: false,
  toast: null,
  minimapRacers: [],
  finishResults: [],
  isNewBestLap: false,
};

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; message: string }> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected rendering error.' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Apex Speedstorm runtime error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 flex items-center justify-center bg-[#080b10] p-6 text-center text-slate-100">
          <div className="max-w-sm rounded-xl border border-cyan-300/30 bg-[#101c44] p-6">
            <h2 className="font-display text-2xl font-bold text-white">تعذر تحميل العرض</h2>
            <p className="mt-2 text-xs text-slate-300">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-cyan-400 px-5 py-2 text-sm font-bold text-[#071533] cursor-pointer"
            >
              إعادة التحميل
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <ApexSpeedstormApp />
    </AppErrorBoundary>
  );
}

function ApexSpeedstormApp() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<RacingEngine | null>(null);

  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [selectedTrack, setSelectedTrack] = useState<TrackId>('alpine');
  const [selectedCar, setSelectedCar] = useState<CarId>('valkyrie');
  const [selectedPaint, setSelectedPaint] = useState<string>('crimson');
  const [selectedLaps, setSelectedLaps] = useState<number>(3);
  const [selectedDifficulty, setSelectedDifficulty] = useState<DifficultyId>('pro');
  const [selectedMode, setSelectedMode] = useState<GameMode>('race');
  const [roomCode, setRoomCode] = useState<string>('APEX1');
  const [playerName, setPlayerName] = useState<string>('Racer');
  const [progression, setProgression] = useState<PlayerProgression>(() => loadProgression());
  const [missionsOpen, setMissionsOpen] = useState<boolean>(false);
  const [lastReward, setLastReward] = useState<{ coins: number; xp: number; bonusClaimed: boolean }>({ coins: 0, xp: 0, bonusClaimed: false });
  const prevPhaseRef = useRef<HudSnapshot['phase']>('menu');
  const [underglow, setUnderglow] = useState<boolean>(false);
  const [tuning, setTuning] = useState<CarTuning>(() => loadTuning());
  const [bestRecords, setBestRecords] = useState<BestRecords>(() => loadBestRecords());
  const [minimapData, setMinimapData] = useState<{
    points: Array<{ x: number; z: number }>;
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  }>({ points: [], bounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 } });
  const [webglError, setWebglError] = useState<string | null>(null);
  const [engineReady, setEngineReady] = useState<boolean>(false);
  const [loadPercent, setLoadPercent] = useState<number>(6);
  const [loadLabel, setLoadLabel] = useState<string>('جاري تشغيل المحرك...');
  const [transition, setTransition] = useState<{
    active: boolean;
    variant: LoadingVariant;
    title: string;
    label: string;
    percent: number;
  } | null>(null);
  const transitionSeqRef = useRef<number>(0);

  // Warm-cache both full-bleed loading artworks immediately so switching modes never flashes blank
  useEffect(() => {
    const a = new Image();
    a.src = raceLoadingHero;
    const b = new Image();
    b.src = modeSwitchShowcase;
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    let cancelled = false;

    const boot = async () => {
      try {
        // Preload HTTPS high-detail car models + all local track textures (<7.5s hard deadline)
        await preloadAllGameAssets((info) => {
          if (cancelled) return;
          setLoadPercent(info.percent);
          setLoadLabel(info.label);
        }, 7500);

        if (cancelled) return;
        setLoadPercent(80);
        setLoadLabel('جاري بناء الحلبة والإضاءة...');
        // Yield a frame so the progress bar paints smoothly before WebGL init
        await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
        if (cancelled) return;

        const engine = new RacingEngine(
          container,
          {
            onHudUpdate: (snapshot) => setHud(snapshot),
            onBestLapUpdate: (trackId, time) => {
              setBestRecords((prev) => {
                const next = { ...prev, [trackId]: time };
                saveBestRecords(next);
                return next;
              });
            },
          },
          loadBestRecords()
        );
        engineRef.current = engine;
        engine.setTuning(loadTuning());
        setMinimapData(engine.getTrackMinimapData());

        setLoadPercent(92);
        setLoadLabel('جاري تجهيز الظلال والانعكاسات...');
        await engine.warmupShaders();
        if (cancelled) return;

        setLoadPercent(100);
        setLoadLabel('جاهز للانطلاق!');
        void poki.init();
        // Brief smooth finish beat so player sees 100% before garage opens
        await new Promise<void>((resolve) => window.setTimeout(resolve, 220));
        if (!cancelled) setEngineReady(true);
      } catch (err) {
        if (!cancelled) {
          setWebglError(err instanceof Error ? err.message : 'Unable to initialize 3D graphics.');
        }
      }
    };

    void boot();

    return () => {
      cancelled = true;
      poki.gameplayStop();
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // Track Poki gameplay lifecycle + record XP/Coins/Missions on race finish
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = hud.phase;
    if (hud.phase === 'racing' && prev !== 'racing') {
      poki.gameplayStart();
    } else if (hud.phase !== 'racing' && prev === 'racing') {
      poki.gameplayStop();
    }
    if (hud.phase === 'finished' && prev !== 'finished') {
      const won = hud.gameMode !== 'traffic' && hud.position === 1;
      if (won || (hud.kills ?? 0) >= 3) poki.happyTime(0.9);
      setProgression((cur) => {
        const res = recordRaceResult(cur, {
          won,
          takedowns: hud.kills ?? 0,
          nearMisses: hud.nearMissCount ?? 0,
          coinsCollected: hud.coins ?? 0,
          driftPoints: hud.totalDriftPoints ?? 0,
          trafficScore: hud.trafficScore ?? 0,
        });
        setLastReward({ coins: res.rewardCoins, xp: res.rewardXp, bonusClaimed: false });
        return res.next;
      });
    }
  }, [hud.phase, hud.position, hud.gameMode, hud.kills, hud.nearMissCount, hud.coins, hud.totalDriftPoints, hud.trafficScore]);

  const MODE_TITLES: Record<GameMode, string> = {
    race: 'طور السباق السريع',
    pursuit: 'طور المطاردة',
    traffic: 'طور الزحام الحر',
    multiplayer: 'اللعب الجماعي أونلاين',
  };

  const runTransition = async (
    variant: LoadingVariant,
    title: string,
    startLabel: string,
    work: () => void | Promise<void>,
    minDurationMs = 950,
    onBeforeClose?: () => void,
  ) => {
    const seq = ++transitionSeqRef.current;
    const t0 = performance.now();
    setTransition({ active: true, variant, title, label: startLabel, percent: 18 });

    // Force browser to paint the luxury loading artwork BEFORE running heavy WebGL rebuilds
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => window.setTimeout(resolve, 55)),
    );
    if (transitionSeqRef.current !== seq) return;

    setTransition({ active: true, variant, title, label: 'جاري تحديث الحلبة والسيارات...', percent: 48 });
    try {
      await work();
      if (transitionSeqRef.current !== seq) return;
      setTransition({ active: true, variant, title, label: 'جاري تجهيز الإضاءة والظلال...', percent: 78 });
      if (engineRef.current) {
        await Promise.race([
          engineRef.current.warmupShaders(),
          new Promise<void>((res) => window.setTimeout(res, 2200)),
        ]);
      }
    } catch {
      // Keep UI responsive even if a transition step throws
    }
    if (transitionSeqRef.current !== seq) return;

    // Wait remaining smooth beat (capped strictly under 8s total) so transition never flickers abruptly
    const elapsed = performance.now() - t0;
    const waitMs = Math.min(Math.max(0, minDurationMs - elapsed), 6500);
    if (waitMs > 0) {
      setTransition({ active: true, variant, title, label: 'جاري التحقق النهائي...', percent: 92 });
      await new Promise<void>((resolve) => window.setTimeout(resolve, waitMs));
      if (transitionSeqRef.current !== seq) return;
    }

    setTransition({ active: true, variant, title, label: 'جاهز!', percent: 100 });
    await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
    if (transitionSeqRef.current === seq) {
      onBeforeClose?.();
      setTransition(null);
    }
  };

  const handleSelectTrack = (id: TrackId) => {
    if (id === selectedTrack && engineRef.current) return;
    setSelectedTrack(id);
    const trackName = TRACK_SPECS.find((t) => t.id === id)?.name ?? 'الحلبة';
    void runTransition(
      'mode',
      `حلبة ${trackName}`,
      'جاري تجهيز المسار والخامات...',
      () => {
        engineRef.current?.loadTrack(id);
        if (engineRef.current) {
          setMinimapData(engineRef.current.getTrackMinimapData());
        }
      },
      1200,
    );
  };

  const handleSelectCar = (id: CarId) => {
    if (id === selectedCar && engineRef.current) return;
    setSelectedCar(id);
    const carName = CAR_SPECS.find((c) => c.id === id)?.name ?? 'السيارة';
    void runTransition(
      'mode',
      `سيارة ${carName}`,
      'جاري تجهيز السيارة الجديدة والطلاء...',
      () => {
        engineRef.current?.setCar(id);
      },
      850,
    );
  };

  const handleSelectPaint = (id: string) => {
    setSelectedPaint(id);
    engineRef.current?.setPaint(id);
  };

  const handleSelectLaps = (laps: number) => {
    setSelectedLaps(laps);
    engineRef.current?.setTotalLaps(laps);
  };

  const handleSelectDifficulty = (diff: DifficultyId) => {
    setSelectedDifficulty(diff);
    engineRef.current?.setDifficulty(diff);
  };

  const handleToggleUnderglow = (enabled: boolean) => {
    setUnderglow(enabled);
    engineRef.current?.setUnderglow(enabled);
  };

  const handleTuningChange = (next: CarTuning) => {
    setTuning(next);
    engineRef.current?.setTuning(next);
    try {
      window.localStorage.setItem(TUNING_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleSelectMode = (mode: GameMode) => {
    if (mode === selectedMode && engineRef.current) return;
    setSelectedMode(mode);
    void runTransition(
      'mode',
      MODE_TITLES[mode],
      'جاري تحميل الطور وتجهيز السيارات...',
      () => {
        engineRef.current?.setGameMode(mode);
        if (mode === 'multiplayer') {
          engineRef.current?.connectMultiplayerRoom(roomCode, playerName);
        }
        if (engineRef.current) {
          setMinimapData(engineRef.current.getTrackMinimapData());
        }
      },
      1400,
    );
  };

  const handleStartRace = () => {
    void runTransition(
      'race',
      'انطلاق السباق',
      'جاري تجهيز خط البداية والمتسابقين...',
      () => {
        engineRef.current?.setGameMode(selectedMode);
        if (selectedMode === 'multiplayer') {
          engineRef.current?.connectMultiplayerRoom(roomCode, playerName);
        }
        engineRef.current?.setTotalLaps(selectedLaps);
        engineRef.current?.setDifficulty(selectedDifficulty);
      },
      1100,
      () => {
        engineRef.current?.startRace();
      },
    );
  };

  const handleToggleMute = () => {
    engineRef.current?.toggleMute();
  };

  const handleCycleCamera = () => {
    engineRef.current?.cycleCamera();
  };

  const handleTogglePause = () => {
    engineRef.current?.setPaused(hud.phase !== 'paused');
  };

  const handleExitToMenu = () => {
    void runTransition(
      'mode',
      'العودة للمرآب',
      'جاري تجهيز المرآب والعرض ثلاثي الأبعاد...',
      () => {
        engineRef.current?.returnToMenu();
      },
      800,
    );
  };

  const handleTouchChange = (partial: Partial<TouchInputState>) => {
    engineRef.current?.setTouchInput(partial);
  };

  const handleResetToTrack = () => {
    engineRef.current?.resetPlayerToTrack();
  };

  const activeTrackName = TRACK_SPECS.find((t) => t.id === selectedTrack)?.name ?? 'Alpine Pass';

  return (
    <div className={`relative h-[100dvh] w-[100dvw] overflow-hidden bg-[#080b10] touch-none ${hud.phase === 'racing' && !hud.photoMode ? 'cursor-none' : ''}`}>
      {/* Dedicated isolated WebGL canvas mount */}
      <div ref={mountRef} className="fixed inset-0 z-0 h-full w-full touch-none" />

      {!engineReady && !webglError && (
        <LoadingScreen
          variant="race"
          title="سباق السرعة القصوى"
          percent={loadPercent}
          label={loadLabel}
        />
      )}

      {engineReady && transition?.active && !webglError && (
        <LoadingScreen
          variant={transition.variant}
          title={transition.title}
          percent={transition.percent}
          label={transition.label}
        />
      )}

      {webglError && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#080b10] p-6 text-center">
          <div className="max-w-sm rounded-xl border border-white/15 bg-[#10151f] p-6">
            <h2 className="font-display text-2xl font-bold text-white">3D View Unavailable</h2>
            <p className="mt-2 text-sm text-slate-300">{webglError}</p>
          </div>
        </div>
      )}

      {/* Menu / Maps / Garage Overlay over live orbiting 3D car */}
      {engineReady && !webglError && hud.phase === 'menu' && (
        <TitleGarageOverlay
          selectedTrack={selectedTrack}
          selectedCar={selectedCar}
          selectedPaint={selectedPaint}
          selectedLaps={selectedLaps}
          selectedDifficulty={selectedDifficulty}
          selectedMode={selectedMode}
          roomCode={roomCode}
          playerName={playerName}
          onlineCount={hud.onlineCount ?? 1}
          mpConnected={hud.mpConnected ?? false}
          playerLevel={progression.level}
          walletCoins={progression.coins}
          readyMissionsCount={MISSIONS.filter((m) => !progression.claimedMissions.includes(m.id) && getMissionValue(progression, m.metric) >= m.target).length}
          underglow={underglow}
          tuning={tuning}
          muted={hud.muted}
          bestRecords={bestRecords}
          onSelectTrack={handleSelectTrack}
          onSelectCar={handleSelectCar}
          onSelectPaint={handleSelectPaint}
          onSelectLaps={handleSelectLaps}
          onSelectDifficulty={handleSelectDifficulty}
          onSelectMode={handleSelectMode}
          onRoomCodeChange={(code) => setRoomCode(code.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12))}
          onPlayerNameChange={(name) => setPlayerName(name.slice(0, 16))}
          onJoinMultiplayer={() => engineRef.current?.connectMultiplayerRoom(roomCode, playerName)}
          onOpenMissions={() => setMissionsOpen(true)}
          onToggleUnderglow={handleToggleUnderglow}
          onTuningChange={handleTuningChange}
          onToggleMute={handleToggleMute}
          onStartRace={handleStartRace}
        />
      )}

      {!webglError && missionsOpen && (
        <MissionsModal
          progression={progression}
          onClaimMission={(id) => setProgression((p) => claimMissionReward(p, id))}
          onClose={() => setMissionsOpen(false)}
        />
      )}

      {/* Active Racing / Countdown / Paused HUD */}
      {!webglError && (hud.phase === 'countdown' || hud.phase === 'racing' || hud.phase === 'paused') && (
        <RacingHUD
          hud={hud}
          minimapData={minimapData}
          onCycleCamera={handleCycleCamera}
          onToggleWeather={() => engineRef.current?.toggleWeather()}
          onToggleDayCycle={() => engineRef.current?.toggleDayCycle()}
          onCycleRadio={() => engineRef.current?.cycleRadio()}
          onRewindChange={(active) => engineRef.current?.triggerRewind(active)}
          onTogglePhotoMode={(active, filter?: PhotoFilter) => engineRef.current?.setPhotoMode(active, filter)}
          onSunElevationChange={(deg) => engineRef.current?.setSunElevation(deg)}
          onToggleMute={handleToggleMute}
          onTogglePause={handleTogglePause}
          onRestartRace={handleStartRace}
          onResetToTrack={handleResetToTrack}
          onExitToMenu={handleExitToMenu}
          onTouchChange={handleTouchChange}
          onActivatePower={(id: PowerId) => engineRef.current?.activatePower(id)}
          onUseHeldPower={() => engineRef.current?.useHeldPower()}
          onTriggerShockwave={() => engineRef.current?.triggerShockwave()}
        />
      )}

      {/* Post-Race Finish Leaderboard */}
      {!webglError && hud.phase === 'finished' && (
        <FinishOverlay
          hud={hud}
          trackName={activeTrackName}
          rewardCoins={lastReward.coins}
          rewardXp={lastReward.xp}
          pokiAvailable={poki.isAvailable()}
          bonusClaimed={lastReward.bonusClaimed}
          onClaimDoubleBonus={async () => {
            if (lastReward.bonusClaimed) return;
            if (poki.isAvailable()) {
              const ok = await poki.rewardedBreak((m) => engineRef.current?.setTempMuted(m));
              if (!ok) return;
            }
            setLastReward((r) => ({ ...r, bonusClaimed: true }));
            setProgression((prev) => {
              const next = {
                ...prev,
                coins: prev.coins + lastReward.coins,
                totalCoinsEarned: prev.totalCoinsEarned + lastReward.coins,
              };
              saveProgression(next);
              return next;
            });
          }}
          onRaceAgain={async () => {
            await poki.commercialBreak((m) => engineRef.current?.setTempMuted(m));
            handleStartRace();
          }}
          onBackToMenu={handleExitToMenu}
        />
      )}
    </div>
  );
}
