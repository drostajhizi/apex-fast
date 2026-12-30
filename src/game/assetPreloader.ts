import { preloadHttpsSupercarAssets } from './carGltfLoader';

export interface PreloadProgress {
  percent: number;   // 0..100
  label: string;     // Clean player-facing Arabic status label
  usingHttpsCars: boolean;
}

const TRACK_IDS = ['alpine', 'coastal', 'canyon', 'midnight'] as const;

const PRELOAD_IMAGES = [
  ...TRACK_IDS.map((id) => `./assets/tracks/${id}.png`),
  ...TRACK_IDS.map((id) => `./assets/textures/road_${id}.png`),
  ...TRACK_IDS.map((id) => `./assets/textures/road_${id}_normal.png`),
  ...TRACK_IDS.map((id) => `./assets/textures/terrain_${id}.png`),
];

function preloadImage(src: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    const img = new Image();
    img.decoding = 'async';
    img.onload = finish;
    img.onerror = finish;
    img.src = src;
  });
}

/**
 * Staged preloader guaranteeing the game loads all track textures, previews,
 * and HTTPS high-detail supercar models in well under 10 seconds with a hard
 * deadline fallback so it never hangs on slow networks or restricted hosts.
 */
export async function preloadAllGameAssets(
  onProgress: (info: PreloadProgress) => void,
  hardTimeoutMs = 7500,
): Promise<{ usingHttpsCars: boolean }> {
  const startMs = performance.now();
  const totalItems = PRELOAD_IMAGES.length + 1;
  let completed = 0;
  let usingHttpsCars = false;

  const emit = (label: string, floorPct = 0) => {
    const rawPct = Math.round((completed / totalItems) * 68);
    onProgress({
      percent: Math.max(floorPct, Math.min(72, rawPct)),
      label,
      usingHttpsCars,
    });
  };

  emit('جاري تحميل السيارات ثلاثية الأبعاد...', 8);

  const carPromise = preloadHttpsSupercarAssets(Math.min(6200, hardTimeoutMs - 1000)).then((ok) => {
    usingHttpsCars = ok;
    completed += 1;
    emit(ok ? 'تم تجهيز مجسمات السيارات الفائقة' : 'جاري تجهيز السيارات السريعة...', 22);
  });

  const imgPromises = PRELOAD_IMAGES.map((src) =>
    preloadImage(src, Math.max(1500, hardTimeoutMs - 800)).then(() => {
      completed += 1;
      emit('جاري تحميل خامات الحلبات والطرق...', 12);
    }),
  );

  // Race all downloads against the strict <10s hard deadline
  await Promise.race([
    Promise.all([carPromise, ...imgPromises]),
    new Promise<void>((resolve) => {
      const remaining = Math.max(500, hardTimeoutMs - (performance.now() - startMs));
      window.setTimeout(resolve, remaining);
    }),
  ]);

  onProgress({
    percent: 76,
    label: 'جاري بناء الحلبة والإضاءة...',
    usingHttpsCars,
  });

  return { usingHttpsCars };
}
