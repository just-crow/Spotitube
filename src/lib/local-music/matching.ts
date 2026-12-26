// Automatic recording matching (plan §6). Confidence model:
// title 40%, artist 30%, duration 20%, recording version 10%.
//   90-100%  automatically associate
//   75-89%   offer as a suggested match
//   < 75%    keep separate
// Manual corrections override everything and are remembered by the caller.
import { normalizeText, type LocalRecording } from './catalog';

export interface MatchCandidate {
  title: string;
  artist: string;
  durationSec?: number;
}

export type MatchDecision = 'auto' | 'suggested' | 'none';

export interface MatchResult {
  /** 0..100 */
  confidence: number;
  decision: MatchDecision;
  titleScore: number;
  artistScore: number;
  durationScore: number;
  versionScore: number;
  /** True when versions clearly disagree (live vs studio etc.). */
  versionConflict: boolean;
}

export const VERSION_MARKERS = [
  'live', 'remix', 'acoustic', 'instrumental', 'karaoke', 'cover', 'slowed', 'sped up',
  'nightcore', 'reverb', '8d', 'remaster', 'radio edit', 'extended', 'unplugged', 'session',
] as const;

export function versionMarkersOf(title: string): string[] {
  const lower = ' ' + normalizeText(title) + ' ';
  return VERSION_MARKERS.filter((m) => lower.includes(' ' + m + ' ') || lower.includes(' ' + m + 's '));
}

function tokenSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(' ').filter(Boolean));
  const tb = new Set(nb.split(' ').filter(Boolean));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  const jaccard = common / (ta.size + tb.size - common);
  // Containment (one title is the other plus suffix noise) scores high too.
  const containment = common / Math.min(ta.size, tb.size);
  return Math.max(jaccard, containment * 0.9);
}

function stripVersionNoise(title: string): string {
  let out = title;
  for (const m of versionMarkersOf(title)) {
    out = out.replace(new RegExp('[\\s(\\[-]*' + m + '\\b[^)\\]]*', 'gi'), ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function scoreMatch(local: LocalRecording | MatchCandidate, video: MatchCandidate): MatchResult {
  const titleScore = tokenSimilarity(stripVersionNoise(local.title), stripVersionNoise(video.title));
  const artistScore = tokenSimilarity(local.artist || '', video.artist || '');
  let durationScore = 0;
  if (local.durationSec && video.durationSec && local.durationSec > 0 && video.durationSec > 0) {
    const delta = Math.abs(local.durationSec - video.durationSec);
    durationScore = delta <= 2 ? 1 : delta <= 5 ? 0.7 : delta <= 15 ? 0.35 : 0;
  }
  const localVersions = versionMarkersOf(local.title);
  const videoVersions = versionMarkersOf(video.title);
  // A version marker on only one side (e.g. a studio file vs a "(Live)"
  // video) is also a conflict: the recordings are different versions.
  const versionConflict = localVersions.some((v) => !videoVersions.includes(v))
    || videoVersions.some((v) => !localVersions.includes(v));
  const versionScore = versionConflict ? 0 : 1;

  let confidence = Math.round(100 * (0.4 * titleScore + 0.3 * artistScore + 0.2 * durationScore + 0.1 * versionScore));
  // Duration is decisive evidence against a match when both are known and
  // far apart (different recording), even if the titles coincide.
  if (local.durationSec && video.durationSec && Math.abs(local.durationSec - video.durationSec) > 30) {
    confidence = Math.min(confidence, 74);
  }
  if (versionConflict) confidence = Math.min(confidence, 74);
  const decision: MatchDecision = confidence >= 90 ? 'auto' : confidence >= 75 ? 'suggested' : 'none';
  return { confidence, decision, titleScore, artistScore, durationScore, versionScore, versionConflict };
}

export interface MatchSuggestion {
  localId: string;
  videoId: string;
  confidence: number;
  decision: 'auto' | 'suggested';
}

/** Score a local recording against library videos; best matches first. */
export function suggestMatches(
  local: LocalRecording,
  videos: (MatchCandidate & { id: string })[],
  limit = 3,
): ({ video: MatchCandidate & { id: string }; result: MatchResult })[] {
  return videos
    .map((video) => ({ video, result: scoreMatch(local, video) }))
    .filter((row) => row.result.decision !== 'none')
    .sort((a, b) => b.result.confidence - a.result.confidence)
    .slice(0, limit);
}
