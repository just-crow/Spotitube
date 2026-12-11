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

/** Stable identity for a lyrics text: same words/lines, regardless of timing source. */
export function lyricsTextKey(lines: readonly { text: string }[]): string {
  const text = lines.map((line) => line.text.trim()).filter(Boolean).join('\n');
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

export function feedbackKey(videoId: string, textKey: string): string {
  return videoId + '|' + textKey;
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
