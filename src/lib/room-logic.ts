import type { Video } from '../types';

/**
 * Pure Listen Together logic: room codes, the per-person queue cap, clock
 * synchronization math and guest-correction decisions. Kept free of DOM and
 * network access so it can be unit-tested with plain Node.
 */

export const ROOM_CODE_LENGTH = 6;
/** 32 characters with the classic confusables removed (no O/0 or I/1). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MAX_UPCOMING_PER_PERSON = 5;
export const MAX_ROOM_MEMBERS = 10;
export const MAX_ROOM_QUEUE = 100;
export const DRIFT_TOLERANCE_SEC = 1.5;

export type RoomEntry = {
  key: string;
  video: Video;
  byId: string;
  byName: string;
  at: number;
};

export type RoomMemberInfo = { id: string; name: string; seq?: number; isHost?: boolean };

export type Beat = {
  /** Key of the track the host is on, or null when nothing is loaded. */
  key: string | null;
  /** Host playback position in seconds at `hostNow`. */
  pos: number;
  playing: boolean;
  /** Host clock (Date.now() on the host device) when the beat was sent. */
  hostNow: number;
  /** Host's join-order sequence; arbitrates between two members who both think they host. */
  seq?: number;
};

export type ClockSample = { t0: number; hostNow: number; t1: number };

export function generateRoomCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const roll = Math.min(ROOM_CODE_ALPHABET.length - 1, Math.max(0, Math.floor(random() * ROOM_CODE_ALPHABET.length)));
    code += ROOM_CODE_ALPHABET[roll];
  }
  return code;
}

export function normalizeRoomCode(input: string): string {
  return input.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, ROOM_CODE_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  return code.length === ROOM_CODE_LENGTH && [...code].every((ch) => ROOM_CODE_ALPHABET.includes(ch));
}

export function cleanDisplayName(input: string, fallback = 'Guest'): string {
  const clean = input.replace(/\s+/g, ' ').trim().slice(0, 24);
  return clean || fallback;
}

/** Index of the entry the host is currently on; -1 when nothing is current. */
export function currentIndexOf(queue: RoomEntry[], currentKey: string | null | undefined): number {
  if (!currentKey) return -1;
  return queue.findIndex((entry) => entry.key === currentKey);
}

/**
 * The key a host beat may broadcast: only a track that belongs to the room
 * queue. A freshly created room starts empty, so the host's solo playback
 * (which is deliberately not imported into the room) beats as "nothing
 * loaded" instead of leaking a foreign key to guests.
 */
export function trackedBeatKey(
  queue: RoomEntry[],
  stateKey: string | null | undefined,
  fallbackKey: string | null | undefined,
): string | null {
  const key = stateKey ?? fallbackKey ?? null;
  return key && queue.some((entry) => entry.key === key) ? key : null;
}

export type ChannelReopenInput = {
  /** Last realtime status callback ('SUBSCRIBED' | 'CLOSED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | …). */
  status: string;
  phase: 'idle' | 'connecting' | 'inroom';
  isHost: boolean;
  now: number;
  /** When the channel last reported SUBSCRIBED. */
  lastSubscribedAt: number;
  /** When a guest last heard from the host (0 = never / host). */
  lastBeatAt: number;
};

/**
 * Watchdog decision: is the transport dead enough that waiting for the
 * socket's own reconnect is pointless and the channel should be reopened?
 * A dead-status channel that never re-subscribed, or a guest who has heard
 * no beat for a while, qualifies. A merely slow join (status still joining,
 * no error yet) does not — the join timeout path keeps retrying snapshots.
 */
export function needsChannelReopen(input: ChannelReopenInput): boolean {
  if (input.phase === 'idle') return false;
  const deadStatus = ['CLOSED', 'CHANNEL_ERROR', 'TIMED_OUT'].includes(input.status);
  if (deadStatus && input.now - input.lastSubscribedAt > 4000) return true;
  if (!input.isHost && input.phase === 'inroom' && input.lastBeatAt > 0 && input.now - input.lastBeatAt > 15000) {
    return true;
  }
  return false;
}

/** How many of `byId`'s songs are still waiting (after the current track, or all when idle). */
export function countUpcoming(queue: RoomEntry[], byId: string, currentKey: string | null | undefined): number {
  const from = Math.max(0, currentIndexOf(queue, currentKey) + 1);
  let count = 0;
  for (let i = from; i < queue.length; i++) if (queue[i].byId === byId) count++;
  return count;
}

/** How many of `incoming` songs may be appended for `byId` right now (cap + room size). */
export function allowedAddCount(
  queue: RoomEntry[],
  byId: string,
  currentKey: string | null | undefined,
  incoming: number,
): number {
  const slotsLeft = Math.max(0, MAX_UPCOMING_PER_PERSON - countUpcoming(queue, byId, currentKey));
  const roomLeft = Math.max(0, MAX_ROOM_QUEUE - queue.length);
  return Math.max(0, Math.min(incoming, slotsLeft, roomLeft));
}

