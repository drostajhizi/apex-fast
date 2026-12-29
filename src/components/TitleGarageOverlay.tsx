import React, { useState } from 'react';
import {
  BestRecords,
  CAR_SPECS,
  CarId,
  CarTuning,
  DIFFICULTY_CONFIG,
  DifficultyId,
  GameMode,
  PAINT_SWATCHES,
  PaintFinish,
  RimStyle,
  SpoilerStyle,
  TRACK_SPECS,
  TrackId,
} from '../game/types';
import { formatTime } from '../game/engine';
import { Flag, Users, Volume2, VolumeX, Siren, Car, Trophy, Coins, Award } from 'lucide-react';

interface TitleGarageOverlayProps {
  selectedTrack: TrackId;
  selectedCar: CarId;
  selectedPaint: string;
  selectedLaps: number;
  selectedDifficulty: DifficultyId;
  selectedMode: GameMode;
  roomCode: string;
  playerName: string;
  onlineCount: number;
  mpConnected: boolean;
  playerLevel: number;
  walletCoins: number;
  readyMissionsCount: number;
  underglow: boolean;
  tuning: CarTuning;
  muted: boolean;
  bestRecords: BestRecords;
  onSelectTrack: (id: TrackId) => void;
  onSelectCar: (id: CarId) => void;
  onSelectPaint: (id: string) => void;
  onSelectLaps: (laps: number) => void;
  onSelectDifficulty: (diff: DifficultyId) => void;
  onSelectMode: (mode: GameMode) => void;
  onRoomCodeChange: (code: string) => void;
  onPlayerNameChange: (name: string) => void;
  onJoinMultiplayer: () => void;
  onOpenMissions: () => void;
  onToggleUnderglow: (enabled: boolean) => void;
  onTuningChange: (next: CarTuning) => void;
  onToggleMute: () => void;
  onStartRace: () => void;
}

type MenuTab = 'race' | 'maps' | 'garage';

