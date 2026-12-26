// Storage / Smart Cache preferences (plan §4). Standalone module.
export interface StorageSettings {
  smartCacheEnabled: boolean;
  /** Automatic-cache allowance in bytes. Default 5 GB. */
  cacheLimitBytes: number;
  /** Automatic caching only over unmetered Wi-Fi. */
  wifiOnly: boolean;
  /** Never let automatic caching push free space below this. Default 2 GB. */
  minFreeBytes: number;
  autoCleanup: boolean;
  /** Manual downloads are never evicted by the automatic cache. */
  protectManualDownloads: boolean;
  preventDuplicates: boolean;
  batterySaverAware: boolean;
}

export const GB = 1024 * 1024 * 1024;

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = {
  smartCacheEnabled: true,
  cacheLimitBytes: 5 * GB,
  wifiOnly: true,
  minFreeBytes: 2 * GB,
  autoCleanup: true,
  protectManualDownloads: true,
  preventDuplicates: true,
  batterySaverAware: true,
};

export const STORAGE_SETTINGS_KEY = 'spotitube-storage-settings-v1';

export function loadStorageSettings(): StorageSettings {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_STORAGE_SETTINGS;
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return DEFAULT_STORAGE_SETTINGS;
    return { ...DEFAULT_STORAGE_SETTINGS, ...(JSON.parse(raw) as Partial<StorageSettings>) };
  } catch { return DEFAULT_STORAGE_SETTINGS; }
}

export function saveStorageSettings(settings: StorageSettings): void {
  try { localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings)); } catch { /* keep playing */ }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
