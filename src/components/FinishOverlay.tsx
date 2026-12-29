import React from 'react';
import { HudSnapshot } from '../game/types';
import { formatTime } from '../game/engine';
import { Coins, Flame, Gift, RotateCcw, Sparkles, Trophy } from 'lucide-react';

interface FinishOverlayProps {
  hud: HudSnapshot;
  trackName: string;
  rewardCoins: number;
  rewardXp: number;
  pokiAvailable: boolean;
  bonusClaimed: boolean;
  onClaimDoubleBonus: () => void;
  onRaceAgain: () => void;
  onBackToMenu: () => void;
}

export const FinishOverlay: React.FC<FinishOverlayProps> = ({
  hud,
  trackName,
  rewardCoins,
  rewardXp,
  pokiAvailable,
  bonusClaimed,
  onClaimDoubleBonus,
  onRaceAgain,
  onBackToMenu,
}) => {
  const isTraffic = hud.gameMode === 'traffic';
  const playerPlace = hud.position;
  const ordinal =
    playerPlace === 1 ? '1st' : playerPlace === 2 ? '2nd' : playerPlace === 3 ? '3rd' : `${playerPlace}th`;

  return (
    <div className="safe-area-hud pointer-events-auto fixed inset-0 z-30 flex items-center justify-center bg-[#07112e]/84 p-3 sm:p-4">
      <div className="w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-2xl border border-cyan-300/40 bg-[#101c44]/95 p-4 sm:p-6 md:p-7 shadow-[0_0_40px_rgba(56,189,248,0.3)]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-semibold text-cyan-300">
              {trackName} · {isTraffic ? 'Traffic Run Complete' : 'Race Complete'}
            </div>
            <h2 className="mt-1 font-display text-3xl sm:text-4xl font-black italic text-white leading-none">
              {isTraffic ? `${(hud.trafficScore ?? 0).toLocaleString()} PTS` : `${ordinal} Place`}
            </h2>
            {hud.isNewBestLap && !isTraffic && (
              <div className="mt-1.5 text-xs font-semibold text-emerald-300">
                New Track Best Lap!
              </div>
            )}
          </div>
          <div className="flex h-11 w-11 sm:h-12 sm:w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-yellow-300/30 to-cyan-400/20 border border-yellow-300/60 text-yellow-300">
            <Trophy className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
        </div>

        {/* Earned Rewards Banner */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-yellow-300/40 bg-gradient-to-r from-[#1a2e68] to-[#26235c] px-3.5 py-2.5">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 font-mono-tabular text-sm font-black text-yellow-300">
              <Coins className="h-4 w-4" />
              +{bonusClaimed ? rewardCoins * 2 : rewardCoins}
            </span>
            <span className="flex items-center gap-1 font-mono-tabular text-sm font-bold text-cyan-300">
              <Sparkles className="h-4 w-4" />
              +{rewardXp} XP
            </span>
          </div>
          <button
            type="button"
            disabled={bonusClaimed}
            onClick={onClaimDoubleBonus}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-black cursor-pointer transition-transform active:scale-95 ${
              bonusClaimed
                ? 'bg-emerald-400/25 text-emerald-200 cursor-default'
                : 'bg-gradient-to-r from-yellow-300 to-amber-400 text-[#071533] shadow-[0_0_12px_rgba(253,224,71,0.5)]'
            }`}
          >
            <Gift className="h-3.5 w-3.5" />
            {bonusClaimed ? '2× Claimed!' : pokiAvailable ? 'Watch Ad · 2×' : 'Bonus 2×'}
          </button>
        </div>

        {/* Summary metrics */}
        <div className="mt-4 grid grid-cols-4 gap-2 border-y border-white/12 py-3 text-center">
          <div>
            <div className="text-[10px] text-sky-200/75">Time</div>
            <div className="mt-0.5 font-mono-tabular text-xs sm:text-sm font-bold text-white">
              {formatTime(hud.raceTime)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-sky-200/75">Top Speed</div>
            <div className="mt-0.5 font-mono-tabular text-xs sm:text-sm font-bold text-white">
              {hud.topSpeedReached}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-sky-200/75 flex items-center justify-center gap-0.5">
              <Flame className="h-3 w-3 text-rose-400" /> KO
            </div>
            <div className="mt-0.5 font-mono-tabular text-xs sm:text-sm font-bold text-rose-300">
              {hud.kills ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-sky-200/75">Drift</div>
            <div className="mt-0.5 font-mono-tabular text-xs sm:text-sm font-bold text-yellow-300">
              {hud.totalDriftPoints}
            </div>
          </div>
        </div>

        {/* Standings table */}
        {!isTraffic && (
          <div className="mt-3 sm:mt-4 space-y-1.5">
            {hud.finishResults.map((res) => (
              <div
                key={res.id}
                className={`flex items-center justify-between rounded-lg px-2.5 sm:px-3 py-2 text-xs sm:text-sm ${
                  res.isPlayer
                    ? 'bg-cyan-400/20 border border-cyan-300/50'
                    : 'bg-white/[0.04]'
                }`}
              >
                <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                  <span className="font-display text-sm sm:text-base font-bold text-sky-200 w-4 sm:w-5 text-center">
                    {res.position}
                  </span>
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: res.color }}
                  />
                  <div className="min-w-0">
                    <div className={`font-semibold truncate ${res.isPlayer ? 'text-white' : 'text-sky-100'}`}>
                      {res.name}
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-sky-200/70 truncate">{res.carName}</div>
                  </div>
                </div>
                <div className="text-right font-mono-tabular shrink-0 pl-2">
                  <div className="text-xs font-semibold text-white">{formatTime(res.finishTime)}</div>
                  <div className="text-[10px] text-sky-200/70">Best {formatTime(res.bestLap)}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Actions */}
        <div className="mt-5 sm:mt-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={onRaceAgain}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-300 to-yellow-300 px-5 py-3 font-display text-base font-black italic text-[#071533] shadow-[0_4px_16px_rgba(56,189,248,0.45)] cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            Race Again
          </button>
          <button
            type="button"
            onClick={onBackToMenu}
            className="flex-1 rounded-xl border border-cyan-300/35 bg-[#16275c] px-5 py-3 text-sm font-bold text-white transition-colors hover:border-yellow-300 cursor-pointer"
          >
            Maps & Garage
          </button>
        </div>
      </div>
    </div>
  );
};
