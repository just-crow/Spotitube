// Playback + storage preferences. Deliberately standalone (no runtime
// imports) so node tests can load it after type stripping.
export type AudioQuality = 'highest';

export interface PlaybackSettings {
  audioQuality: AudioQuality;
  adaptiveBuffering: boolean;
  adaptivePreparation: boolean;
  reduceMobileData: boolean;
  batterySaverAware: boolean;
  preferLocal: boolean;
}

export const DEFAULT_PLAYBACK_SETTINGS: PlaybackSettings = {
  // The highest supported quality is always preserved; adaptive buffering
  // prefers a longer recovery pause over repeated short interruptions
  // instead of silently downshifting the audio.
  audioQuality: 'highest',
  adaptiveBuffering: true,
  adaptivePreparation: true,
  reduceMobileData: true,
  batterySaverAware: true,
  preferLocal: true,
};

export const PLAYBACK_SETTINGS_KEY = 'spotitube-playback-settings-v1';
export const STORAGE_SETTINGS_KEY = 'spotitube-storage-settings-v1';

function readStored<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
  } catch { return fallback; }
}

export function loadPlaybackSettings(): PlaybackSettings {
  return readStored<PlaybackSettings>(PLAYBACK_SETTINGS_KEY, DEFAULT_PLAYBACK_SETTINGS);
}

export function savePlaybackSettings(settings: PlaybackSettings): void {
  try { localStorage.setItem(PLAYBACK_SETTINGS_KEY, JSON.stringify(settings)); } catch { /* keep playing */ }
}
