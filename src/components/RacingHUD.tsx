import React, { useEffect, useRef, useState } from 'react';
import { HudSnapshot, PhotoFilter, PowerId } from '../game/types';
import { formatTime, TouchInputState } from '../game/engine';
import {
  ArrowUpFromLine,
  Camera,
  CloudLightning,
  CloudRain,
  Crosshair,
  Flame,
  Ghost,
  HeartPulse,
  History,
  Magnet,
  Music,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Shield,
  ShieldAlert,
  Snowflake,
  Sparkles,
  Sun,
  Sunrise,
  Undo2,
  Volume2,
  VolumeX,
  Waves,
  Zap,
} from 'lucide-react';

const POWER_LIST: Array<{
  id: PowerId;
  keyLabel: string;
  title: string;
  tone: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'shield', keyLabel: '1', title: 'Aegis Shield', tone: 'text-sky-300 border-sky-400/55', Icon: Shield },
  { id: 'cannon', keyLabel: '2', title: 'Plasma Cannon', tone: 'text-cyan-300 border-cyan-400/55', Icon: Crosshair },
  { id: 'emp', keyLabel: '3', title: 'EMP Dome', tone: 'text-cyan-200 border-cyan-300/55', Icon: Radio },
  { id: 'megajump', keyLabel: '4', title: 'Mega Jump', tone: 'text-emerald-300 border-emerald-400/55', Icon: ArrowUpFromLine },
  { id: 'hyper', keyLabel: '5', title: 'Hyper Drive', tone: 'text-amber-300 border-amber-400/55', Icon: Flame },
  { id: 'freeze', keyLabel: '6', title: 'Time Freeze', tone: 'text-blue-200 border-blue-300/50', Icon: Snowflake },
  { id: 'magnet', keyLabel: '7', title: 'Energy Magnet', tone: 'text-teal-300 border-teal-400/50', Icon: Magnet },
  { id: 'lightning', keyLabel: '8', title: 'Sky Lightning', tone: 'text-indigo-200 border-indigo-300/50', Icon: CloudLightning },
  { id: 'phase', keyLabel: '9', title: 'Phase Ghost', tone: 'text-purple-300 border-purple-400/50', Icon: Ghost },
  { id: 'repair', keyLabel: '0', title: 'Nano Repair', tone: 'text-emerald-300 border-emerald-400/50', Icon: HeartPulse },
  { id: 'slam', keyLabel: '-', title: 'Gravity Slam', tone: 'text-orange-300 border-orange-400/50', Icon: Waves },
  { id: 'starstorm', keyLabel: '=', title: 'Star Storm', tone: 'text-yellow-300 border-yellow-400/50', Icon: Sparkles },
];

const ACTIVE_POWER_SLOTS = POWER_LIST.slice(0, 4);

interface RacingHUDProps {
  hud: HudSnapshot;
  minimapData: {
    points: Array<{ x: number; z: number }>;
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  };
  onCycleCamera: () => void;
  onToggleWeather: () => void;
  onToggleDayCycle: () => void;
  onCycleRadio: () => void;
  onRewindChange: (active: boolean) => void;
  onTogglePhotoMode: (active: boolean, filter?: PhotoFilter) => void;
  onSunElevationChange: (deg: number) => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onRestartRace: () => void;
  onResetToTrack: () => void;
  onExitToMenu: () => void;
  onTouchChange: (partial: Partial<TouchInputState>) => void;
  onActivatePower: (id: PowerId) => void;
  onUseHeldPower: () => void;
  onTriggerShockwave: () => void;
}

function detectTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const touchPoints = navigator.maxTouchPoints > 0;
  return coarse || touchPoints || window.innerWidth < 768;
}

