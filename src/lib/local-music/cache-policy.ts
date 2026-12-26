// Smart Cache policy (plan §4): retention scoring from listening activity
// and safe eviction planning. Only automatic copies are ever evicted;
// manual downloads are protected by construction.
import type { StorageSettings } from './storage-settings';

export interface ListenStats {
  plays?: number;
  seconds?: number;
  skips?: number;
  lastPlayedAt?: number;
  liked?: boolean;
  inPlaylist?: boolean;
  favoritePlaylist?: boolean;
}

export interface CacheEntry {
  id: string;
  sizeBytes: number;
  /** User-requested download. Never auto-evicted when protectManual is on. */
  manual?: boolean;
  /** Owned by the automatic cache (eligible for eviction). */
  automatic?: boolean;
  stats?: ListenStats;
}

const DAY = 86400000;

/** Higher = keep. Frequently/recently played and liked recordings win. */
export function retentionScore(stats: ListenStats | undefined, now = Date.now()): number {
  if (!stats) return 0;
  let score = 0;
  score += 2 * Math.log1p(stats.plays ?? 0);
  score += Math.log1p((stats.seconds ?? 0) / 120);
  score -= (stats.skips ?? 0) * 1.5;
  if (stats.liked) score += 8;
  if (stats.inPlaylist) score += 6;
  if (stats.favoritePlaylist) score += 4;
  if (stats.lastPlayedAt) {
    const ageDays = (now - stats.lastPlayedAt) / DAY;
    score += ageDays < 7 ? 3 : ageDays < 30 ? 1.5 : ageDays < 90 ? 0.5 : 0;
  }
  return score;
}

export interface EvictionPlan {
  evictIds: string[];
  projectedUsedBytes: number;
  projectedFreeBytes: number | null;
}

export function planEvictions(
  entries: CacheEntry[],
  settings: Pick<StorageSettings, 'cacheLimitBytes' | 'minFreeBytes' | 'autoCleanup' | 'protectManualDownloads'>,
  opts: { freeBytes?: number; now?: number } = {},
): EvictionPlan {
  // The allowance applies to automatic copies only; manual downloads are
  // protected and do not count against the Smart Cache limit.
  const used = entries.filter(e => !e.manual).reduce((sum, e) => sum + Math.max(0, e.sizeBytes || 0), 0);
  const free = opts.freeBytes;
  const overLimit = used > settings.cacheLimitBytes;
  const underFreeFloor = free !== undefined && settings.minFreeBytes > 0 && free < settings.minFreeBytes;
  if (!settings.autoCleanup || (!overLimit && !underFreeFloor)) {
    return { evictIds: [], projectedUsedBytes: used, projectedFreeBytes: free ?? null };
  }
  const now = opts.now ?? Date.now();
  const evictable = entries
    .filter((e) => e.automatic !== false && !(settings.protectManualDownloads && e.manual))
    .sort((a, b) => retentionScore(a.stats, now) - retentionScore(b.stats, now));
  const evictIds: string[] = [];
  let projectedUsed = used;
  let projectedFree = free ?? null;
  for (const entry of evictable) {
    const stillOver = projectedUsed > settings.cacheLimitBytes;
    const stillUnder = projectedFree !== null && projectedFree < settings.minFreeBytes;
    if (!stillOver && !stillUnder) break;
    evictIds.push(entry.id);
    projectedUsed -= entry.sizeBytes || 0;
    if (projectedFree !== null) projectedFree += entry.sizeBytes || 0;
  }
  return { evictIds, projectedUsedBytes: Math.max(0, projectedUsed), projectedFreeBytes: projectedFree };
}

export interface AutoCacheContext {
  /** The source authorizes offline storage (personal/local recordings do). */
  sourceAuthorized: boolean;
  onWifi: boolean;
  metered?: boolean;
  batterySaver?: boolean;
  freeBytes?: number;
  /** Size of the candidate copy, when known. */
  sizeBytes?: number;
  alreadyCached?: boolean;
  /** Used by the automatic cache so far. */
  cacheUsedBytes?: number;
}

export function autoCacheEligibility(
  ctx: AutoCacheContext,
  settings: StorageSettings,
): { eligible: boolean; reason: string } {
  if (!settings.smartCacheEnabled) return { eligible: false, reason: 'Smart Cache is off' };
  if (!ctx.sourceAuthorized) return { eligible: false, reason: 'Source does not authorize offline storage' };
  if (settings.preventDuplicates && ctx.alreadyCached) return { eligible: false, reason: 'Already cached' };
  if (settings.wifiOnly && !ctx.onWifi) return { eligible: false, reason: 'Wi-Fi only' };
  if (ctx.metered && settings.wifiOnly) return { eligible: false, reason: 'Metered connection' };
  if (settings.batterySaverAware && ctx.batterySaver) return { eligible: false, reason: 'Battery saver' };
  if (ctx.freeBytes !== undefined) {
    const needed = (ctx.sizeBytes ?? 0) + settings.minFreeBytes;
    if (ctx.freeBytes < needed) return { eligible: false, reason: 'Not enough free storage' };
  }
  if (ctx.cacheUsedBytes !== undefined && ctx.sizeBytes !== undefined
    && ctx.cacheUsedBytes + ctx.sizeBytes > settings.cacheLimitBytes) {
    return { eligible: false, reason: 'Cache allowance reached' };
  }
  return { eligible: true, reason: '' };
}

export function cacheUsage(entries: CacheEntry[]): { usedBytes: number; automaticBytes: number; manualBytes: number } {
  let automaticBytes = 0;
  let manualBytes = 0;
  for (const e of entries) {
    if (e.manual) manualBytes += e.sizeBytes || 0;
    else automaticBytes += e.sizeBytes || 0;
  }
  return { usedBytes: automaticBytes + manualBytes, automaticBytes, manualBytes };
}
