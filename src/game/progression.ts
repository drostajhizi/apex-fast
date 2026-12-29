// Persistent driver progression, wallet coins, daily missions, and trophy achievements.

export interface MissionDef {
  id: string;
  title: string;
  titleAr: string;
  target: number;
  rewardCoins: number;
  rewardXp: number;
  metric: 'takedowns' | 'nearmiss' | 'coins' | 'drift' | 'wins' | 'races';
}

export interface TrophyDef {
  id: string;
  title: string;
  titleAr: string;
  desc: string;
  icon: 'trophy' | 'zap' | 'flame' | 'shield' | 'siren' | 'car' | 'star' | 'target';
  color: string;
}

export interface PlayerProgression {
  coins: number;
  xp: number;
  level: number;
  totalRaces: number;
  totalWins: number;
  totalTakedowns: number;
  totalNearMisses: number;
  totalDriftPoints: number;
  totalCoinsEarned: number;
  bestTrafficScore: number;
  claimedMissions: string[];
  unlockedTrophies: string[];
}

export const MISSIONS: MissionDef[] = [
  { id: 'm_races_1', title: 'Warmup Lap', titleAr: 'أكمل أول سباق', target: 1, rewardCoins: 150, rewardXp: 120, metric: 'races' },
  { id: 'm_ko_3', title: 'Road Crusher', titleAr: 'دمّر 3 سيارات', target: 3, rewardCoins: 300, rewardXp: 240, metric: 'takedowns' },
  { id: 'm_nm_5', title: 'Razor Weave', titleAr: '5 تجاوزات قريبة', target: 5, rewardCoins: 280, rewardXp: 220, metric: 'nearmiss' },
  { id: 'm_coins_15', title: 'Gold Rush', titleAr: 'اجمع 15 عملة', target: 15, rewardCoins: 250, rewardXp: 200, metric: 'coins' },
  { id: 'm_drift_2000', title: 'Drift Legend', titleAr: '2000 نقطة تفحيط', target: 2000, rewardCoins: 350, rewardXp: 280, metric: 'drift' },
  { id: 'm_win_1', title: 'Crown Winner', titleAr: 'فز بالمركز الأول', target: 1, rewardCoins: 500, rewardXp: 400, metric: 'wins' },
  { id: 'm_ko_10', title: 'Asphalt Breaker', titleAr: 'دمّر 10 سيارات', target: 10, rewardCoins: 750, rewardXp: 600, metric: 'takedowns' },
  { id: 'm_nm_20', title: 'Highway Ghost', titleAr: '20 تجاوزاً قريباً', target: 20, rewardCoins: 800, rewardXp: 650, metric: 'nearmiss' },
];

export const TROPHIES: TrophyDef[] = [
  { id: 't_first_race', title: 'First Finish', titleAr: 'أول خط نهاية', desc: 'Complete any race or run', icon: 'trophy', color: '#fde047' },
  { id: 't_win', title: 'Champion', titleAr: 'البطل الذهبي', desc: 'Finish 1st place in a race', icon: 'star', color: '#fbbf24' },
  { id: 't_ko_5', title: 'Wrecking Ball', titleAr: 'محطم الطرق', desc: 'Score 5 total Takedowns', icon: 'flame', color: '#fb7185' },
  { id: 't_ko_15', title: 'Apex Predator', titleAr: 'المفترس الأعلى', desc: 'Score 15 total Takedowns', icon: 'target', color: '#f43f5e' },
  { id: 't_nm_10', title: 'Traffic Ninja', titleAr: 'نينجا الزحمة', desc: 'Pull off 10 Near-Misses', icon: 'car', color: '#38bdf8' },
  { id: 't_drift_5k', title: 'Slide Master', titleAr: 'ملك التفحيط', desc: 'Bank 5,000 drift points', icon: 'zap', color: '#c084fc' },
  { id: 't_rich', title: 'Coin Baron', titleAr: 'جامع الثروة', desc: 'Earn 1,000 lifetime coins', icon: 'shield', color: '#34d399' },
  { id: 't_legend', title: 'Speedstorm Icon', titleAr: 'أسطورة السرعة', desc: 'Reach Driver Level 5', icon: 'siren', color: '#f472b6' },
];

const STORAGE_KEY = 'apex_speedstorm_progression_v1';

export const DEFAULT_PROGRESSION: PlayerProgression = {
  coins: 250,
  xp: 0,
  level: 1,
  totalRaces: 0,
  totalWins: 0,
  totalTakedowns: 0,
  totalNearMisses: 0,
  totalDriftPoints: 0,
  totalCoinsEarned: 250,
  bestTrafficScore: 0,
  claimedMissions: [],
  unlockedTrophies: [],
};

export function xpForNextLevel(level: number): number {
  return 300 + (level - 1) * 180;
}

