import type { Video } from '../types';

/**
 * Taste/discovery helpers shared by Home shelves, Smart Shuffle and autoplay.
 * Everything here is pure so the ordering rules can be unit-tested without a
 * player or a DOM.
 */

export type Rng = () => number;

/** Deterministic PRNG (mulberry32) so a daily mix is stable within a day. */
export function seededRng(seed: number): Rng {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function daySeed(date = new Date()): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * Weighted shuffle via exponential race keys: a key of rng()^(1/w) sorts
 * heavier items first on average while staying random. Non-positive weights
 * are treated as near-zero so disliked items sink to the end, not dropped.
 */
export function weightedShuffle<T>(items: readonly T[], weightOf: (item: T) => number, rng: Rng = Math.random): T[] {
  return items
    .map((item) => {
      const weight = Math.max(0.01, weightOf(item) || 0.01);
      return { item, key: Math.pow(Math.max(rng(), 1e-9), 1 / weight) };
    })
    .sort((a, b) => b.key - a.key)
    .map(({ item }) => item);
}

/** Mirrors the play-count rule in App.tsx: 30s or half the track, whichever is less. */
export function countThreshold(durationSec: number): number {
  return durationSec > 0 ? Math.min(30, durationSec / 2) : 0;
}

export function isCountedPlay(listenedSec: number, durationSec: number): boolean {
  return durationSec > 0 && listenedSec >= countThreshold(durationSec);
}

/** A skip is leaving after a real listen start but before the play counts. */
export function isSkip(listenedSec: number, durationSec: number): boolean {
  return durationSec > 0 && listenedSec >= 2 && !isCountedPlay(listenedSec, durationSec);
}

export type TasteSignals = {
  likes: readonly string[];
  /** Plays in the tracking window, keyed by video id. */
  playCounts: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  skips: Readonly<Record<string, number>>;
};

function countOf(counts: TasteSignals['playCounts'], id: string): number {
  if (counts instanceof Map) return counts.get(id) ?? 0;
  return (counts as Readonly<Record<string, number>>)[id] ?? 0;
}

/** Higher means "play sooner". Liked and often-played rise; skipped sinks. */
export function tasteWeight(video: Video, signals: TasteSignals): number {
  let weight = 1;
  if (signals.likes.includes(video.id)) weight += 2;
  weight += Math.min(8, countOf(signals.playCounts, video.id)) * 0.5;
  weight -= (signals.skips[video.id] ?? 0) * 1.2;
  return Math.max(0.05, weight);
}

/** Songs skipped this many times leave recommendations entirely. */
export const SKIP_EXCLUDE_THRESHOLD = 3;

/**
 * The daily mix: the user's own library re-dealt once a day. Deterministic
 * for a given seed (the day), heavy on liked/top tracks, minus the songs
 * they keep skipping and anything the caller filters out (blocked items).
 */
export function buildDailyMix(
  videos: readonly Video[],
  signals: TasteSignals,
  options: { seed?: number; limit?: number; allowed?: (video: Video) => boolean } = {},
): Video[] {
  const allowed = options.allowed ?? (() => true);
  const seen = new Set<string>();
  const candidates = videos.filter((video) => {
    if (!video?.id || seen.has(video.id)) return false;
    seen.add(video.id);
    if ((signals.skips[video.id] ?? 0) >= SKIP_EXCLUDE_THRESHOLD) return false;
    return allowed(video);
  });
  const rng = seededRng(options.seed ?? daySeed());
  return weightedShuffle(candidates, (video) => tasteWeight(video, signals), rng)
    .slice(0, options.limit ?? 25);
}

/* ---------- followed artists ---------- */

export type FollowedArtist = {
  key: string;
  name: string;
  channel_url: string;
  avatar_url?: string;
  followedAt: number;
};

export function channelKeyOf(video: Pick<Video, 'channel_url' | 'channel_id'>): string {
  return (video.channel_url || video.channel_id || '').split(/[?#]/)[0].replace(/\/$/, '');
}

export function toggleFollowedArtist(list: readonly FollowedArtist[], artist: FollowedArtist): FollowedArtist[] {
  if (list.some((item) => item.key === artist.key)) {
    return list.filter((item) => item.key !== artist.key);
  }
  return [artist, ...list];
}

/* ---------- share links ---------- */

export function trackShareUrl(video: Pick<Video, 'id'>): string {
  return 'https://www.youtube.com/watch?v=' + video.id;
}

export type SharePayload = {
  name: string;
  videos: Video[];
};

const SHARE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): string {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeSharePlaylist(name: string, videos: readonly Video[]): string {
  const payload = {
    n: name.slice(0, 80),
    v: videos.slice(0, 500).map((video) => ({
      id: video.id,
      t: video.title,
      a: video.author_name || '',
      th: video.thumbnail_url || '',
      ...(video.duration ? { d: video.duration } : {}),
      ...(video.channel_url ? { cu: video.channel_url } : {}),
      ...(video.channel_id ? { ci: video.channel_id } : {}),
    })),
  };
  return toBase64Url(JSON.stringify(payload));
}

export function decodeSharePlaylist(encoded: string): SharePayload | null {
  try {
    const payload = JSON.parse(fromBase64Url(encoded.trim())) as { n?: unknown; v?: unknown };
    if (!payload || typeof payload.n !== 'string' || !Array.isArray(payload.v)) return null;
    const videos: Video[] = [];
    for (const row of payload.v.slice(0, 500)) {
      const video = row as Record<string, unknown>;
      if (typeof video.id !== 'string' || !SHARE_VIDEO_ID.test(video.id)) continue;
      videos.push({
        id: video.id,
        title: typeof video.t === 'string' ? video.t : '',
        author_name: typeof video.a === 'string' ? video.a : '',
        thumbnail_url: typeof video.th === 'string' ? video.th : `https://i.ytimg.com/vi/${video.id}/mqdefault.jpg`,
        ...(typeof video.d === 'number' && video.d > 0 ? { duration: video.d } : {}),
        ...(typeof video.cu === 'string' ? { channel_url: video.cu } : {}),
        ...(typeof video.ci === 'string' ? { channel_id: video.ci } : {}),
      });
    }
    if (!videos.length) return null;
    return { name: payload.n.slice(0, 80) || 'Shared playlist', videos };
  } catch {
    return null;
  }
}
