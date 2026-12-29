// Safe Poki SDK v2 lifecycle adapter for web/Poki publishing.
// Works cleanly both inside Poki's iframe (window.PokiSDK present) and standalone.

interface PokiSDKGlobal {
  init: () => Promise<void>;
  gameLoadingFinished: () => void;
  gameplayStart: () => void;
  gameplayStop: () => void;
  happyTime: (intensity?: number) => void;
  commercialBreak: () => Promise<void>;
  rewardedBreak: (opts?: { size?: 'small' | 'medium' | 'large' }) => Promise<boolean>;
  setDebug?: (debug: boolean) => void;
}

declare global {
  interface Window {
    PokiSDK?: PokiSDKGlobal;
  }
}

const POKI_SDK_URL = 'https://game-cdn.poki.com/scripts/v2/poki-sdk.js';
const POKI_HOST_RE = /(^|\.)poki(-gdn|-user-content)?\.(com|io|dev)$/i;

function isHostnamePoki(rawUrlOrHost: string): boolean {
  try {
    const host = rawUrlOrHost.includes('://') ? new URL(rawUrlOrHost).hostname : rawUrlOrHost;
    return POKI_HOST_RE.test(host);
  } catch {
    return false;
  }
}

function isPokiEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  if (isHostnamePoki(window.location.hostname)) return true;
  if (typeof document !== 'undefined' && document.referrer && isHostnamePoki(document.referrer)) {
    return true;
  }
  try {
    const origins = window.location.ancestorOrigins;
    if (origins) {
      for (let i = 0; i < origins.length; i++) {
        if (isHostnamePoki(origins[i])) return true;
      }
    }
  } catch {
    // ignore cross-origin access errors
  }
  return false;
}

function loadPokiScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve(false);
  if (window.PokiSDK) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${POKI_SDK_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.PokiSDK)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = POKI_SDK_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.PokiSDK));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

class PokiBridge {
  private initialized = false;
  private available = false;
  private gameplayActive = false;

  public async init(): Promise<boolean> {
    if (this.initialized) return this.available;
    this.initialized = true;
    if (typeof window === 'undefined') {
      this.available = false;
      return false;
    }
    if (!window.PokiSDK && !isPokiEnvironment()) {
      this.available = false;
      return false;
    }
    if (!window.PokiSDK) {
      const loaded = await loadPokiScript();
      if (!loaded) {
        this.available = false;
        return false;
      }
    }
    const sdk = window.PokiSDK;
    if (!sdk) {
      this.available = false;
      return false;
    }
    try {
      await sdk.init();
      this.available = true;
      sdk.gameLoadingFinished();
    } catch {
      this.available = false;
    }
    return this.available;
  }

  public isAvailable(): boolean {
    return this.available && typeof window !== 'undefined' && Boolean(window.PokiSDK);
  }

  public gameLoadingFinished(): void {
    if (this.isAvailable()) {
      window.PokiSDK?.gameLoadingFinished();
    }
  }

  public gameplayStart(): void {
    if (this.gameplayActive) return;
    this.gameplayActive = true;
    if (this.isAvailable()) {
      window.PokiSDK?.gameplayStart();
    }
  }

  public gameplayStop(): void {
    if (!this.gameplayActive) return;
    this.gameplayActive = false;
    if (this.isAvailable()) {
      window.PokiSDK?.gameplayStop();
    }
  }

  public happyTime(intensity = 0.8): void {
    if (this.isAvailable()) {
      window.PokiSDK?.happyTime(Math.max(0.1, Math.min(1, intensity)));
    }
  }

  public async commercialBreak(onPauseAudio?: (muted: boolean) => void): Promise<void> {
    if (!this.isAvailable()) return;
    onPauseAudio?.(true);
    this.gameplayStop();
    try {
      await window.PokiSDK?.commercialBreak();
    } catch {
      // ignore adblock errors gracefully
    } finally {
      onPauseAudio?.(false);
    }
  }

  public async rewardedBreak(onPauseAudio?: (muted: boolean) => void): Promise<boolean> {
    if (!this.isAvailable()) return false;
    onPauseAudio?.(true);
    this.gameplayStop();
    try {
      const success = await window.PokiSDK?.rewardedBreak({ size: 'small' });
      return Boolean(success);
    } catch {
      return false;
    } finally {
      onPauseAudio?.(false);
    }
  }
}

export const poki = new PokiBridge();