export function getRankLabel(level: number): string {
  if (level >= 20) return 'Speedstorm Legend';
  if (level >= 12) return 'Turbo Icon';
  if (level >= 7) return 'Apex Pro';
  if (level >= 4) return 'Drift Ace';
  if (level >= 2) return 'Street Star';
  return 'Rookie Racer';
}

export function loadProgression(): PlayerProgression {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROGRESSION };
    const parsed = JSON.parse(raw) as Partial<PlayerProgression>;
    return {
      ...DEFAULT_PROGRESSION,
      ...parsed,
      claimedMissions: Array.isArray(parsed.claimedMissions) ? parsed.claimedMissions : [],
      unlockedTrophies: Array.isArray(parsed.unlockedTrophies) ? parsed.unlockedTrophies : [],
    };
  } catch {
    return { ...DEFAULT_PROGRESSION };
  }
}

export function saveProgression(prog: PlayerProgression): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prog));
  } catch {
    // ignore storage errors
  }
}

export function getMissionValue(prog: PlayerProgression, metric: MissionDef['metric']): number {
  switch (metric) {
    case 'races': return prog.totalRaces;
    case 'wins': return prog.totalWins;
    case 'takedowns': return prog.totalTakedowns;
    case 'nearmiss': return prog.totalNearMisses;
    case 'coins': return prog.totalCoinsEarned;
    case 'drift': return prog.totalDriftPoints;
  }
}

export function addXp(prog: PlayerProgression, amount: number): PlayerProgression {
  let xp = prog.xp + Math.max(0, Math.round(amount));
  let level = prog.level;
  while (xp >= xpForNextLevel(level)) {
    xp -= xpForNextLevel(level);
    level += 1;
  }
  return { ...prog, xp, level };
}

export function evaluateTrophies(prog: PlayerProgression): PlayerProgression {
  const unlocked = new Set(prog.unlockedTrophies);
  if (prog.totalRaces >= 1) unlocked.add('t_first_race');
  if (prog.totalWins >= 1) unlocked.add('t_win');
  if (prog.totalTakedowns >= 5) unlocked.add('t_ko_5');
  if (prog.totalTakedowns >= 15) unlocked.add('t_ko_15');
  if (prog.totalNearMisses >= 10) unlocked.add('t_nm_10');
  if (prog.totalDriftPoints >= 5000) unlocked.add('t_drift_5k');
  if (prog.totalCoinsEarned >= 1000) unlocked.add('t_rich');
  if (prog.level >= 5) unlocked.add('t_legend');
  return { ...prog, unlockedTrophies: Array.from(unlocked) };
}

export function recordRaceResult(
  prev: PlayerProgression,
  run: {
    won: boolean;
    takedowns: number;
    nearMisses: number;
    coinsCollected: number;
    driftPoints: number;
    trafficScore: number;
  }
): { next: PlayerProgression; rewardCoins: number; rewardXp: number } {
  const baseCoins = run.won ? 220 : 100;
  const rewardCoins = baseCoins + run.coinsCollected * 10 + run.takedowns * 35 + run.nearMisses * 20 + Math.floor(run.driftPoints * 0.05);
  const rewardXp = (run.won ? 240 : 120) + run.takedowns * 45 + run.nearMisses * 25 + Math.floor(run.driftPoints * 0.08);
  let next: PlayerProgression = {
    ...prev,
    coins: prev.coins + rewardCoins,
    totalRaces: prev.totalRaces + 1,
    totalWins: prev.totalWins + (run.won ? 1 : 0),
    totalTakedowns: prev.totalTakedowns + run.takedowns,
    totalNearMisses: prev.totalNearMisses + run.nearMisses,
    totalDriftPoints: prev.totalDriftPoints + run.driftPoints,
    totalCoinsEarned: prev.totalCoinsEarned + rewardCoins,
    bestTrafficScore: Math.max(prev.bestTrafficScore, run.trafficScore),
  };
  next = addXp(next, rewardXp);
  next = evaluateTrophies(next);
  saveProgression(next);
  return { next, rewardCoins, rewardXp };
}

export function claimMissionReward(prev: PlayerProgression, missionId: string): PlayerProgression {
  const m = MISSIONS.find((x) => x.id === missionId);
  if (!m || prev.claimedMissions.includes(missionId)) return prev;
  if (getMissionValue(prev, m.metric) < m.target) return prev;
  let next: PlayerProgression = {
    ...prev,
    coins: prev.coins + m.rewardCoins,
    totalCoinsEarned: prev.totalCoinsEarned + m.rewardCoins,
    claimedMissions: [...prev.claimedMissions, missionId],
  };
  next = addXp(next, m.rewardXp);
  next = evaluateTrophies(next);
  saveProgression(next);
  return next;
}
