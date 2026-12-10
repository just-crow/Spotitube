import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOM_CODE_ALPHABET,
  MAX_UPCOMING_PER_PERSON,
  generateRoomCode,
  normalizeRoomCode,
  isValidRoomCode,
  cleanDisplayName,
  countUpcoming,
  allowedAddCount,
  computeClockOffset,
  expectedPosition,
  decideCorrection,
  nextHostId,
  resumePosition,
} from '../../src/lib/room-logic.ts';

const entry = (key, byId) => ({ key, video: { id: key, title: key, author_name: '', thumbnail_url: '' }, byId, byName: byId, at: 0 });

test('room codes use the unambiguous alphabet and honor the RNG', () => {
  assert.equal(generateRoomCode(() => 0), 'AAAAAA');
  assert.equal(generateRoomCode(() => 0.99999), '999999');
  const code = generateRoomCode();
  assert.equal(code.length, 6);
  assert.ok([...code].every((ch) => ROOM_CODE_ALPHABET.includes(ch)));
  assert.ok(!/[O01I]/.test(code));
});

test('room code normalization and validation', () => {
  assert.equal(normalizeRoomCode(' ab-c12x '), 'ABC12X');
  assert.equal(normalizeRoomCode('abcdefg'), 'ABCDEF');
  assert.ok(isValidRoomCode('ABC234'));
  assert.ok(!isValidRoomCode('ABC23'));
  assert.ok(!isValidRoomCode('ABO234'));
  assert.ok(!isValidRoomCode('abc234'));
});

test('display names are trimmed, collapsed and capped', () => {
  assert.equal(cleanDisplayName('  Ada   Lovelace '), 'Ada Lovelace');
  assert.equal(cleanDisplayName('   ', 'Guest 42'), 'Guest 42');
  assert.equal(cleanDisplayName('x'.repeat(40)).length, 24);
});

test('upcoming counting respects the current track', () => {
  const queue = [entry('a', 'u1'), entry('b', 'u2'), entry('c', 'u1'), entry('d', 'u1'), entry('e', 'u2')];
  assert.equal(countUpcoming(queue, 'u1', 'a'), 2); // a is playing, c+d wait
  assert.equal(countUpcoming(queue, 'u1', 'c'), 1);
  assert.equal(countUpcoming(queue, 'u1', null), 3); // idle: everything counts
  assert.equal(countUpcoming(queue, 'u2', 'e'), 0);
});

test('the 5-song cap frees slots as songs play', () => {
  const queue = Array.from({ length: 7 }, (_, i) => entry('k' + i, 'u1'));
  assert.equal(countUpcoming(queue, 'u1', 'k0'), 6);
  assert.equal(allowedAddCount(queue, 'u1', 'k0', 3), 0);
  assert.equal(allowedAddCount(queue, 'u1', 'k1', 3), 0); // still 5 waiting
  assert.equal(allowedAddCount(queue, 'u1', 'k2', 3), 1); // one played, one slot free
  assert.equal(allowedAddCount(queue, 'u2', 'k2', 9), MAX_UPCOMING_PER_PERSON);
});

test('clock offset uses the median sample', () => {
  const samples = [
    { t0: 1000, hostNow: 60000, t1: 1100 }, // offset 58950
    { t0: 2000, hostNow: 61010, t1: 2020 }, // offset 59000
    { t0: 3000, hostNow: 99999, t1: 9000 }, // wild outlier
  ];
  assert.equal(computeClockOffset(samples), 58950 + 50);
  assert.equal(computeClockOffset([]), 0);
});

test('expected position extrapolates only while playing', () => {
  const beat = { key: 'a', pos: 30, playing: true, hostNow: 10000 };
  assert.equal(expectedPosition(beat, 12500), 32.5);
  assert.equal(expectedPosition({ ...beat, playing: false }, 99999), 30);
  assert.equal(expectedPosition(beat, 5000), 30); // never backwards
});

test('correction: wrong track rebuilds, drift seeks, play state follows', () => {
  const queue = [entry('a', 'u1'), entry('b', 'u2')];
  const base = { beat: { key: 'b', pos: 10, playing: true, hostNow: 0 }, expected: 12, queue, suppressUntil: 0, now: 1000, offsetReady: true, loading: false };
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'a', stateTime: 12, statePlaying: true }), { kind: 'playqueue', index: 1, positionSec: 12 });
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'b', stateTime: 20, statePlaying: true }), { kind: 'seek', positionSec: 12 });
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'b', stateTime: 20, statePlaying: true, loading: true }), { kind: 'none' });
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'b', stateTime: 12, statePlaying: false }), { kind: 'play' });
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'b', stateTime: 12, statePlaying: true, suppressUntil: 2000 }), { kind: 'none' });
  assert.deepEqual(decideCorrection({ ...base, stateKey: 'b', stateTime: 30, statePlaying: true, offsetReady: false }), { kind: 'none' });
  assert.deepEqual(decideCorrection({ ...base, beat: { key: null, pos: 0, playing: false, hostNow: 0 }, stateKey: 'a', stateTime: 0, statePlaying: true }), { kind: 'pause' });
});

