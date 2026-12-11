import { supabase } from './supabase';
import { read, write } from './storage';
import { uuid } from './format';
import type { LyricLine } from '../types';
import {
  aggregateVotes, isPromotedLyrics, sanitizeLyricLines,
  type FeedbackState, type LyricsVote, type VoteAggregate,
} from './lyrics-share-logic';

export {
  lyricsTextKey, recordLyricsVote, dismissLyrics, clearLyricsDismissal,
  feedbackKey, shouldApplyShared,
} from './lyrics-share-logic';
export type { FeedbackState, LyricsVote, VoteAggregate } from './lyrics-share-logic';

/**
 * Shared word-timing pool (Supabase tables in supabase/schema.sql).
 * Every operation fails soft: if the tables are not migrated yet, or the
 * network is down, the caller simply keeps the local/normal lyrics.
 */

export type SharedLyrics = {
  lines: LyricLine[];
  aggregate: VoteAggregate;
  promoted: boolean;
  mine: boolean;
};

const VOTER_KEY = 'spotitube-lyrics-voter';
const FEEDBACK_KEY = 'spotitube-lyrics-feedback-v1';
const MAX_PAYLOAD_CHARS = 300_000;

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

async function fetchAggregate(videoId: string, textKey: string): Promise<VoteAggregate> {
  const { data, error } = await supabase
    .from('spotitube_lyrics_votes')
    .select('vote')
    .eq('video_id', videoId)
    .eq('lyrics_key', textKey);
  if (error || !data) return { up: 0, down: 0 };
  return aggregateVotes(data.map((row) => Number(row.vote) || 0));
}

export async function fetchSharedLyrics(videoId: string, textKey: string): Promise<SharedLyrics | null> {
  try {
    const { data, error } = await supabase
      .from('spotitube_lyrics')
      .select('lines,uploader')
      .eq('video_id', videoId)
      .eq('lyrics_key', textKey)
      .maybeSingle();
    if (error || !data) return null;
    const lines = sanitizeLyricLines(data.lines);
    const timed = lines?.filter((line) => line.words?.length).length ?? 0;
    if (!lines || !timed) return null;
    const voter = lyricsVoterId();
    const aggregate = await fetchAggregate(videoId, textKey);
    return { lines, aggregate, promoted: isPromotedLyrics(aggregate), mine: data.uploader === voter };
  } catch {
    return null;
  }
}

/** Publish word timings so other listeners can use them. False when unavailable/too large. */
export async function uploadSharedLyrics(videoId: string, textKey: string, lines: LyricLine[]): Promise<boolean> {
  try {
    if (JSON.stringify(lines).length > MAX_PAYLOAD_CHARS) return false;
    const { error } = await supabase.from('spotitube_lyrics').insert({
      video_id: videoId,
      lyrics_key: textKey,
      lines,
      uploader: lyricsVoterId(),
    });
    // Unique violation = already shared (perhaps by someone else): fine.
    return !error || /duplicate|unique/i.test(error.message);
  } catch {
    return false;
  }
}

export async function castLyricsVote(videoId: string, textKey: string, vote: LyricsVote): Promise<boolean> {
  try {
    const { error } = await supabase.from('spotitube_lyrics_votes').upsert({
      video_id: videoId,
      lyrics_key: textKey,
      voter: lyricsVoterId(),
      vote,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'video_id,lyrics_key,voter' });
    return !error;
  } catch {
    return false;
  }
}
