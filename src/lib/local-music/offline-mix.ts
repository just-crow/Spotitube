// Offline Mix (plan §8): a personalized order built only from recordings
// available on this device — recently/frequently played, favorites,
// available playlist entries and eligible cached copies.
import { retentionScore, type ListenStats } from './cache-policy';

export interface OfflineMixCandidate {
  id: string;
  stats?: ListenStats;
  /** Locally available (downloaded, matched local file, or cached). */
  available: boolean;
  recentlyPlayed?: boolean;
}

export function buildOfflineMix(candidates: OfflineMixCandidate[], limit = 30, now = Date.now()): string[] {
  const available = candidates.filter((c) => c.available);
  const scored = available.map((c) => {
    let score = retentionScore(c.stats, now);
    if (c.recentlyPlayed) score += 5;
    return { id: c.id, score, last: c.stats?.lastPlayedAt ?? 0 };
  });
  scored.sort((a, b) => b.score - a.score || b.last - a.last);
  return scored.slice(0, Math.max(0, limit)).map((row) => row.id);
}

export function isOfflineMixWorthy(candidates: OfflineMixCandidate[]): boolean {
  return candidates.some((c) => c.available);
}