test('correction: play-state mismatch outranks drift (host pause/resume)', () => {
  const queue = [entry('a', 'u1'), entry('b', 'u2')];
  const base = { queue, suppressUntil: 0, now: 1000, offsetReady: true, loading: false };
  // Host paused at 10s; guest kept playing to 25s. Must pause, not seek —
  // seeking first loops the same seconds forever.
  const pausedBeat = { key: 'b', pos: 10, playing: false, hostNow: 5000 };
  assert.deepEqual(
    decideCorrection({ ...base, beat: pausedBeat, expected: 10, stateKey: 'b', stateTime: 25, statePlaying: true }),
    { kind: 'pause' },
  );
  // Both paused but at different positions: now drift may seek silently.
  assert.deepEqual(
    decideCorrection({ ...base, beat: pausedBeat, expected: 10, stateKey: 'b', stateTime: 25, statePlaying: false }),
    { kind: 'seek', positionSec: 10 },
  );
  // Host resumed and is at 40s; guest still paused at 10s. Must play, not seek.
  const playingBeat = { key: 'b', pos: 10, playing: true, hostNow: 5000 };
  assert.deepEqual(
    decideCorrection({ ...base, beat: playingBeat, expected: 40, stateKey: 'b', stateTime: 10, statePlaying: false }),
    { kind: 'play' },
  );
  // While buffering, neither pause nor seek is forced.
  assert.deepEqual(
    decideCorrection({ ...base, beat: pausedBeat, expected: 10, stateKey: 'b', stateTime: 25, statePlaying: true, loading: true }),
    { kind: 'none' },
  );
});

test('correction: personal hold suppresses every forced playback change', () => {
  const queue = [entry('a', 'u1'), entry('b', 'u2')];
  const base = { queue, suppressUntil: 0, now: 1000, offsetReady: true, loading: false, personalHold: true };
  const playingBeat = { key: 'b', pos: 10, playing: true, hostNow: 5000 };
  // Wrong track (host skipped while held): stay paused on the old track.
  assert.deepEqual(
    decideCorrection({ ...base, beat: playingBeat, expected: 40, stateKey: 'a', stateTime: 10, statePlaying: false }),
    { kind: 'none' },
  );
  // Play-state mismatch (host playing, guest held-paused): do not restart.
  assert.deepEqual(
    decideCorrection({ ...base, beat: playingBeat, expected: 40, stateKey: 'b', stateTime: 10, statePlaying: false }),
    { kind: 'none' },
  );
  // Drift while both paused: do not seek under a held guest.
  const pausedBeat = { key: 'b', pos: 10, playing: false, hostNow: 5000 };
  assert.deepEqual(
    decideCorrection({ ...base, beat: pausedBeat, expected: 10, stateKey: 'b', stateTime: 25, statePlaying: false }),
    { kind: 'none' },
  );
  // Host idle-empty: do not force-pause either (already paused locally).
  assert.deepEqual(
    decideCorrection({ ...base, beat: { key: null, pos: 0, playing: false, hostNow: 0 }, expected: 0, stateKey: 'a', stateTime: 0, statePlaying: false }),
    { kind: 'none' },
  );
});

test('resume position clamps the host position inside the track', () => {
  assert.equal(resumePosition(37.5, 200), 37.5);
  assert.equal(resumePosition(250, 200), 199); // extrapolation past the end (stale beat)
  assert.equal(resumePosition(-3, 200), 0);
  assert.equal(resumePosition(125), 125); // unknown duration: no clamp beyond 0
  assert.equal(resumePosition(Number.NaN, 200), 0);
});

test('host succession picks the earliest joiner, not the departed host', () => {
  const members = [{ id: 'host', seq: 0 }, { id: 'late', seq: 3 }, { id: 'early', seq: 1 }, { id: 'mid', seq: 2 }];
  assert.equal(nextHostId(members, 'host'), 'early');
  assert.equal(nextHostId(members, 'early'), 'host');
  assert.equal(nextHostId([{ id: 'host', seq: 0 }], 'host'), null);
  assert.equal(nextHostId([{ id: 'b' }, { id: 'a' }], 'host'), 'a'); // unknown seqs fall back to id order
});