export function slotsUsed(queue: RoomEntry[], byId: string, currentKey: string | null | undefined): number {
  return countUpcoming(queue, byId, currentKey);
}

/**
 * NTP-style clock offset (hostNow - guestNow) from ping samples. Each sample
 * assumes the host stamped `hostNow` mid-round-trip; the median of the recent
 * samples is robust against jitter spikes.
 */
export function computeClockOffset(samples: ClockSample[]): number {
  if (!samples.length) return 0;
  const offsets = samples
    .map((sample) => sample.hostNow - (sample.t0 + sample.t1) / 2)
    .sort((a, b) => a - b);
  const mid = Math.floor(offsets.length / 2);
  return offsets.length % 2 ? offsets[mid] : (offsets[mid - 1] + offsets[mid]) / 2;
}

/** Where the host's track should be at `effectiveNow` (guest clock + offset). */
export function expectedPosition(beat: Beat, effectiveNow: number): number {
  if (!beat.playing) return beat.pos;
  return beat.pos + Math.max(0, (effectiveNow - beat.hostNow) / 1000);
}

export type CorrectionInput = {
  beat: Beat;
  expected: number;
  stateKey: string | null;
  stateTime: number;
  statePlaying: boolean;
  loading: boolean;
  queue: RoomEntry[];
  /** Corrections are suppressed until this timestamp (guest clock). */
  suppressUntil: number;
  now: number;
  /** False until the first pong has established a clock offset. */
  offsetReady: boolean;
  /** Guest paused locally for themselves: no correction may touch playback. */
  personalHold?: boolean;
};

/** Position a resuming guest should jump to: the host's, clamped inside the track. */
export function resumePosition(expected: number, durationSec?: number): number {
  const pos = Math.max(0, Number.isFinite(expected) ? expected : 0);
  if (durationSec && durationSec > 1) return Math.min(pos, durationSec - 1);
  return pos;
}

export type Correction =
  | { kind: 'none' }
  | { kind: 'playqueue'; index: number; positionSec: number }
  | { kind: 'seek'; positionSec: number }
  | { kind: 'play' }
  | { kind: 'pause' };

export function decideCorrection(args: CorrectionInput): Correction {
  const { beat, expected, stateKey, stateTime, statePlaying, loading, queue, suppressUntil, now, offsetReady } = args;
  // Personal hold outranks everything: the guest chose to sit this out
  // locally, so host skips/pauses/drift must not restart their playback.
  // Beats and queue updates still land; resume resyncs from the latest beat.
  if (args.personalHold) return { kind: 'none' };
  if (now < suppressUntil) return { kind: 'none' };

  if (!beat.key) {
    // Host has nothing loaded (empty room): guests should not keep playing.
    if (stateKey && statePlaying && !loading) return { kind: 'pause' };
    return { kind: 'none' };
  }

  const index = queue.findIndex((entry) => entry.key === beat.key);
  if (index < 0) return { kind: 'none' }; // Beat for a track we do not have yet; queue update will land.

  if (stateKey !== beat.key) {
    // Wrong track entirely (track change, late join, host skipped). Rebuild at
    // the expected position — unless still buffering the load we just asked for.
    if (loading) return { kind: 'none' };
    return { kind: 'playqueue', index, positionSec: Math.max(0, expected) };
  }

  if (loading) return { kind: 'none' };

  // Play-state mismatch outranks drift: if the host paused, seeking a still-
  // playing guest back to the frozen position every tick just loops the same
  // seconds forever — pause first, then let drift seek while both are paused.
  // (Symmetric on resume: play first, the seek would otherwise creep forever.)
  if (beat.playing !== statePlaying) return { kind: beat.playing ? 'play' : 'pause' };

  if (!offsetReady) return { kind: 'none' };

  const drift = expected - stateTime;
  if (Math.abs(drift) > DRIFT_TOLERANCE_SEC) return { kind: 'seek', positionSec: Math.max(0, expected) };
  return { kind: 'none' };
}

/**
 * Deterministic host succession: the present member (other than the departed
 * host) with the lowest host-assigned join order becomes the next host.
 */
export function nextHostId(
  members: { id: string; seq?: number }[],
  currentHostId: string | null | undefined,
): string | null {
  const candidates = members.filter((member) => member.id !== currentHostId);
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const seqA = a.seq ?? Number.POSITIVE_INFINITY;
    const seqB = b.seq ?? Number.POSITIVE_INFINITY;
    return seqA !== seqB ? seqA - seqB : a.id.localeCompare(b.id);
  });
  return candidates[0].id;
}
