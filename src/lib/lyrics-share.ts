import { supabase } from './supabase';
import { read, write } from './storage';
import { uuid } from './format';
import type { LyricLine } from '../types';
import {
  aggregateVotes, compareSharedLyrics, isPromotedLyrics, lyricsVariantKey, sanitizeLyricLines,
  type FeedbackState, type LyricsVote, type VoteAggregate,
} from './lyrics-share-logic';

export {
  lyricsTextKey, lyricsVariantKey, lyricsTimingCoverage, lyricsRatingScore, lyricsQualityScore,
  recordLyricsVote, dismissLyrics, clearLyricsDismissal, feedbackKey, shouldApplyShared,
  isBetterSharedLyrics,
} from './lyrics-share-logic';
export type { FeedbackState, LyricsVote, VoteAggregate, SharedLyricsCandidate } from './lyrics-share-logic';

/**
 * Shared word-timing pool (Supabase tables in supabase/schema.sql).
 * Every operation fails soft: if the tables are not migrated yet, or the
 * network is down, the caller simply keeps the local/normal lyrics.
 *
 * Several timing variants can coexist for one lyrics text (keyed by their
 * variant id), so a later, better generation is published alongside the
 * existing copy instead of being dropped as a duplicate. Clients fetch the
 * whole pool for the track, rank it, and can recommend a better variant to
 * someone already using an older shared copy.
 */

export type SharedLyrics = {
  /** Server variant id when migrated, otherwise the client-computed timing hash. */
  variantKey: string;
  lines: LyricLine[];
  aggregate: VoteAggregate;
  promoted: boolean;
  mine: boolean;
  createdAt: string | null;
};

const VOTER_KEY = 'spotitube-lyrics-voter';
const FEEDBACK_KEY = 'spotitube-lyrics-feedback-v1';
const MAX_PAYLOAD_CHARS = 300_000;
const MAX_VARIANTS = 20;

export function lyricsVoterId(): string {
  let voter = read<string>(VOTER_KEY, '');
  if (!voter) {
    voter = uuid();
    write(VOTER_KEY, voter);
  }
  return voter;
}

export function readLyricsFeedback(): FeedbackState {
  return read<FeedbackState>(FEEDBACK_KEY, {});
}

export function writeLyricsFeedback(state: FeedbackState): void {
  write(FEEDBACK_KEY, state);
}

type LyricsRow = { lines: unknown; uploader?: unknown; variant_id?: unknown; created_at?: unknown };
type VoteRow = { vote: unknown; variant_id?: unknown };

/** Vote tallies per variant; falls back to the pre-variant single-copy tally. */
async function fetchAggregates(videoId: string, textKey: string): Promise<Map<string, VoteAggregate>> {
  const byVariant = new Map<string, number[]>();
  const collect = (rows: VoteRow[], variantOf: (row: VoteRow) => string) => {
    for (const row of rows) {
      const variant = variantOf(row);
      const votes = byVariant.get(variant) ?? [];
      votes.push(Number(row.vote) || 0);
      byVariant.set(variant, votes);
    }
  };
  try {
    const { data, error } = await supabase
      .from('spotitube_lyrics_votes')
      .select('vote,variant_id')
      .eq('video_id', videoId)
      .eq('lyrics_key', textKey);
    if (!error && data) {
      collect(data as VoteRow[], (row) => typeof row.variant_id === 'string' && row.variant_id ? row.variant_id : '');
      return new Map([...byVariant].map(([variant, votes]) => [variant, aggregateVotes(votes)]));
    }
  } catch { /* unmigrated schema: fall through to the legacy query */ }
  try {
    const { data, error } = await supabase
      .from('spotitube_lyrics_votes')
      .select('vote')
      .eq('video_id', videoId)
      .eq('lyrics_key', textKey);
    if (!error && data) collect(data as VoteRow[], () => '');
  } catch { /* votes are best-effort */ }
  return new Map([...byVariant].map(([variant, votes]) => [variant, aggregateVotes(votes)]));
}

