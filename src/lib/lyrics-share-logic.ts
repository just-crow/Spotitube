import type { LyricLine } from '../types';

/**
 * Pure rules for the shared word-timing pool: identity, promotion and
 * personal feedback. Kept free of Supabase/DOM so they are unit-testable.
 *
 * Flow: someone generates word timings locally and rates them good -> the
 * timings are published here -> other listeners of the same recording get
 * them automatically -> anyone can vote them down, which reverts that
 * listener to the normal lyrics and demotes the shared copy for everyone.
 * Consistently positive copies are "promoted" and shown as the standard
 * word-synced version.
 */

export type LyricsVote = 1 | -1;
export type VoteAggregate = { up: number; down: number };

export const PROMOTION_MIN_VOTES = 3;
export const PROMOTION_MIN_RATIO = 0.8;

function hashText(text: string): string {
  // cyrb53 — small, stable across devices (no crypto dependency).
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

/** Stable identity for a lyrics text: same words/lines, regardless of timing source. */
export function lyricsTextKey(lines: readonly { text: string }[]): string {
  return hashText(lines.map((line) => line.text.trim()).filter(Boolean).join('\n'));
}

/**
 * Identity of one particular timing of a lyrics text. Two listeners rarely
 * generate byte-identical timings, so every distinct generated copy gets its
 * own variant id — that is what lets a better timing coexist with (and be
 * recommended over) the copy currently on screen instead of being discarded
 * as a duplicate of the text it times.
 */
export function lyricsVariantKey(lines: readonly LyricLine[]): string {
  const normalized = lines.map((line) => ({
    time: line.time,
    text: line.text,
    words: (line.words ?? []).map((word) => ({
      time: word.time,
      endTime: word.endTime ?? null,
      text: word.text,
    })),
  }));
  return hashText(JSON.stringify(normalized));
}

export type LyricsTimingCoverage = {
  lyricLines: number;
  timedLines: number;
  timedWords: number;
  totalWords: number;
};

/** How completely a timing covers the words: lines/words carrying word timings. */
export function lyricsTimingCoverage(lines: readonly LyricLine[]): LyricsTimingCoverage {
  let lyricLines = 0;
  let timedLines = 0;
  let timedWords = 0;
  let totalWords = 0;
  for (const line of lines) {
    if (!/\p{L}/u.test(line.text)) continue;
    lyricLines++;
    totalWords += line.text.match(/\S+/g)?.length ?? 0;
    if (line.words?.length) {
      timedLines++;
      timedWords += line.words.length;
    }
  }
  return { lyricLines, timedLines, timedWords, totalWords };
}

export type SharedLyricsCandidate = {
  variantKey: string;
  lines: readonly LyricLine[];
  aggregate: VoteAggregate;
  promoted: boolean;
  createdAt?: string | null;
};

/**
 * Confidence-adjusted positive rating (Wilson score lower bound, z=1.96):
 * 0 with no votes, rising with both the positive ratio and the number of
 * votes — a 3/3 copy scores well below a 20/20 one, so a handful of early
 * votes cannot outweigh solid alignment coverage on their own.
 */
export function lyricsRatingScore(aggregate: VoteAggregate): number {
  const n = aggregate.up + aggregate.down;
  if (n <= 0) return 0;
  const z = 1.96;
  const p = aggregate.up / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, Math.min(1, (centre - margin) / denom));
}

/** Coverage weight vs rating weight in the combined quality score. */
export const LYRICS_COVERAGE_WEIGHT = 0.65;
export const LYRICS_RECOMMENDATION_MARGIN = 0.05;

/**
 * Combined quality of one timing: alignment coverage dominates (more lines
 * word-timed is the main thing listeners feel), community rating breaks
 * ties and can compensate for slightly less coverage when it is much
 * better trusted. An unvoted copy (e.g. your own fresh generation) scores
 * on coverage alone, so anyone else's better-aligned *or* better-rated
 * timing can outscore it.
 */
export function lyricsQualityScore(candidate: Pick<SharedLyricsCandidate, 'lines' | 'aggregate'>): number {
  const cov = lyricsTimingCoverage(candidate.lines);
  const lineRatio = cov.lyricLines ? cov.timedLines / cov.lyricLines : 0;
  const wordRatio = cov.totalWords ? cov.timedWords / cov.totalWords : 0;
  const coverage = 0.7 * lineRatio + 0.3 * wordRatio;
  return LYRICS_COVERAGE_WEIGHT * coverage + (1 - LYRICS_COVERAGE_WEIGHT) * lyricsRatingScore(candidate.aggregate);
}

/**
 * Ordering for picking the shared copy to show first: combined quality
 * score, then promotion, coverage, vote tally, recency as tiebreaks.
 */
