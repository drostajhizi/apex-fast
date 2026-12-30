import raceLoadingHero from '../assets/images/race_loading_hero.jpg';
import modeSwitchShowcase from '../assets/images/mode_switch_showcase.jpg';

export type LoadingVariant = 'race' | 'mode';

interface LoadingScreenProps {
  variant: LoadingVariant;
  percent: number;
  label: string;
  title?: string;
}

export function LoadingScreen({ variant, percent, label, title }: LoadingScreenProps) {
  const bgSrc = variant === 'race' ? raceLoadingHero : modeSwitchShowcase;
  const clamped = Math.max(4, Math.min(100, Math.round(percent)));
  const heading = title ?? (variant === 'race' ? 'سباق السرعة القصوى' : 'جاري تجهيز الطور');

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex flex-col justify-end overflow-hidden bg-[#050812] text-slate-100 select-none"
    >
      {/* Full-bleed high-resolution key art */}
      <img
        src={bgSrc}
        alt=""
        decoding="async"
        className="absolute inset-0 h-full w-full object-cover object-center scale-[1.01]"
      />

      {/* Subtle cinematic vignette & lower readability scrim */}
      <div className="absolute inset-0 bg-gradient-to-t from-[#050812]/95 via-[#050812]/38 to-[#050812]/45" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#050812]/65 via-transparent to-[#050812]/35" />

      {/* Top brand signature */}
      <div className="absolute top-6 right-6 left-6 flex items-center justify-between">
        <p className="font-display text-xs font-bold tracking-[0.28em] text-amber-200/95 uppercase drop-shadow">
          APEX SPEEDSTORM
        </p>
        <span className="h-1.5 w-16 rounded-full bg-gradient-to-l from-amber-300 via-cyan-300 to-transparent opacity-85" />
      </div>

      {/* Bottom progress dock */}
      <div className="relative z-10 mx-auto w-full max-w-2xl px-6 pb-10 sm:pb-12">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-3xl font-black tracking-tight text-white drop-shadow-lg sm:text-4xl">
              {heading}
            </h1>
            <p className="mt-1 text-sm font-medium text-sky-100/90 drop-shadow">
              {label}
            </p>
          </div>
          <span className="font-display text-2xl font-black text-amber-300 tabular-nums drop-shadow sm:text-3xl">
            {clamped}%
          </span>
        </div>

        <div className="mt-4 h-3 w-full overflow-hidden rounded-full border border-white/20 bg-slate-950/75 p-0.5 backdrop-blur-sm">
          <div
            className="h-full rounded-full bg-gradient-to-l from-amber-300 via-cyan-300 to-sky-500 shadow-[0_0_16px_rgba(56,189,248,0.6)] transition-[width] duration-200 ease-out"
            style={{ width: `${clamped}%` }}
          />
        </div>
      </div>
    </div>
  );
}