async function fetchLyricsRows(videoId: string, textKey: string): Promise<LyricsRow[]> {
  try {
    const { data, error } = await supabase
      .from('spotitube_lyrics')
      .select('lines,uploader,variant_id,created_at')
      .eq('video_id', videoId)
      .eq('lyrics_key', textKey)
      .order('created_at', { ascending: false })
      .limit(MAX_VARIANTS);
    if (!error && data) return data as LyricsRow[];
  } catch { /* unmigrated schema: fall through to the legacy columns */ }
  try {
    const { data, error } = await supabase
      .from('spotitube_lyrics')
      .select('lines,uploader,created_at')
      .eq('video_id', videoId)
      .eq('lyrics_key', textKey)
      .order('created_at', { ascending: false })
      .limit(MAX_VARIANTS);
    if (!error && data) return data as LyricsRow[];
  } catch { /* shared pool unavailable */ }
  return [];
}

/** Every shared timing variant for this recording, best first. */
export async function fetchSharedLyricsList(videoId: string, textKey: string): Promise<SharedLyrics[]> {
  try {
    const rows = await fetchLyricsRows(videoId, textKey);
    if (!rows.length) return [];
    const voter = lyricsVoterId();
    const aggregates = await fetchAggregates(videoId, textKey);
    const seen = new Set<string>();
    const candidates: SharedLyrics[] = [];
    for (const row of rows) {
      const lines = sanitizeLyricLines(row.lines);
      const timed = lines?.filter((line) => line.words?.length).length ?? 0;
      if (!lines || !timed) continue;
      const serverVariant = typeof row.variant_id === 'string' && row.variant_id ? row.variant_id : '';
      const variantKey = serverVariant || lyricsVariantKey(lines);
      if (seen.has(variantKey)) continue;
      seen.add(variantKey);
      // Legacy (pre-variant) votes were tallied under the empty variant id.
      const aggregate = aggregates.get(variantKey) ?? aggregates.get('') ?? { up: 0, down: 0 };
      candidates.push({
        variantKey,
        lines,
        aggregate,
        promoted: isPromotedLyrics(aggregate),
        mine: row.uploader === voter,
        createdAt: typeof row.created_at === 'string' ? row.created_at : null,
      });
    }
    candidates.sort(compareSharedLyrics);
    return candidates;
  } catch {
    return [];
  }
}

/** The currently best shared copy, if any (see fetchSharedLyricsList for the whole pool). */
export async function fetchSharedLyrics(videoId: string, textKey: string): Promise<SharedLyrics | null> {
  const [best] = await fetchSharedLyricsList(videoId, textKey);
  return best ?? null;
}

/** Publish word timings so other listeners can use them. False when unavailable/too large. */
export async function uploadSharedLyrics(videoId: string, textKey: string, lines: LyricLine[]): Promise<boolean> {
  try {
    if (JSON.stringify(lines).length > MAX_PAYLOAD_CHARS) return false;
    const variantId = lyricsVariantKey(lines);
    const row = {
      video_id: videoId,
      lyrics_key: textKey,
      variant_id: variantId,
      lines,
      uploader: lyricsVoterId(),
    };
    let { error } = await supabase.from('spotitube_lyrics').insert(row);
    if (error && /variant_id/.test(error.message)) {
      // Pre-variant schema: only the single legacy copy can be stored.
      const { variant_id: _omit, ...legacyRow } = row;
      ({ error } = await supabase.from('spotitube_lyrics').insert(legacyRow));
    }
    // Unique violation = this exact timing is already shared: fine.
    return !error || /duplicate|unique/i.test(error.message);
  } catch {
    return false;
  }
}

export async function castLyricsVote(
  videoId: string,
  textKey: string,
  vote: LyricsVote,
  variantKey = '',
): Promise<boolean> {
  try {
    const row = {
      video_id: videoId,
      lyrics_key: textKey,
      variant_id: variantKey,
      voter: lyricsVoterId(),
      vote,
      updated_at: new Date().toISOString(),
    };
    let { error } = await supabase.from('spotitube_lyrics_votes').upsert(row, {
      onConflict: variantKey ? 'video_id,lyrics_key,variant_id,voter' : 'video_id,lyrics_key,voter',
    });
    if (error && /variant_id/.test(error.message)) {
      const { variant_id: _omit, ...legacyRow } = row;
      ({ error } = await supabase.from('spotitube_lyrics_votes').upsert(legacyRow, {
        onConflict: 'video_id,lyrics_key,voter',
      }));
    }
    return !error;
  } catch {
    return false;
  }
}