export const TitleGarageOverlay: React.FC<TitleGarageOverlayProps> = ({
  selectedTrack,
  selectedCar,
  selectedPaint,
  selectedLaps,
  selectedDifficulty,
  selectedMode,
  roomCode,
  playerName,
  onlineCount,
  mpConnected,
  playerLevel,
  walletCoins,
  readyMissionsCount,
  underglow,
  tuning,
  muted,
  bestRecords,
  onSelectTrack,
  onSelectCar,
  onSelectPaint,
  onSelectLaps,
  onSelectDifficulty,
  onSelectMode,
  onRoomCodeChange,
  onPlayerNameChange,
  onJoinMultiplayer,
  onOpenMissions,
  onToggleUnderglow,
  onTuningChange,
  onToggleMute,
  onStartRace,
}) => {
  const [tab, setTab] = useState<MenuTab>('race');

  const activeTrack = TRACK_SPECS.find((t) => t.id === selectedTrack)!;
  const activeCar = CAR_SPECS.find((c) => c.id === selectedCar)!;
  const activePaint = PAINT_SWATCHES.find((p) => p.id === selectedPaint) ?? PAINT_SWATCHES[0];

  return (
    <div className="safe-area-hud pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-3.5 sm:p-5 md:p-8">
      {/* Directional gradient scrim: left rail on desktop/tablet, bottom sheet on portrait mobile */}
      <div
        className="pointer-events-none fixed inset-y-0 left-0 hidden w-full max-w-[540px] md:block"
        style={{
          background: 'linear-gradient(90deg, rgba(16,28,74,0.86) 0%, rgba(18,32,84,0.52) 60%, rgba(16,28,74,0) 100%)',
        }}
      />
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 h-[62dvh] md:hidden"
        style={{
          background: 'linear-gradient(0deg, rgba(16,28,74,0.92) 0%, rgba(18,32,84,0.62) 58%, rgba(16,28,74,0) 100%)',
        }}
      />

      {/* Top row: minimal wordmark & mute toggle */}
      <div className="relative z-10 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-display text-3xl sm:text-4xl md:text-5xl font-black italic tracking-tight text-white leading-none drop-shadow-[0_4px_14px_rgba(0,180,255,0.55)]">
            APEX <span className="bg-gradient-to-r from-cyan-300 via-sky-200 to-yellow-300 bg-clip-text text-transparent">SPEEDSTORM</span>
          </h1>
          <p className="mt-1 text-[11px] sm:text-xs md:text-sm text-slate-300 tracking-wide truncate">
            {activeTrack.name} · {activeTrack.timeLabel} · {activeCar.name}
          </p>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenMissions}
            className="relative flex items-center gap-1.5 sm:gap-2 rounded-lg border border-yellow-300/45 bg-[#101c44]/85 px-2.5 sm:px-3 py-2 text-xs font-bold text-white transition-transform hover:scale-[1.03] cursor-pointer"
          >
            <Award className="h-4 w-4 text-yellow-300" />
            <span className="hidden sm:inline font-display">Lv.{playerLevel}</span>
            <span className="flex items-center gap-1 font-mono-tabular text-yellow-300">
              <Coins className="h-3.5 w-3.5" />
              {walletCoins.toLocaleString()}
            </span>
            {readyMissionsCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[9px] font-black text-white shadow">
                {readyMissionsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg border border-cyan-300/30 bg-[#101c44]/82 text-sky-100 transition-colors hover:border-yellow-300/70 hover:text-white cursor-pointer"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Main panel: docked bottom on portrait phones, left rail on landscape/tablet/laptop */}
      <div className="relative z-10 mt-auto md:my-auto w-full max-w-[420px] py-1 md:py-4">
        {/* Segmented tabs */}
        <div className="pointer-events-auto mb-2.5 md:mb-5 flex items-center gap-1 rounded-lg bg-[#101c44]/82 p-1 border border-white/10 w-fit">
          {([
            ['race', 'Race Setup'],
            ['maps', 'Maps'],
            ['garage', 'Garage'],
          ] as Array<[MenuTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`whitespace-nowrap shrink-0 rounded-md px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                tab === id
                  ? 'bg-gradient-to-r from-cyan-400 to-sky-300 text-[#081533] shadow-[0_0_12px_rgba(56,189,248,0.55)]'
                  : 'text-sky-100/80 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* RACE SETUP TAB */}
        {tab === 'race' && (
          <div className="pointer-events-auto max-h-[54dvh] md:max-h-[calc(100dvh-195px)] overflow-y-auto space-y-3.5 sm:space-y-4 rounded-xl border border-cyan-300/30 bg-[#101c44]/82 p-4 sm:p-5">
            {/* 4-Mode Selector + Multiplayer Button */}
            <div>
              <div className="mb-2 text-xs font-medium text-sky-200">Game Mode</div>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  { id: 'race' as GameMode, label: 'سباق عادي', sub: 'Classic Race', Icon: Trophy },
                  { id: 'pursuit' as GameMode, label: 'ملاحقة الشرطة', sub: 'Police Chase', Icon: Siren },
                  { id: 'traffic' as GameMode, label: 'شوارع مزدحمة', sub: 'Near-Miss Traffic', Icon: Car },
                  { id: 'multiplayer' as GameMode, label: 'ملتبلاير', sub: 'Online Room', Icon: Users },
                ]).map(({ id, label, sub, Icon }) => {
                  const active = selectedMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onSelectMode(id)}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-all cursor-pointer ${
                        active
                          ? 'border-yellow-300 bg-gradient-to-r from-cyan-400/90 to-sky-300/90 text-[#071533] shadow-[0_0_14px_rgba(56,189,248,0.45)]'
                          : 'border-cyan-300/25 bg-[#16275c]/75 text-white hover:border-cyan-300/60'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <div className="min-w-0 leading-tight">
                        <div className="font-display text-xs font-bold truncate">{label}</div>
                        <div className={`text-[10px] truncate ${active ? 'text-[#071533]/80 font-semibold' : 'text-sky-200/75'}`}>
                          {sub}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
              {selectedMode === 'multiplayer' && (
                <div className="mt-2.5 space-y-2 rounded-lg border border-emerald-300/40 bg-[#0d2444]/85 p-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-emerald-300">
                      {mpConnected ? `● Online (${onlineCount})` : '○ Connecting...'}
                    </span>
                    <button
                      type="button"
                      onClick={onJoinMultiplayer}
                      className="rounded bg-emerald-400 px-2.5 py-0.5 text-[10px] font-bold text-[#06201a] cursor-pointer"
                    >
                      Join Room
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={playerName}
                      onChange={(e) => onPlayerNameChange(e.target.value)}
                      placeholder="Your Name"
                      className="rounded-md border border-cyan-300/30 bg-[#0a1432] px-2 py-1 text-xs font-semibold text-white focus:border-cyan-300 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={roomCode}
                      onChange={(e) => onRoomCodeChange(e.target.value)}
                      placeholder="ROOM CODE"
                      className="rounded-md border border-cyan-300/30 bg-[#0a1432] px-2 py-1 text-center font-mono-tabular text-xs font-bold tracking-wider text-yellow-300 focus:border-cyan-300 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="h-px bg-white/10" />

            <div>
              <div className="text-xs font-medium text-slate-400">Circuit</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <div className="font-display text-2xl font-bold text-white">{activeTrack.name}</div>
                <button
                  type="button"
                  onClick={() => setTab('maps')}
                  className="text-xs font-semibold text-amber-400 hover:text-amber-300 whitespace-nowrap cursor-pointer"
                >
                  Change map
                </button>
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {activeTrack.lengthLabel} · {activeTrack.elevationLabel} climb · {activeTrack.cornersLabel}
              </div>
              {bestRecords[activeTrack.id] && (
                <div className="mt-1.5 text-xs text-amber-300 font-mono-tabular">
                  Best lap {formatTime(bestRecords[activeTrack.id])}
                </div>
              )}
            </div>

            <div className="h-px bg-white/10" />

            <div>
              <div className="text-xs font-medium text-slate-400">Vehicle</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <div className="font-display text-xl font-bold text-white">{activeCar.name}</div>
                <button
                  type="button"
                  onClick={() => setTab('garage')}
                  className="text-xs font-semibold text-amber-400 hover:text-amber-300 whitespace-nowrap cursor-pointer"
                >
                  Open garage
                </button>
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-sm border border-white/30"
                  style={{ backgroundColor: activePaint.hex }}
                />
                <span>{activePaint.name}</span>
                <span>·</span>
                <span className="font-mono-tabular">{activeCar.topSpeedKmh} km/h</span>
              </div>
            </div>

            <div className="h-px bg-white/10" />

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="mb-2 text-xs font-medium text-slate-400">Laps</div>
                <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1 border border-white/10">
                  {[2, 3, 5].map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => onSelectLaps(l)}
                      className={`flex-1 rounded-md py-1.5 text-xs font-semibold font-mono-tabular transition-colors cursor-pointer ${
                        selectedLaps === l ? 'bg-gradient-to-r from-cyan-300 to-sky-200 text-[#081533]' : 'text-sky-100/80 hover:text-white'
                      }`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-medium text-slate-400">Difficulty</div>
                <div className="flex items-center gap-1 rounded-lg bg-white/5 p-1 border border-white/10">
                  {(['rookie', 'pro', 'ace'] as DifficultyId[]).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => onSelectDifficulty(d)}
                      className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        selectedDifficulty === d ? 'bg-gradient-to-r from-cyan-300 to-sky-200 text-[#081533]' : 'text-sky-100/80 hover:text-white'
                      }`}
                    >
                      {DIFFICULTY_CONFIG[d].label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onStartRace}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300 px-6 py-3.5 font-display text-lg font-black italic tracking-wide text-[#071533] shadow-[0_6px_22px_rgba(56,189,248,0.5)] transition-transform hover:scale-[1.01] cursor-pointer"
            >
              <Flag className="h-4 w-4" />
              <span>
                {selectedMode === 'multiplayer'
                  ? `Play Online · ${roomCode}`
                  : selectedMode === 'pursuit'
                    ? 'Start Pursuit'
                    : selectedMode === 'traffic'
                      ? 'Start Open Traffic'
                      : 'Start Race'}
              </span>
            </button>
          </div>
        )}

        {/* MAPS TAB */}
        {tab === 'maps' && (
          <div className="pointer-events-auto max-h-[52dvh] md:max-h-[calc(100dvh-195px)] space-y-2.5 overflow-y-auto pr-1">
            {TRACK_SPECS.map((t) => {
              const isSelected = t.id === selectedTrack;
              const best = bestRecords[t.id];
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onSelectTrack(t.id)}
                  className={`flex w-full items-center gap-3.5 rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-cyan-300 bg-[#16275c]/90 shadow-[0_0_16px_rgba(56,189,248,0.3)]'
                      : 'border-cyan-300/20 bg-[#101c44]/82 hover:border-cyan-300/50'
                  }`}
                >
                  <div className="relative h-16 w-24 shrink-0 overflow-hidden rounded-lg border border-cyan-300/35 bg-[#09122e] shadow-inner">
                    <img
                      src={`./assets/tracks/${t.id}.png`}
                      alt={t.name}
                      className="h-full w-full object-cover"
                      loading="eager"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#09122e]/70 via-transparent to-transparent" />
                    <svg viewBox="0 0 100 100" className="absolute bottom-1 right-1 h-7 w-7 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
                      <path
                        d={t.svgPath}
                        fill="none"
                        stroke={isSelected ? '#fde047' : '#e2e8f0'}
                        strokeWidth={9}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-display text-lg font-bold text-white truncate">{t.name}</span>
                      <span className="text-[11px] font-medium text-slate-400 whitespace-nowrap">{t.timeLabel}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400 line-clamp-2">{t.description}</p>
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-300 font-mono-tabular">
                      <span>{t.lengthLabel}</span>
                      <span className="text-slate-600">·</span>
                      <span>{t.cornersLabel}</span>
                      {best && (
                        <>
                          <span className="text-slate-600">·</span>
                          <span className="text-amber-300">Best {formatTime(best)}</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
            <button
              type="button"
              onClick={onStartRace}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300 px-6 py-3 font-display text-base font-black italic tracking-wide text-[#071533] shadow-[0_4px_18px_rgba(56,189,248,0.45)] transition-transform hover:scale-[1.01] cursor-pointer"
            >
              <Flag className="h-4 w-4" />
              <span>Race {activeTrack.name}</span>
            </button>
          </div>
        )}

        {/* GARAGE TAB */}
        {tab === 'garage' && (
          <div className="pointer-events-auto max-h-[52dvh] md:max-h-[calc(100dvh-195px)] space-y-3 overflow-y-auto pr-1 rounded-xl border border-cyan-300/30 bg-[#101c44]/82 p-3.5 sm:p-4">
            <div className="space-y-2">
              {CAR_SPECS.map((c) => {
                const isSelected = c.id === selectedCar;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectCar(c.id)}
                    className={`w-full rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-amber-400 bg-white/[0.06]'
                        : 'border-white/10 bg-transparent hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-baseline justify-between">
                      <span className="font-display text-base font-bold text-white">{c.name}</span>
                      <span className="text-[11px] text-slate-400">{c.category}</span>
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {([
                        ['Speed', c.stats.speed],
                        ['Accel', c.stats.accel],
                        ['Grip', c.stats.handling],
                        ['Nitro', c.stats.nitro],
                      ] as Array<[string, number]>).map(([label, val]) => (
                        <div key={label}>
                          <div className="flex justify-between text-[10px] text-slate-400">
                            <span>{label}</span>
                            <span className="font-mono-tabular text-slate-200">{val}</span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className="h-full rounded-full bg-amber-400"
                              style={{ width: `${val}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="h-px bg-white/10" />

            <div>
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="text-slate-400">Paint finish</span>
                <span className="font-medium text-white">{activePaint.name}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {PAINT_SWATCHES.map((sw) => (
                  <button
                    key={sw.id}
                    type="button"
                    aria-label={sw.name}
                    onClick={() => onSelectPaint(sw.id)}
                    className={`h-8 w-8 rounded-full border-2 transition-transform cursor-pointer ${
                      sw.id === selectedPaint ? 'scale-110 border-amber-400' : 'border-white/25 hover:scale-105'
                    }`}
                    style={{ backgroundColor: sw.hex }}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-slate-300">Chassis underglow</span>
              <button
                type="button"
                onClick={() => onToggleUnderglow(!underglow)}
                className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  underglow
                    ? 'bg-cyan-400 text-[#06101c]'
                    : 'border border-white/15 bg-white/5 text-slate-300 hover:text-white'
                }`}
              >
                {underglow ? 'On' : 'Off'}
              </button>
            </div>

            <div className="h-px bg-white/10" />

            {/* Paint Finish Type */}
            <div>
              <div className="mb-1.5 text-xs text-slate-400">Clear coat finish</div>
              <div className="grid grid-cols-4 gap-1 rounded-lg bg-white/5 p-1 border border-white/10">
                {(['gloss', 'metallic', 'matte', 'pearlescent'] as PaintFinish[]).map((fin) => (
                  <button
                    key={fin}
                    type="button"
                    onClick={() => onTuningChange({ ...tuning, finish: fin })}
                    className={`rounded-md py-1 text-[10px] font-semibold capitalize transition-colors cursor-pointer ${
                      tuning.finish === fin ? 'bg-amber-400 text-[#080b10]' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {fin === 'pearlescent' ? 'Pearl' : fin}
                  </button>
                ))}
              </div>
            </div>

            {/* Rims & Spoiler */}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <div className="mb-1 text-[11px] text-slate-400">Rims</div>
                <div className="flex gap-1 rounded-lg bg-white/5 p-1 border border-white/10">
                  {(['split', 'mesh', 'turbofan'] as RimStyle[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => onTuningChange({ ...tuning, rimStyle: r })}
                      className={`flex-1 rounded py-1 text-[10px] font-semibold capitalize cursor-pointer ${
                        tuning.rimStyle === r ? 'bg-white text-[#080b10]' : 'text-slate-300'
                      }`}
                    >
                      {r === 'turbofan' ? 'Aero' : r}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 text-[11px] text-slate-400">Spoiler</div>
                <div className="flex gap-1 rounded-lg bg-white/5 p-1 border border-white/10">
                  {(['gt', 'ducktail', 'none'] as SpoilerStyle[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onTuningChange({ ...tuning, spoilerStyle: s })}
                      className={`flex-1 rounded py-1 text-[10px] font-semibold capitalize cursor-pointer ${
                        tuning.spoilerStyle === s ? 'bg-white text-[#080b10]' : 'text-slate-300'
                      }`}
                    >
                      {s === 'ducktail' ? 'Lip' : s === 'gt' ? 'GT' : 'Off'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Stance Sliders */}
            <div className="space-y-2 rounded-lg border border-white/10 bg-black/25 p-2.5">
              <div className="flex items-center justify-between text-[11px] text-slate-300">
                <span>Ride height</span>
                <span className="font-mono-tabular text-amber-300">{Math.round(tuning.rideHeight * 100)} cm</span>
              </div>
              <input
                type="range"
                min={-0.07}
                max={0.05}
                step={0.01}
                value={tuning.rideHeight}
                onChange={(e) => onTuningChange({ ...tuning, rideHeight: parseFloat(e.target.value) })}
                className="w-full accent-amber-400"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Camber</span>
                    <span className="font-mono-tabular text-slate-200">-{tuning.camberDeg}°</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={1}
                    value={tuning.camberDeg}
                    onChange={(e) => onTuningChange({ ...tuning, camberDeg: parseInt(e.target.value, 10) })}
                    className="w-full accent-amber-400"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Offset</span>
                    <span className="font-mono-tabular text-slate-200">+{Math.round(tuning.wheelOffset * 1000)} mm</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.08}
                    step={0.01}
                    value={tuning.wheelOffset}
                    onChange={(e) => onTuningChange({ ...tuning, wheelOffset: parseFloat(e.target.value) })}
                    className="w-full accent-amber-400"
                  />
                </div>
              </div>
            </div>

            {/* Performance Upgrades */}
            <div>
              <div className="mb-1.5 text-xs text-slate-400">Performance upgrades (click to cycle)</div>
              <div className="grid grid-cols-4 gap-1.5">
                {([
                  ['engineLv', 'Engine'],
                  ['turboLv', 'Turbo'],
                  ['tiresLv', 'Tires'],
                  ['brakesLv', 'Brakes'],
                ] as Array<['engineLv' | 'turboLv' | 'tiresLv' | 'brakesLv', string]>).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onTuningChange({ ...tuning, [key]: (tuning[key] + 1) % 4 })}
                    className="rounded-md border border-white/12 bg-white/5 px-1.5 py-1.5 text-center hover:border-amber-400/60 cursor-pointer"
                  >
                    <div className="text-[10px] text-slate-400">{label}</div>
                    <div className="font-mono-tabular text-xs font-bold text-amber-300">Lv.{tuning[key]}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Custom 3D Rear License Plate */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-slate-400">License plate</span>
              <input
                type="text"
                maxLength={9}
                value={tuning.plateText}
                onChange={(e) => onTuningChange({ ...tuning, plateText: e.target.value.toUpperCase() })}
                placeholder="APEX 01"
                className="w-28 rounded-md border border-white/15 bg-black/45 px-2.5 py-1 text-center font-mono-tabular text-xs font-bold tracking-wider text-white focus:border-amber-400 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={onStartRace}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300 px-6 py-3 font-display text-base font-black italic tracking-wide text-[#071533] shadow-[0_4px_18px_rgba(56,189,248,0.45)] transition-transform hover:scale-[1.01] cursor-pointer"
            >
              <Flag className="h-4 w-4" />
              <span>Start Race</span>
            </button>
          </div>
        )}
      </div>

      {/* Bottom quiet controls reference (desktop/keyboard only) */}
      <div className="hidden md:flex relative z-10 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
        <span><strong className="text-white font-semibold">WASD / Arrows</strong> Drive</span>
        <span className="text-slate-600">·</span>
        <span><strong className="text-white font-semibold">Space / Shift</strong> Drift</span>
        <span className="text-slate-600">·</span>
        <span><strong className="text-white font-semibold">N / Shift</strong> Nitrous Boost</span>
        <span className="text-slate-600">·</span>
        <span><strong className="text-white font-semibold">C</strong> Camera</span>
        <span className="text-slate-600">·</span>
        <span><strong className="text-white font-semibold">R</strong> Reset</span>
      </div>
    </div>
  );
};