export const RacingHUD: React.FC<RacingHUDProps> = ({
  hud,
  minimapData,
  onCycleCamera,
  onToggleWeather,
  onToggleDayCycle,
  onCycleRadio,
  onRewindChange,
  onTogglePhotoMode,
  onSunElevationChange,
  onToggleMute,
  onTogglePause,
  onRestartRace,
  onResetToTrack,
  onExitToMenu,
  onTouchChange,
  onActivatePower,
  onUseHeldPower,
  onTriggerShockwave,
}) => {
  const mapRef = useRef<HTMLCanvasElement | null>(null);
  const [showTouchControls, setShowTouchControls] = useState<boolean>(() => detectTouchViewport());
  const prevPosRef = useRef<number>(hud.position);
  const [overtakeBanner, setOvertakeBanner] = useState<string | null>(null);
  const gasHeldRef = useRef(false);
  const nosHeldRef = useRef(false);
  const steerPointerIdRef = useRef<number | null>(null);
  const [steerActive, setSteerActive] = useState<'left' | 'right' | null>(null);
  const activePointersRef = useRef<Record<string, number | null>>({});

  useEffect(() => {
    if (hud.phase !== 'racing' && hud.phase !== 'countdown') {
      gasHeldRef.current = false;
      nosHeldRef.current = false;
      steerPointerIdRef.current = null;
      activePointersRef.current = {};
      setSteerActive(null);
      onTouchChange({ left: false, right: false, throttle: false, brake: false, drift: false, nos: false });
    }
  }, [hud.phase]);

  useEffect(() => {
    if (hud.phase !== 'racing' || hud.gameMode === 'traffic') {
      prevPosRef.current = hud.position;
      return;
    }
    if (hud.position < prevPosRef.current && hud.raceTime > 2.5) {
      setOvertakeBanner(`P${prevPosRef.current} → P${hud.position}`);
      const timer = window.setTimeout(() => setOvertakeBanner(null), 1500);
      prevPosRef.current = hud.position;
      return () => window.clearTimeout(timer);
    }
    prevPosRef.current = hud.position;
  }, [hud.position, hud.phase, hud.gameMode, hud.raceTime]);

  useEffect(() => {
    const update = () => setShowTouchControls(detectTouchViewport());
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    const mq = window.matchMedia?.('(pointer: coarse)');
    mq?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      mq?.removeEventListener?.('change', update);
    };
  }, []);

  // Draw crisp live track minimap
  useEffect(() => {
    const canvas = mapRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const { points, bounds } = minimapData;
    if (points.length < 2) return;

    const pad = 14;
    const rangeX = Math.max(1, bounds.maxX - bounds.minX);
    const rangeZ = Math.max(1, bounds.maxZ - bounds.minZ);
    const scale = Math.min((W - pad * 2) / rangeX, (H - pad * 2) / rangeZ);
    const offX = (W - rangeX * scale) * 0.5;
    const offZ = (H - rangeZ * scale) * 0.5;

    const tx = (x: number) => offX + (x - bounds.minX) * scale;
    const ty = (z: number) => offZ + (z - bounds.minZ) * scale;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    points.forEach((p, i) => {
      if (i === 0) ctx.moveTo(tx(p.x), ty(p.z));
      else ctx.lineTo(tx(p.x), ty(p.z));
    });
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 6.5;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(15,23,42,0.85)';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(tx(points[0].x), ty(points[0].z), 3.5, 0, Math.PI * 2);
    ctx.fill();

    const rivals = hud.minimapRacers.filter((r) => !r.isPlayer);
    for (const r of rivals) {
      ctx.save();
      ctx.translate(tx(r.x), ty(r.z));
      ctx.rotate(-r.heading + Math.PI);
      ctx.fillStyle = r.color;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -5.8);
      ctx.lineTo(4.0, 4.2);
      ctx.lineTo(0, 1.8);
      ctx.lineTo(-4.0, 4.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (hud.minimapPolice && hud.minimapPolice.length > 0) {
      for (const p of hud.minimapPolice) {
        ctx.fillStyle = p.flashing ? '#ff2a3c' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(tx(p.x), ty(p.z), 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    const player = hud.minimapRacers.find((r) => r.isPlayer);
    if (player) {
      const px = tx(player.x);
      const py = ty(player.z);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-player.heading + Math.PI);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -6.5);
      ctx.lineTo(4.5, 4.5);
      ctx.lineTo(0, 2);
      ctx.lineTo(-4.5, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }, [hud.minimapRacers, minimapData]);

  // Multi-touch safe pointer helpers (tracks pointerId per button so stray touches never cancel held pedals)
  const makeHoldHandlers = (
    key: string,
    onDown: () => void,
    onUp: () => void,
  ) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      activePointersRef.current[key] = e.pointerId;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture errors on unsupported browsers
      }
      onDown();
    },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (activePointersRef.current[key] === e.pointerId || activePointersRef.current[key] == null) {
        activePointersRef.current[key] = null;
        onUp();
      }
    },
    onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (activePointersRef.current[key] === e.pointerId) {
        activePointersRef.current[key] = null;
        onUp();
      }
    },
    onLostPointerCapture: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (activePointersRef.current[key] === e.pointerId) {
        activePointersRef.current[key] = null;
        onUp();
      }
    },
    onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => e.preventDefault(),
  });

  const syncThrottleAndNos = () => {
    onTouchChange({
      throttle: gasHeldRef.current || nosHeldRef.current,
      nos: nosHeldRef.current,
    });
  };

  const applySteerFromClientX = (el: HTMLDivElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const isLeft = clientX < rect.left + rect.width * 0.5;
    setSteerActive(isLeft ? 'left' : 'right');
    onTouchChange({ left: isLeft, right: !isLeft });
  };

  const handleSteerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    steerPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore capture errors
    }
    applySteerFromClientX(e.currentTarget, e.clientX);
  };

  const handleSteerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (steerPointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    applySteerFromClientX(e.currentTarget, e.clientX);
  };

  const handleSteerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (steerPointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    steerPointerIdRef.current = null;
    setSteerActive(null);
    onTouchChange({ left: false, right: false });
  };

  // SVG tachometer arc math (220 degree sweep)
  const rpmClamped = Math.max(0, Math.min(1, hud.rpm));
  const arcRadius = 62;
  const arcCirc = 2 * Math.PI * arcRadius;
  const arcLen = arcCirc * (220 / 360);
  const arcOffset = arcLen * (1 - rpmClamped);
  const boosting = hud.nosActive || hud.boostPadActive || (hud.driftBoostStage ?? 0) > 0;

  const toastColor =
    hud.toast?.tone === 'cyan'
      ? 'text-cyan-300'
      : hud.toast?.tone === 'emerald'
        ? 'text-emerald-300'
        : hud.toast?.tone === 'rose'
          ? 'text-rose-400'
          : 'text-amber-300';

  return (
    <div className="pointer-events-none fixed inset-0 z-20 overflow-hidden touch-none">
      {/* Live Plasma Cannon Homing Target Lock Reticle */}
      {hud.phase === 'racing' && hud.targetLock && (
        <div
          className="pointer-events-none fixed -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-0.5"
          style={{
            left: `${Math.round(hud.targetLock.x * 1000) / 10}%`,
            top: `${Math.round(hud.targetLock.y * 1000) / 10}%`,
          }}
        >
          <div className="relative h-12 w-12 sm:h-14 sm:w-14 flex items-center justify-center">
            <div className="absolute inset-0 rounded-full border border-cyan-300/85 shadow-[0_0_16px_rgba(0,240,255,0.65)] animate-pulse" />
            <div className="absolute -top-0.5 -left-0.5 h-3 w-3 border-t-2 border-l-2 border-cyan-200" />
            <div className="absolute -top-0.5 -right-0.5 h-3 w-3 border-t-2 border-r-2 border-cyan-200" />
            <div className="absolute -bottom-0.5 -left-0.5 h-3 w-3 border-b-2 border-l-2 border-cyan-200" />
            <div className="absolute -bottom-0.5 -right-0.5 h-3 w-3 border-b-2 border-r-2 border-cyan-200" />
            <Crosshair className="h-4 w-4 text-cyan-200/90" />
          </div>
          <div className="rounded bg-slate-950/78 px-1.5 py-0.5 text-[9px] font-display font-bold uppercase tracking-wider text-cyan-200 border border-cyan-300/40 shadow">
            LOCK · {hud.targetLock.dist}m
          </div>
        </div>
      )}
      {/* Incoming Rival Attack Warning Indicator */}
      {hud.phase === 'racing' && hud.incomingAttack && (
        <div
          className="pointer-events-none fixed left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border-2 border-rose-400/90 bg-rose-950/88 px-4 py-1 text-rose-100 shadow-[0_0_24px_rgba(244,63,94,0.75)] animate-pulse"
          style={{ top: 'calc(4.6rem + env(safe-area-inset-top, 0px))' }}
        >
          <ShieldAlert className="h-4 w-4 text-rose-300 shrink-0" />
          <span className="font-display text-xs sm:text-sm font-black italic uppercase tracking-wider">
            INCOMING · {hud.incomingAttack.from} ({hud.incomingAttack.dist}m)
          </span>
          <span className="hidden sm:inline rounded bg-white/15 px-1.5 py-0.5 text-[9px] font-bold text-cyan-200">
            SHIELD [1]
          </span>
        </div>
      )}
      {/* Radial speed lines during Turbo/NOS boost */}
      {boosting && hud.phase === 'racing' && (
        <div
          className="speed-lines-active pointer-events-none fixed inset-0"
          style={{
            background:
              hud.boostPadActive && !hud.nosActive
                ? 'radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 48%, rgba(245,158,11,0.22) 100%)'
                : 'radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 46%, rgba(56,189,248,0.26) 100%)',
          }}
        />
      )}

      {/* TOP-LEFT: Open World Traffic Score OR Race Position/Lap/Timer */}
      {hud.gameMode === 'traffic' ? (
        <div
          className="fixed flex items-stretch gap-2.5 sm:gap-3.5 rounded-xl border border-cyan-300/40 bg-[#0d193d]/88 px-3 py-1.5 sm:px-4 sm:py-2.5 shadow-lg"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: 'calc(0.75rem + env(safe-area-inset-top, 0px))',
          }}
        >
          <div className="flex flex-col justify-center pr-2.5 sm:pr-3.5 border-r border-white/12">
            <span className="text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-cyan-300">Open World</span>
            <div className="flex items-baseline gap-1 font-display leading-none">
              <span className="text-2xl sm:text-3xl font-black italic text-amber-300">
                {(hud.trafficScore ?? 0).toLocaleString()}
              </span>
              <span className="text-[10px] sm:text-xs font-bold text-slate-300">PTS</span>
            </div>
          </div>

          <div className="flex flex-col justify-center pr-2.5 sm:pr-3.5 border-r border-white/12">
            <span className="text-[9px] sm:text-[10px] font-medium text-slate-400">Passes</span>
            <div className="flex items-baseline gap-1.5 font-display leading-none">
              <span className="text-xl sm:text-2xl font-bold text-emerald-300">{hud.nearMissCount ?? 0}</span>
              {(hud.trafficCombo ?? 1) > 1 && (
                <span className="rounded bg-cyan-400/25 px-1 py-0.5 text-[10px] font-black text-cyan-200">
                  ×{hud.trafficCombo}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col justify-center">
            <span className="text-[9px] sm:text-[10px] font-medium text-slate-400">Time</span>
            <span className="font-mono-tabular text-sm sm:text-lg font-bold text-white leading-tight">
              {formatTime(hud.raceTime)}
            </span>
          </div>
        </div>
      ) : (
        <div
          className="fixed flex items-stretch gap-2 sm:gap-3 rounded-xl border border-cyan-300/30 bg-[#101c44]/82 px-2.5 py-1.5 sm:px-4 sm:py-2.5"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: 'calc(0.75rem + env(safe-area-inset-top, 0px))',
          }}
        >
          <div className="flex flex-col justify-center pr-2 sm:pr-3 border-r border-white/12">
            <span className="text-[9px] sm:text-[10px] font-medium text-slate-400">Pos</span>
            <div className="flex items-baseline gap-0.5 sm:gap-1 font-display leading-none">
              <span className="text-2xl sm:text-3xl font-bold italic text-amber-400">{hud.position}</span>
              <span className="text-[11px] sm:text-sm font-semibold text-slate-400">/{hud.totalRacers}</span>
            </div>
          </div>

          <div className="flex flex-col justify-center pr-2 sm:pr-3 border-r border-white/12">
            <span className="text-[9px] sm:text-[10px] font-medium text-slate-400">Lap</span>
            <div className="flex items-baseline gap-0.5 sm:gap-1 font-display leading-none">
              <span className="text-xl sm:text-2xl font-bold text-white">{hud.lap}</span>
              <span className="text-[11px] sm:text-sm font-semibold text-slate-400">/{hud.totalLaps}</span>
            </div>
          </div>

          <div className="flex flex-col justify-center">
            <span className="text-[9px] sm:text-[10px] font-medium text-slate-400">Time</span>
            <span className="font-mono-tabular text-sm sm:text-lg font-bold text-white leading-tight">
              {formatTime(hud.raceTime)}
            </span>
            {hud.bestLapTime !== null && (
              <span className="hidden sm:inline font-mono-tabular text-[10px] text-amber-300">
                Best {formatTime(hud.bestLapTime)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Compact Armor Integrity Bar + KO counter (hidden in Open-World Traffic mode) */}
      {hud.phase === 'racing' && hud.gameMode !== 'traffic' && (
        <div
          className="fixed flex items-center gap-2 rounded-lg border border-cyan-300/30 bg-[#101c44]/82 px-2.5 py-1.5"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: `calc(${(hud.heatLevel ?? 0) > 0 ? '6.65rem' : '4.85rem'} + env(safe-area-inset-top, 0px))`,
          }}
        >
          <Shield className={`h-3.5 w-3.5 shrink-0 ${hud.shieldActive ? 'text-cyan-300' : (hud.health ?? 100) < 35 ? 'text-rose-400' : 'text-emerald-300'}`} />
          <div className="h-2 w-20 sm:w-24 overflow-hidden rounded-full bg-white/15">
            <div
              className={`h-full rounded-full transition-all duration-150 ${
                hud.shieldActive
                  ? 'bg-cyan-300'
                  : (hud.health ?? 100) > 60
                    ? 'bg-emerald-400'
                    : (hud.health ?? 100) > 30
                      ? 'bg-amber-400'
                      : 'bg-rose-500'
              }`}
              style={{ width: `${Math.max(0, Math.min(100, hud.health ?? 100))}%` }}
            />
          </div>
          <span className="font-mono-tabular text-[10px] font-bold text-white w-7 text-right">
            {hud.health ?? 100}%
          </span>
          {(hud.kills ?? 0) > 0 && (
            <span className="ml-1 border-l border-white/15 pl-2 font-display text-[10px] font-bold tracking-wider text-amber-300">
              {hud.kills} KO
            </span>
          )}
          {(hud.coins ?? 0) > 0 && (
            <span className="ml-1 flex items-center gap-1 border-l border-white/15 pl-2 font-mono-tabular text-[10px] font-bold text-yellow-300">
              ● {hud.coins}
            </span>
          )}
        </div>
      )}

      {/* Compact Lives pill for Open-World Traffic */}
      {hud.phase === 'racing' && hud.gameMode === 'traffic' && (
        <div
          className="fixed flex items-center gap-2 rounded-lg border border-rose-300/35 bg-[#09122c]/88 px-3 py-1 shadow-lg"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: 'calc(5.15rem + env(safe-area-inset-top, 0px))',
          }}
        >
          <span className="text-sm tracking-widest text-rose-400">
            {'♥'.repeat(Math.max(0, hud.lives ?? 5))}
            <span className="text-white/25">{'♥'.repeat(Math.max(0, (hud.maxLives ?? 5) - (hud.lives ?? 5)))}</span>
          </span>
        </div>
      )}

      {hud.phase === 'racing' && hud.gameMode === 'multiplayer' && (
        <div
          className="fixed flex items-center gap-2 rounded-lg border border-emerald-300/45 bg-[#0f2948]/85 px-2.5 py-1"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: 'calc(7.35rem + env(safe-area-inset-top, 0px))',
          }}
        >
          <span className={`h-2 w-2 rounded-full ${hud.mpConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          <span className="font-mono-tabular text-[11px] font-bold text-white">
            {hud.roomCode ?? 'APEX1'}
          </span>
          <span className="border-l border-white/15 pl-2 text-[10px] font-semibold text-emerald-200">
            {hud.onlineCount ?? 1} Online
          </span>
        </div>
      )}

      {/* Dramatic WRECKED Auto-Respawn Banner */}
      {hud.phase === 'racing' && hud.wrecked && (
        <div className="pointer-events-none fixed inset-0 z-30 flex flex-col items-center justify-center bg-rose-950/28">
          <div className="rounded-2xl border border-rose-400/70 bg-[#162048]/92 px-8 py-5 text-center shadow-[0_0_28px_rgba(244,63,94,0.35)]">
            <div className="font-display text-4xl sm:text-5xl font-black italic tracking-widest text-rose-400">
              WRECKED!
            </div>
            <div className="mt-1 font-mono-tabular text-xs font-semibold tracking-wider text-amber-200">
              Respawning in {(hud.wreckTimer ?? 0).toFixed(1)}s
            </div>
          </div>
        </div>
      )}

      {/* Police Heat Level Stars (shown cleanly only while pursued) */}
      {(hud.heatLevel ?? 0) > 0 && hud.phase === 'racing' && (
        <div
          className="fixed flex items-center gap-1.5 rounded-lg border border-rose-400/70 bg-[#1a2250]/88 px-2.5 py-1"
          style={{
            left: 'calc(0.75rem + env(safe-area-inset-left, 0px))',
            top: 'calc(4.6rem + env(safe-area-inset-top, 0px))',
          }}
        >
          <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
          <span className="font-display text-[11px] font-bold tracking-wider text-rose-300">
            {'★'.repeat(Math.min(5, hud.heatLevel ?? 0))}
          </span>
        </div>
      )}

      {/* TOP-RIGHT: Quick Actions & Minimap */}
      <div
        className="fixed flex flex-col items-end gap-2"
        style={{
          right: 'calc(0.75rem + env(safe-area-inset-right, 0px))',
          top: 'calc(0.75rem + env(safe-area-inset-top, 0px))',
        }}
      >
        <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5">
          {showTouchControls && (
            <button
              type="button"
              onClick={onResetToTrack}
              aria-label="Reset car to track"
              className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-cyan-300/30 bg-[#101c44]/82 text-sky-100 transition-colors hover:border-yellow-300/70 hover:text-white cursor-pointer"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onPointerDown={() => onRewindChange(true)}
            onPointerUp={() => onRewindChange(false)}
            onPointerLeave={() => onRewindChange(false)}
            aria-label="Hold to rewind"
            title="Hold B to Rewind"
            className={`hidden sm:flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
              hud.rewinding
                ? 'border-amber-400 bg-amber-400/25 text-amber-200'
                : 'border-cyan-300/30 bg-[#101c44]/82 text-sky-100 hover:border-yellow-300/70 hover:text-white'
            }`}
          >
            <History className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleWeather}
            aria-label="Toggle rain weather"
            title="Toggle Rain (Y)"
            className={`hidden sm:flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
              hud.weather === 'rain'
                ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                : 'border-cyan-300/30 bg-[#101c44]/82 text-sky-100 hover:border-yellow-300/70 hover:text-white'
            }`}
          >
            {hud.weather === 'rain' ? <CloudRain className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onToggleDayCycle}
            aria-label="Toggle day night cycle"
            title="Day/Night Cycle (T)"
            className={`hidden sm:flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
              hud.dayCycleActive
                ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                : 'border-white/12 bg-[#101c44]/82 border-cyan-300/30 text-slate-200 hover:border-amber-400/60 hover:text-white'
            }`}
          >
            <Sunrise className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onCycleRadio}
            aria-label="Cycle radio station"
            title="Cycle Radio (U)"
            className="hidden sm:flex h-8 sm:h-9 items-center gap-1 rounded-lg border border-white/12 bg-[#101c44]/82 border-cyan-300/30 px-2 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/60 hover:text-white cursor-pointer"
          >
            <Music className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{hud.radioStation && hud.radioStation !== 'Off' ? hud.radioStation : 'Radio'}</span>
          </button>
          <button
            type="button"
            onClick={onCycleCamera}
            aria-label="Switch camera view"
            className="flex h-8 sm:h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-[#101c44]/82 border-cyan-300/30 px-2 sm:px-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/60 hover:text-white cursor-pointer"
          >
            <Camera className="h-3.5 w-3.5" />
            <span className="hidden md:inline capitalize">{hud.cameraMode}</span>
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={hud.muted ? 'Unmute audio' : 'Mute audio'}
            className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-white/12 bg-[#101c44]/82 border-cyan-300/30 text-slate-200 transition-colors hover:border-amber-400/60 hover:text-white cursor-pointer"
          >
            {hud.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            aria-label="Pause race"
            className="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-cyan-300/30 bg-[#101c44]/82 text-sky-100 transition-colors hover:border-yellow-300/70 hover:text-white cursor-pointer"
          >
            {hud.phase === 'paused' ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
        </div>

        <div className="hidden sm:block rounded-xl border border-cyan-300/30 bg-[#101c44]/82 p-1 sm:p-1.5">
          <canvas ref={mapRef} width={144} height={116} className="block w-[104px] h-[84px] lg:w-[144px] lg:h-[116px]" />
        </div>
      </div>

      {/* COMPACT SPEED/RPM/NOS CLUSTER FOR TOUCH DEVICES (non-overlapping vertical stack on portrait phones & centered between pedals on landscape/tablets) */}
      {showTouchControls && (
        <div
          className="fixed left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-xl border border-cyan-300/30 bg-[#101c44]/85 px-2.5 py-1 sm:px-3 sm:py-1.5 bottom-[calc(7.35rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(0.85rem+env(safe-area-inset-bottom,0px))]"
        >
          <div className="flex items-baseline gap-1">
            <span className="font-mono-tabular text-xl sm:text-2xl font-bold leading-none text-white">
              {hud.speedKmh}
            </span>
            <span className="text-[8px] sm:text-[9px] text-slate-400">KM/H</span>
          </div>
          <div className="h-5 sm:h-6 w-px bg-white/12" />
          <div className="flex flex-col gap-1 w-14 sm:w-24">
            <div className="flex items-center justify-between text-[9px] leading-none">
              <span className="font-display font-bold text-amber-400">
                {hud.gear === 'R' ? 'REV' : `G${hud.gear}`}
              </span>
              <span className="font-mono-tabular text-cyan-300">{hud.nos}%</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-white/12">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.round(rpmClamped * 100)}%`,
                  backgroundColor: hud.rpm > 0.86 ? '#ef4444' : boosting ? '#38bdf8' : '#f59e0b',
                }}
              />
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/12">
              <div
                className={`h-full rounded-full ${boosting ? 'bg-sky-200' : 'bg-cyan-400'}`}
                style={{ width: `${Math.max(0, Math.min(100, hud.nos))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* CENTER-TOP: Countdown + Rocket Start Timing Minigame */}
      {hud.phase === 'countdown' && (() => {
        const meter = Math.max(0, Math.min(1, hud.launchMeter ?? 0));
        const pct = Math.round(meter * 100);
        const inSweetSpot = meter >= 0.62 && meter <= 0.88;
        const tooHigh = meter > 0.92;
        return (
          <div className="fixed inset-0 flex flex-col items-center justify-center gap-4">
            <div className="font-display text-7xl sm:text-8xl md:text-9xl font-bold italic tracking-tight text-white drop-shadow-[0_8px_28px_rgba(0,0,0,0.85)]">
              {hud.countdownValue > 0 ? (
                <span className={hud.countdownValue === 1 ? 'text-amber-400' : 'text-white'}>
                  {hud.countdownValue}
                </span>
              ) : (
                <span className="text-emerald-400">GO!</span>
              )}
            </div>
            <div className="flex flex-col items-center gap-1.5 rounded-xl border border-white/20 bg-slate-950/78 px-4 py-2.5 shadow-2xl">
              <div className="flex w-56 sm:w-64 items-center justify-between text-[10px] font-display font-bold italic uppercase tracking-wider">
                <span className={inSweetSpot ? 'text-emerald-300' : tooHigh ? 'text-rose-400' : 'text-slate-300'}>
                  {inSweetSpot ? 'SWEET SPOT · ROCKET!' : tooHigh ? 'TOO HIGH · STALL RISK' : showTouchControls ? 'HOLD GAS FOR ROCKET START' : 'HOLD W FOR ROCKET START'}
                </span>
                <span className="font-mono-tabular text-white/85">{pct}%</span>
              </div>
              <div className="relative h-3.5 w-56 sm:w-64 overflow-hidden rounded-full border border-white/25 bg-slate-900">
                {/* Highlighted sweet spot band (62%..88%) */}
                <div
                  className="absolute inset-y-0 bg-emerald-400/30 border-x border-emerald-300/85"
                  style={{ left: '62%', width: '26%' }}
                />
                {/* Live RPM timing needle fill */}
                <div
                  className="h-full rounded-full transition-[width] duration-75"
                  style={{
                    width: `${pct}%`,
                    background: inSweetSpot
                      ? 'linear-gradient(90deg,#10b981,#22d3ee)'
                      : tooHigh
                        ? 'linear-gradient(90deg,#f97316,#ef4444)'
                        : 'linear-gradient(90deg,#38bdf8,#fbbf24)',
                  }}
                />
              </div>
            </div>
          </div>
        );
      })()}

      {hud.wrongWay && hud.phase === 'racing' && (
        <div
          className="fixed left-1/2 -translate-x-1/2 rounded-lg border border-rose-500/70 bg-rose-950/88 px-5 py-2 font-display text-lg sm:text-xl font-bold tracking-wider text-rose-200"
          style={{ top: 'calc(4.75rem + env(safe-area-inset-top, 0px))' }}
        >
          Wrong Way
        </div>
      )}

      {/* EVENT TOAST & LIVE DRIFT COUNTER */}
      <div
        className="fixed flex flex-col gap-1"
        style={
          showTouchControls
            ? {
                left: '50%',
                transform: 'translateX(-50%)',
                top: 'calc(4.5rem + env(safe-area-inset-top, 0px))',
                alignItems: 'center',
              }
            : {
                left: 'calc(1.5rem + env(safe-area-inset-left, 0px))',
                bottom: 'calc(3rem + env(safe-area-inset-bottom, 0px))',
              }
        }
      >
        {hud.slipstream && hud.phase === 'racing' && (
          <div className="flex flex-col gap-0.5 rounded-md bg-slate-950/78 px-2.5 py-1 border border-cyan-300/35 shadow-lg">
            <span className="font-display text-xs sm:text-sm font-bold italic tracking-wide text-cyan-300">
              Slipstream · Slingshot {Math.round((hud.slipstreamCharge ?? 0) * 100)}%
            </span>
            <div className="h-1 w-32 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-sky-300 to-cyan-400 transition-[width] duration-75"
                style={{ width: `${Math.min(100, Math.round((hud.slipstreamCharge ?? 0) * 100))}%` }}
              />
            </div>
          </div>
        )}
        {overtakeBanner && hud.phase === 'racing' && (
          <div className="rounded-lg border border-yellow-300/75 bg-slate-950/82 px-3.5 py-1 shadow-[0_0_20px_rgba(253,224,71,0.35)]">
            <span className="font-display text-sm sm:text-base font-black italic tracking-wide text-yellow-300">
              OVERTAKE! {overtakeBanner}
            </span>
          </div>
        )}
        {(hud.airtime ?? 0) > 0.12 && hud.phase === 'racing' && (
          <div className={`rounded-lg border px-3 py-1 font-display text-sm sm:text-base font-bold italic tracking-wide shadow-lg ${
            hud.megajumpStuntReady
              ? 'border-emerald-300 bg-emerald-950/85 text-emerald-200 shadow-[0_0_18px_rgba(52,211,153,0.45)]'
              : 'border-emerald-400/40 bg-slate-950/78 text-emerald-300'
          }`}>
            {hud.megajumpStuntReady ? 'STUNT READY · LAND FOR BOOST!' : `Airborne · ${(hud.airtime ?? 0).toFixed(1)}s`}
          </div>
        )}
        {hud.achievement && (
          <div className="mb-1 rounded-lg border border-yellow-300/60 bg-[#101936]/90 px-3 py-1.5 shadow-lg">
            <div className="font-display text-xs font-bold uppercase tracking-wider text-amber-400">{hud.achievement.title}</div>
            <div className="text-[11px] text-slate-200">{hud.achievement.subtitle}</div>
          </div>
        )}
        {(hud.driftChain ?? 0) >= 2 && hud.phase === 'racing' && (
          <div className="mb-0.5 flex flex-col items-center gap-0.5 rounded-lg border border-fuchsia-400/55 bg-slate-950/84 px-3 py-1 shadow-[0_0_18px_rgba(255,31,163,0.35)]">
            <div className="flex items-baseline gap-1.5 font-display text-xs sm:text-sm font-black italic tracking-wider uppercase text-fuchsia-300">
              <span>Drift Chain</span>
              <span className="font-mono-tabular text-sm sm:text-base text-white">×{hud.driftChain}</span>
            </div>
            <div className="h-1 w-28 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-orange-400 to-fuchsia-500 transition-[width] duration-75"
                style={{
                  width: `${Math.max(0, Math.min(100, Math.round(((hud.driftChainTimer ?? 0) / Math.max(0.1, hud.driftChainMaxTimer ?? 5.5)) * 100)))}%`,
                }}
              />
            </div>
          </div>
        )}
        {hud.drifting && hud.driftScore > 25 && (
          <div className="rounded-lg border border-amber-400/35 bg-slate-950/78 px-3 py-1 font-display text-xl sm:text-2xl font-bold italic text-amber-400 shadow-lg">
            Drift <span className="font-mono-tabular text-white">+{hud.driftScore}</span>
            {(hud.driftMultiplier ?? 1) > 1 && (
              <span className="ml-1.5 text-sm font-bold text-cyan-300">×{hud.driftMultiplier}</span>
            )}
          </div>
        )}
        {hud.toast && !hud.drifting && (
          <div className="flex items-baseline gap-2 rounded-lg border border-white/15 bg-slate-950/78 px-3 py-1 font-display shadow-lg">
            <span className={`text-lg sm:text-xl font-bold italic ${toastColor}`}>{hud.toast.label}</span>
            {hud.toast.detail && (
              <span className="font-mono-tabular text-xs sm:text-sm font-semibold text-white">{hud.toast.detail}</span>
            )}
          </div>
        )}
      </div>

      {/* Subtle desktop key strip */}
      {!showTouchControls && (
        <div
          className="hidden lg:flex fixed items-center gap-3 text-[11px] text-slate-300/90"
          style={{
            left: 'calc(1.5rem + env(safe-area-inset-left, 0px))',
            bottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))',
          }}
        >
          <span><strong className="text-white">WASD</strong> Drive</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">Space / Shift</strong> Drift</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">N / Shift</strong> Nitrous</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">F</strong> Power Orb</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">1–4</strong> Skills</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">Q</strong> 360° KO</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">B</strong> Rewind</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">Z/X/H</strong> Signals</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">C</strong> Cam</span>
          <span className="text-slate-600">·</span>
          <span><strong className="text-white">R</strong> Reset</span>
        </div>
      )}

      {/* BOTTOM-RIGHT: Full Arc Tachometer & Speedometer for Laptop / Desktop */}
      {!showTouchControls && (
        <div
          className="fixed w-[206px] rounded-xl border border-cyan-300/30 bg-[#101c44]/84 p-3"
          style={{
            right: 'calc(1.25rem + env(safe-area-inset-right, 0px))',
            bottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))',
          }}
        >
          <div className="relative flex h-[118px] items-center justify-center">
            <svg viewBox="0 0 160 130" className="h-full w-full overflow-visible">
              <circle
                cx="80"
                cy="82"
                r={arcRadius}
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="9"
                strokeDasharray={`${arcLen} ${arcCirc}`}
                strokeLinecap="round"
                transform="rotate(160 80 82)"
              />
              <circle
                cx="80"
                cy="82"
                r={arcRadius}
                fill="none"
                stroke={hud.revLimiting ? '#ff2a2a' : hud.rpm > 0.86 ? '#ef4444' : boosting ? '#38bdf8' : '#f59e0b'}
                strokeWidth="9"
                strokeDasharray={`${arcLen} ${arcCirc}`}
                strokeDashoffset={arcOffset}
                strokeLinecap="round"
                transform="rotate(160 80 82)"
              />
              {/* Integrated concentric Nitrous charge ring */}
              <circle
                cx="80"
                cy="82"
                r={arcRadius - 12}
                fill="none"
                stroke="rgba(34,211,238,0.16)"
                strokeWidth="4.5"
                strokeDasharray={`${(arcRadius - 12) * 2 * Math.PI * 0.61} ${(arcRadius - 12) * 2 * Math.PI}`}
                strokeLinecap="round"
                transform="rotate(160 80 82)"
              />
              <circle
                cx="80"
                cy="82"
                r={arcRadius - 12}
                fill="none"
                stroke={boosting ? '#bae6fd' : '#22d3ee'}
                strokeWidth="4.5"
                strokeDasharray={`${(arcRadius - 12) * 2 * Math.PI * 0.61} ${(arcRadius - 12) * 2 * Math.PI}`}
                strokeDashoffset={(arcRadius - 12) * 2 * Math.PI * 0.61 * (1 - Math.max(0, Math.min(100, hud.nos)) / 100)}
                strokeLinecap="round"
                transform="rotate(160 80 82)"
              />
            </svg>

            <div className="absolute inset-0 flex flex-col items-center justify-end pb-1">
              <span className="font-mono-tabular text-4xl font-bold leading-none text-white">
                {hud.speedKmh}
              </span>
              <div className="mt-1 flex items-center gap-2 text-[11px]">
                <span className="text-slate-400">KM/H</span>
                <span className="text-slate-600">·</span>
                <span className="font-display font-bold text-amber-400">
                  {hud.gear === 'R' ? 'REV' : `G${hud.gear}`}
                </span>
              </div>
            </div>
          </div>

          <div className="mt-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="font-medium text-slate-400">Turbo</span>
              <span className="font-mono-tabular font-semibold text-amber-300">{hud.turboPsi} PSI</span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-amber-400"
                style={{ width: `${Math.min(100, Math.round(hud.turboNorm * 100))}%` }}
              />
            </div>
          </div>

          <div className="mt-2">
            <div className="flex items-center justify-between text-[10px]">
              <span className="font-medium text-slate-400 flex items-center gap-1">
                <Zap className="h-3 w-3 text-cyan-400" />
                Nitrous
              </span>
              <span className="font-mono-tabular font-semibold text-cyan-300">{hud.nos}%</span>
            </div>
            <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full ${boosting ? 'bg-sky-200' : 'bg-cyan-400'}`}
                style={{ width: `${Math.max(0, Math.min(100, hud.nos))}%` }}
              />
            </div>
          </div>

          <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-1.5 text-[10px]">
            <span className="font-mono-tabular text-slate-300">
              Tire <strong className={hud.tireTempC && hud.tireTempC > 112 ? 'text-rose-400' : 'text-amber-300'}>{hud.tireTempC ?? 68}°C</strong>
            </span>
            {(hud.aquaplane ?? 0) > 0.15 ? (
              <span className="font-semibold text-sky-300">Hydroplane</span>
            ) : (
              <span className="font-mono-tabular text-slate-300">
                Disc <strong className={(hud.brakeTempNorm ?? 0) > 0.45 ? 'text-orange-400' : 'text-slate-200'}>{Math.round(120 + (hud.brakeTempNorm ?? 0) * 780)}°</strong>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Disney Speedstorm Equipped Ground Power Orb Slot + Drift Charge Bar */}
      {hud.phase === 'racing' && (
        <div
          className={`pointer-events-auto fixed left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5 ${
            showTouchControls
              ? 'bottom-[calc(13.25rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(7.65rem+env(safe-area-inset-bottom,0px))]'
              : 'bottom-[calc(4.05rem+env(safe-area-inset-bottom,0px))]'
          }`}
        >
          {(hud.driftCharge ?? 0) > 0.03 && (() => {
            const stage = hud.driftStage ?? 0;
            const chargePct = Math.min(100, Math.round((hud.driftCharge ?? 0) * 100));
            const borderClass =
              stage === 2
                ? 'border-fuchsia-400/90 shadow-[0_0_20px_rgba(255,31,163,0.65)]'
                : stage === 1
                  ? 'border-cyan-300/90 shadow-[0_0_16px_rgba(0,240,255,0.55)]'
                  : 'border-white/35 shadow-lg';
            const fillBg =
              stage === 2
                ? 'linear-gradient(90deg,#00e5ff 0%,#ff6a00 50%,#ff1fa3 100%)'
                : stage === 1
                  ? 'linear-gradient(90deg,#38bdf8 0%,#00f0ff 100%)'
                  : 'linear-gradient(90deg,#94a3b8 0%,#e2e8f0 100%)';
            const stageText = stage === 2 ? 'STAGE 2 · SUPER-TURBO' : stage === 1 ? 'STAGE 1 · MINI-TURBO' : 'DRIFT CHARGE';
            const stageColor = stage === 2 ? 'text-fuchsia-300' : stage === 1 ? 'text-cyan-300' : 'text-slate-300';
            return (
              <div className="flex flex-col items-center gap-0.5">
                <div className="flex w-48 sm:w-60 items-center justify-between px-0.5 text-[10px] font-display font-bold italic tracking-wider uppercase">
                  <span className={stageColor}>{stageText}</span>
                  <span className="font-mono-tabular text-white/85">{(hud.driftHoldSec ?? 0).toFixed(1)}s</span>
                </div>
                <div className={`relative h-3 w-48 sm:w-60 overflow-hidden rounded-full border bg-[#0c1433]/88 ${borderClass}`}>
                  <div
                    className="h-full rounded-full transition-[width] duration-75"
                    style={{ width: `${chargePct}%`, background: fillBg }}
                  />
                  {/* Stage 1 threshold marker at 1.2s / 2.5s = 48% */}
                  <div className="pointer-events-none absolute top-0 bottom-0 left-[48%] w-[2px] bg-white/85 shadow-[0_0_4px_#fff]" />
                </div>
              </div>
            );
          })()}
          {hud.gameMode !== 'traffic' && hud.gameMode !== 'race' && hud.heldPower && (() => {
            const info = POWER_LIST.find((x) => x.id === hud.heldPower);
            if (!info) return null;
            const OrbIcon = info.Icon;
            return (
              <button
                type="button"
                onClick={onUseHeldPower}
                className="flex items-center gap-2 rounded-full border-2 border-cyan-300 bg-gradient-to-r from-sky-500/85 via-indigo-500/85 to-fuchsia-500/85 px-4 py-1.5 text-white shadow-[0_0_24px_rgba(56,189,248,0.85)] transition-transform active:scale-95"
              >
                <OrbIcon className="h-4 w-4 text-yellow-200" />
                <span className="font-display text-xs font-black italic tracking-wider uppercase">
                  {info.title}
                </span>
                <span className="rounded bg-white/25 px-1.5 py-0.5 text-[9px] font-bold">F</span>
              </button>
            );
          })()}
        </div>
      )}

      {/* Clean 4-Slot Active Power Bar + 360° Shockwave (hidden in pure-skill Race & Traffic modes) */}
      {hud.phase === 'racing' && hud.gameMode !== 'traffic' && hud.gameMode !== 'race' && (
        <div
          className={`pointer-events-auto fixed left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-xl border border-cyan-300/30 bg-slate-950/78 p-1.5 shadow-xl ${
            showTouchControls
              ? 'bottom-[calc(10.05rem+env(safe-area-inset-bottom,0px))] sm:bottom-[calc(4.15rem+env(safe-area-inset-bottom,0px))]'
              : 'bottom-[calc(0.9rem+env(safe-area-inset-bottom,0px))]'
          }`}
        >
          {ACTIVE_POWER_SLOTS.map(({ id, keyLabel, title, tone, Icon }) => {
            const cd = hud.powerCooldowns?.[id] ?? 0;
            const maxCd = hud.powerMaxCooldowns?.[id] ?? 1;
            const isActive = hud.activePowers?.includes(id) ?? false;
            const onCd = cd > 0.05;
            return (
              <button
                key={id}
                type="button"
                title={`${title} (${keyLabel})`}
                onClick={() => onActivatePower(id)}
                className={`relative flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg border transition-transform active:scale-95 ${
                  isActive
                    ? 'border-white bg-white/25 shadow-[0_0_12px_rgba(56,189,248,0.85)]'
                    : onCd
                      ? 'border-white/10 bg-black/50 opacity-55'
                      : `${tone} bg-[#0e1522]/85 hover:bg-white/12`
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="absolute right-0.5 bottom-0 text-[8px] font-bold text-white/75 leading-none">
                  {onCd ? Math.ceil(cd) : keyLabel}
                </span>
                {onCd && (
                  <div
                    className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-lg bg-white/15"
                    style={{ height: `${Math.min(100, (cd / maxCd) * 100)}%` }}
                  />
                )}
              </button>
            );
          })}
          {/* Ultimate Skill Charge Button (Energy Crystals fill this bar faster!) */}
          {(() => {
            const ult = Math.max(0, Math.min(100, Math.round(hud.ultimateCharge ?? 0)));
            const ultReady = ult >= 100;
            const onCd = (hud.shockwaveCooldown ?? 0) > 0.05 && !ultReady;
            return (
              <button
                type="button"
                title={`Ultimate Shockwave (Q) — ${ult}% charged`}
                onClick={onTriggerShockwave}
                className={`relative overflow-hidden flex h-9 px-2.5 sm:h-10 shrink-0 items-center justify-center gap-1 rounded-lg border font-display text-[10px] font-black italic tracking-wide transition-transform active:scale-95 cursor-pointer ${
                  hud.shockwaveActive || ultReady
                    ? 'border-yellow-300 bg-gradient-to-r from-fuchsia-500 via-pink-500 to-amber-400 text-[#071533] shadow-[0_0_18px_rgba(255,46,196,0.9)] animate-pulse'
                    : onCd
                      ? 'border-white/15 bg-black/55 text-white/55'
                      : 'border-cyan-300/60 bg-slate-900/90 text-cyan-200 hover:brightness-110'
                }`}
              >
                {!ultReady && (
                  <div
                    className="pointer-events-none absolute inset-y-0 left-0 bg-gradient-to-r from-cyan-500/35 to-fuchsia-500/45 transition-[width] duration-100"
                    style={{ width: `${ult}%` }}
                  />
                )}
                <Zap className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10">
                  {ultReady ? 'ULTIMATE · Q' : onCd ? `${Math.ceil(hud.shockwaveCooldown ?? 0)}s` : `${ult}%`}
                </span>
              </button>
            );
          })()}
        </div>
      )}

      {/* ERGONOMIC TWO-HANDED TOUCH CONTROLS (Active during Countdown for Rocket Start + Racing!) */}
      {showTouchControls && (hud.phase === 'countdown' || hud.phase === 'racing') && (
        <>
          {/* Left thumb cluster: Drift above, smooth thumb-sliding Steering Pad below */}
          <div
            className="pointer-events-auto fixed flex flex-col items-start gap-1.5 sm:gap-2 touch-none"
            style={{
              left: 'calc(0.65rem + env(safe-area-inset-left, 0px))',
              bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))',
            }}
          >
            <button
              type="button"
              {...makeHoldHandlers('drift', () => onTouchChange({ drift: true }), () => onTouchChange({ drift: false }))}
              className="touch-none select-none h-10 px-4 sm:h-12 sm:px-5 rounded-xl border border-yellow-300/55 bg-[#101c44]/85 font-display text-xs font-bold tracking-wider text-yellow-200 active:bg-yellow-300 active:text-[#071533]"
            >
              DRIFT
            </button>
            <div
              onPointerDown={handleSteerDown}
              onPointerMove={handleSteerMove}
              onPointerUp={handleSteerEnd}
              onPointerCancel={handleSteerEnd}
              onLostPointerCapture={handleSteerEnd}
              onContextMenu={(e) => e.preventDefault()}
              className="touch-none select-none flex items-center gap-1.5 sm:gap-2"
            >
              <div
                aria-label="Steer left"
                className={`flex items-center justify-center h-[3.25rem] w-[3.25rem] sm:h-16 sm:w-16 rounded-xl border font-display text-2xl font-bold transition-colors ${
                  steerActive === 'left'
                    ? 'border-cyan-200 bg-cyan-300 text-[#071533]'
                    : 'border-cyan-300/35 bg-[#101c44]/85 text-white'
                }`}
              >
                ←
              </div>
              <div
                aria-label="Steer right"
                className={`flex items-center justify-center h-[3.25rem] w-[3.25rem] sm:h-16 sm:w-16 rounded-xl border font-display text-2xl font-bold transition-colors ${
                  steerActive === 'right'
                    ? 'border-cyan-200 bg-cyan-300 text-[#071533]'
                    : 'border-cyan-300/35 bg-[#101c44]/85 text-white'
                }`}
              >
                →
              </div>
            </div>
          </div>

          {/* Right thumb cluster: FIRE/NOS above (independent of GAS!), Brake / Gas below */}
          <div
            className="pointer-events-auto fixed flex flex-col items-end gap-1.5 sm:gap-2 touch-none"
            style={{
              right: 'calc(0.65rem + env(safe-area-inset-right, 0px))',
              bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))',
            }}
          >
            <div className="flex items-center gap-1.5 sm:gap-2">
              {hud.gameMode !== 'traffic' && hud.gameMode !== 'race' && (
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onUseHeldPower();
                  }}
                  className={`touch-none select-none flex items-center gap-1 h-10 px-3 sm:h-12 sm:px-4 rounded-xl border font-display text-xs font-bold tracking-wider active:text-black ${
                    hud.heldPower
                      ? 'border-yellow-300 bg-gradient-to-r from-cyan-500/80 to-fuchsia-500/80 text-white shadow-[0_0_16px_rgba(255,208,0,0.65)]'
                      : 'border-rose-400/70 bg-rose-500/30 text-rose-100 active:bg-rose-400'
                  }`}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {hud.heldPower ? 'ORB!' : 'FIRE'}
                </button>
              )}
              <button
                type="button"
                {...makeHoldHandlers(
                  'nos',
                  () => {
                    nosHeldRef.current = true;
                    syncThrottleAndNos();
                  },
                  () => {
                    nosHeldRef.current = false;
                    syncThrottleAndNos();
                  },
                )}
                className="touch-none select-none flex items-center gap-1 h-10 px-3.5 sm:h-12 sm:px-5 rounded-xl border border-cyan-400/60 bg-cyan-500/30 font-display text-xs font-bold tracking-wider text-cyan-100 active:bg-cyan-400 active:text-black"
              >
                <Zap className="h-3.5 w-3.5" />
                NOS
              </button>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                {...makeHoldHandlers('brake', () => onTouchChange({ brake: true }), () => onTouchChange({ brake: false }))}
                className="touch-none select-none h-[3.25rem] w-12 sm:h-16 sm:w-14 rounded-xl border border-rose-400/45 bg-rose-950/70 font-display text-[11px] font-bold tracking-wide text-rose-200 active:bg-rose-500 active:text-white"
              >
                BRK
              </button>
              <button
                type="button"
                {...makeHoldHandlers(
                  'gas',
                  () => {
                    gasHeldRef.current = true;
                    syncThrottleAndNos();
                  },
                  () => {
                    gasHeldRef.current = false;
                    syncThrottleAndNos();
                  },
                )}
                className="touch-none select-none h-[3.25rem] w-16 sm:h-16 sm:w-20 rounded-xl border border-amber-400/65 bg-amber-400/30 font-display text-xs sm:text-sm font-bold tracking-wide text-amber-100 active:bg-amber-400 active:text-black"
              >
                GAS
              </button>
            </div>
          </div>
        </>
      )}

      {/* PAUSE MODAL & PHOTO MODE */}
      {hud.phase === 'paused' && (
        hud.photoMode ? (
          <div className="pointer-events-auto fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
            <div className="w-full max-w-md space-y-2.5 rounded-xl border border-cyan-300/30 bg-[#101c44]/90 p-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-display text-sm font-bold text-white">Photo Mode</div>
                  <div className="text-[10px] text-slate-400">Drag anywhere to orbit around your car</div>
                </div>
                <button
                  type="button"
                  onClick={() => onTogglePhotoMode(false, 'none')}
                  className="rounded-md bg-amber-400 px-3 py-1 text-xs font-bold text-[#080b10] cursor-pointer"
                >
                  Exit
                </button>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-slate-300">
                <span className="shrink-0">Sun {hud.sunElevationDeg ?? 11}°</span>
                <input
                  type="range"
                  min={4}
                  max={72}
                  step={1}
                  value={hud.sunElevationDeg ?? 11}
                  onChange={(e) => onSunElevationChange(parseInt(e.target.value, 10))}
                  className="w-full accent-amber-400"
                />
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {(['none', 'noir', 'sunset', 'cyber'] as PhotoFilter[]).map((flt) => (
                  <button
                    key={flt}
                    type="button"
                    onClick={() => onTogglePhotoMode(true, flt)}
                    className={`rounded-md py-1 text-[11px] font-semibold capitalize cursor-pointer ${
                      (hud.photoFilter ?? 'none') === flt
                        ? 'bg-white text-[#080b10]'
                        : 'border border-white/12 bg-white/5 text-slate-300'
                    }`}
                  >
                    {flt === 'none' ? 'Natural' : flt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="pointer-events-auto fixed inset-0 z-30 flex items-center justify-center bg-[#081236]/72 p-4">
            <div className="w-full max-w-xs rounded-xl border border-cyan-300/35 bg-[#101c44]/95 p-6 text-center shadow-[0_0_32px_rgba(56,189,248,0.25)]">
              <h2 className="font-display text-3xl font-bold italic text-white">Paused</h2>
              <p className="mt-1 text-xs text-sky-200/80">
                {hud.gameMode === 'traffic'
                  ? `Open World · ${(hud.trafficScore ?? 0).toLocaleString()} PTS · ${formatTime(hud.raceTime)}`
                  : `Lap ${hud.lap} of ${hud.totalLaps} · ${formatTime(hud.raceTime)}`}
              </p>
              <div className="mt-5 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={onTogglePause}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300 py-2.5 font-display text-base font-black italic text-[#071533] shadow-[0_4px_16px_rgba(56,189,248,0.45)] cursor-pointer"
                >
                  <Play className="h-4 w-4" />
                  Resume
                </button>
                <button
                  type="button"
                  onClick={() => onTogglePhotoMode(true)}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-cyan-400/45 bg-cyan-500/15 py-2.5 text-sm font-semibold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                >
                  <Camera className="h-4 w-4" />
                  Photo Mode
                </button>
                <button
                  type="button"
                  onClick={onRestartRace}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/5 py-2.5 text-sm font-semibold text-white hover:bg-white/10 cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  {hud.gameMode === 'traffic' ? 'Restart Run' : 'Restart Race'}
                </button>
                <button
                  type="button"
                  onClick={onExitToMenu}
                  className="w-full rounded-lg border border-white/10 py-2.5 text-sm font-medium text-slate-300 hover:text-white cursor-pointer"
                >
                  Exit to Garage
                </button>
              </div>
            </div>
          </div>
        )
      )}
    </div>
  );
};
