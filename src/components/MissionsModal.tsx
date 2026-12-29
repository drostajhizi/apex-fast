import React from 'react';
import { Award, CheckCircle2, Coins, Flame, Shield, Siren, Star, Target, Trophy, X, Zap, Car } from 'lucide-react';
import {
  getMissionValue,
  getRankLabel,
  MISSIONS,
  PlayerProgression,
  TROPHIES,
  TrophyDef,
  xpForNextLevel,
} from '../game/progression';

interface MissionsModalProps {
  progression: PlayerProgression;
  onClaimMission: (id: string) => void;
  onClose: () => void;
}

function renderTrophyIcon(icon: TrophyDef['icon'], color: string) {
  const cls = 'h-5 w-5';
  const style = { color };
  switch (icon) {
    case 'trophy': return <Trophy className={cls} style={style} />;
    case 'zap': return <Zap className={cls} style={style} />;
    case 'flame': return <Flame className={cls} style={style} />;
    case 'shield': return <Shield className={cls} style={style} />;
    case 'siren': return <Siren className={cls} style={style} />;
    case 'car': return <Car className={cls} style={style} />;
    case 'star': return <Star className={cls} style={style} />;
    case 'target': return <Target className={cls} style={style} />;
  }
}

export const MissionsModal: React.FC<MissionsModalProps> = ({
  progression,
  onClaimMission,
  onClose,
}) => {
  const needed = xpForNextLevel(progression.level);
  const xpPct = Math.min(100, Math.round((progression.xp / needed) * 100));

  return (
    <div className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-[#07112e]/86 p-4">
      <div className="w-full max-w-2xl max-h-[86dvh] overflow-y-auto rounded-2xl border border-cyan-300/40 bg-[#101c44]/95 p-5 sm:p-6 shadow-[0_0_40px_rgba(56,189,248,0.3)]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-black italic text-white flex items-center gap-2">
              <Award className="h-6 w-6 text-yellow-300" />
              <span>Driver Hub · المهام والإنجازات</span>
            </h2>
            <p className="mt-1 text-xs text-sky-200/80">
              Level {progression.level} · {getRankLabel(progression.level)} · {progression.totalWins} Wins · {progression.totalTakedowns} KO
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-cyan-300/30 bg-[#16275c] text-white hover:border-yellow-300 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Wallet & XP Bar */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-xl border border-yellow-300/35 bg-[#16275c]/80 p-3 flex items-center justify-between">
            <span className="text-xs font-semibold text-sky-100">Gold Wallet · الرصيد</span>
            <span className="flex items-center gap-1.5 font-mono-tabular text-lg font-black text-yellow-300">
              <Coins className="h-4 w-4" />
              {progression.coins.toLocaleString()}
            </span>
          </div>
          <div className="rounded-xl border border-cyan-300/35 bg-[#16275c]/80 p-3">
            <div className="flex justify-between text-[11px] font-semibold">
              <span className="text-cyan-200">Lv.{progression.level} XP</span>
              <span className="font-mono-tabular text-white">{progression.xp} / {needed}</span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300"
                style={{ width: `${xpPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Missions List */}
        <div className="mt-5">
          <h3 className="font-display text-sm font-bold tracking-wider text-yellow-300 uppercase mb-2.5">
            Daily Missions · المهام اليومية
          </h3>
          <div className="space-y-2">
            {MISSIONS.map((m) => {
              const cur = getMissionValue(progression, m.metric);
              const pct = Math.min(100, Math.round((cur / m.target) * 100));
              const done = cur >= m.target;
              const claimed = progression.claimedMissions.includes(m.id);
              return (
                <div
                  key={m.id}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 ${
                    claimed
                      ? 'border-emerald-400/25 bg-emerald-950/20 opacity-75'
                      : done
                        ? 'border-yellow-300/70 bg-[#1a2e68]'
                        : 'border-cyan-300/20 bg-[#13224e]/85'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-display text-sm font-bold text-white truncate">{m.titleAr}</span>
                      <span className="text-[11px] text-sky-200/75 hidden sm:inline">· {m.title}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-yellow-300"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="font-mono-tabular text-[10px] font-bold text-sky-100 shrink-0">
                        {Math.min(cur, m.target)}/{m.target}
                      </span>
                    </div>
                  </div>

                  {claimed ? (
                    <span className="flex items-center gap-1 text-xs font-bold text-emerald-300 shrink-0">
                      <CheckCircle2 className="h-4 w-4" /> Done
                    </span>
                  ) : done ? (
                    <button
                      type="button"
                      onClick={() => onClaimMission(m.id)}
                      className="rounded-lg bg-gradient-to-r from-yellow-300 to-amber-400 px-3 py-1.5 text-xs font-black text-[#071533] shadow-[0_0_12px_rgba(253,224,71,0.5)] cursor-pointer shrink-0"
                    >
                      Claim +{m.rewardCoins}
                    </button>
                  ) : (
                    <span className="font-mono-tabular text-[11px] font-bold text-yellow-300/85 shrink-0">
                      +{m.rewardCoins} ●
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Trophies Grid */}
        <div className="mt-6">
          <h3 className="font-display text-sm font-bold tracking-wider text-cyan-300 uppercase mb-2.5">
            Trophies · الإنجازات ({progression.unlockedTrophies.length}/{TROPHIES.length})
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {TROPHIES.map((t) => {
              const unlocked = progression.unlockedTrophies.includes(t.id);
              return (
                <div
                  key={t.id}
                  className={`rounded-xl border p-2.5 text-center transition-opacity ${
                    unlocked
                      ? 'border-cyan-300/50 bg-[#162a64]'
                      : 'border-white/10 bg-[#0c1636]/70 opacity-45'
                  }`}
                >
                  <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-white/10">
                    {renderTrophyIcon(t.icon, unlocked ? t.color : '#94a3b8')}
                  </div>
                  <div className="mt-1.5 font-display text-xs font-bold text-white leading-tight">{t.titleAr}</div>
                  <div className="mt-0.5 text-[10px] text-sky-200/75 leading-tight">{t.desc}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