export function compareSharedLyrics(a: SharedLyricsCandidate, b: SharedLyricsCandidate): number {
  const scoreDiff = lyricsQualityScore(b) - lyricsQualityScore(a);
  if (scoreDiff) return scoreDiff;
  if (a.promoted !== b.promoted) return a.promoted ? -1 : 1;
  const covA = lyricsTimingCoverage(a.lines);
  const covB = lyricsTimingCoverage(b.lines);
  if (covA.timedLines !== covB.timedLines) return covB.timedLines - covA.timedLines;
  if (covA.timedWords !== covB.timedWords) return covB.timedWords - covA.timedWords;
  const netA = a.aggregate.up - a.aggregate.down;
  const netB = b.aggregate.up - b.aggregate.down;
  if (netA !== netB) return netB - netA;
  return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
}

/**
 * Should `candidate` be recommended over what is on screen (`current` may
 * be the listener's own generated timing or an older shared copy)? Yes when
 * its combined alignment+rating score beats the current score by a clear
 * margin — so more aligned lines, or a better community rating at equal
 * alignment, or a strong rating compensating for slightly fewer lines,
 * all count; a copy listeners are voting down, a mere re-upload of the
 * same timing, and novelty alone never do.
 */
export function isBetterSharedLyrics(
  candidate: SharedLyricsCandidate,
  current: SharedLyricsCandidate,
): boolean {
  if (candidate.variantKey === current.variantKey) return false;
  if (candidate.aggregate.up <= candidate.aggregate.down) return false;
  return lyricsQualityScore(candidate) > lyricsQualityScore(current) + LYRICS_RECOMMENDATION_MARGIN;
}

export function aggregateVotes(votes: readonly number[]): VoteAggregate {
  const agg: VoteAggregate = { up: 0, down: 0 };
  for (const vote of votes) {
    if (vote > 0) agg.up++;
    else if (vote < 0) agg.down++;
  }
  return agg;
}

/** Consistently liked: enough votes, mostly positive. */
export function isPromotedLyrics(agg: VoteAggregate): boolean {
  const total = agg.up + agg.down;
  return total >= PROMOTION_MIN_VOTES && agg.up / total >= PROMOTION_MIN_RATIO;
}

export type SharedApplyInput = {
  aggregate: VoteAggregate;
  /** This listener's own vote on the shared copy (0 = none). */
  myVote: number;
  /** This listener dismissed generated/shared timings for this recording. */
  dismissed: boolean;
};

/**
 * A shared copy applies automatically when it is net-positive for others,
 * unless this listener dismissed it or voted it down themselves.
 */
export function shouldApplyShared(input: SharedApplyInput): boolean {
  if (input.dismissed || input.myVote < 0) return false;
  return input.aggregate.up > input.aggregate.down;
}

/* ---------- per-device feedback record ---------- */

export type FeedbackEntry = { vote: 1 | -1 | 0; dismissed?: boolean };
export type FeedbackState = Record<string, FeedbackEntry>;

export function feedbackKey(videoId: string, textKey: string, variantKey?: string): string {
  // Without a variant this is the legacy text-level key, still honoured as
  // the fallback entry for every variant of that text.
  return variantKey ? `${videoId}|${textKey}|${variantKey}` : videoId + '|' + textKey;
}

export function recordLyricsVote(state: FeedbackState, key: string, vote: LyricsVote): FeedbackState {
  return { ...state, [key]: { vote, dismissed: vote < 0 } };
}

export function dismissLyrics(state: FeedbackState, key: string): FeedbackState {
  const current = state[key];
  return { ...state, [key]: { vote: current?.vote ?? 0, dismissed: true } };
}

export function clearLyricsDismissal(state: FeedbackState, key: string): FeedbackState {
  const current = state[key];
  if (!current?.dismissed) return state;
  return { ...state, [key]: { vote: current.vote } };
}

/** Validate/normalize an untrusted payload (e.g. from the shared pool). */
export function sanitizeLyricLines(value: unknown): LyricLine[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 600) return null;
  const lines: LyricLine[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const line = raw as { time?: unknown; text?: unknown; words?: unknown };
    if (typeof line.time !== 'number' || !Number.isFinite(line.time) || line.time < 0) return null;
    if (typeof line.text !== 'string') return null;
    let words: LyricLine['words'];
    if (Array.isArray(line.words)) {
      words = [];
      for (const rawWord of line.words) {
        if (!rawWord || typeof rawWord !== 'object') return null;
        const word = rawWord as { time?: unknown; endTime?: unknown; text?: unknown };
        if (typeof word.time !== 'number' || !Number.isFinite(word.time) || typeof word.text !== 'string') return null;
        words.push({
          time: word.time,
          text: word.text,
          ...(typeof word.endTime === 'number' && Number.isFinite(word.endTime) ? { endTime: word.endTime } : {}),
        });
      }
      if (!words.length) words = undefined;
    }
    lines.push({ time: line.time, text: line.text, ...(words ? { words } : {}) });
  }
  return lines;
}
