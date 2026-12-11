import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateVotes,
  clearLyricsDismissal,
  dismissLyrics,
  feedbackKey,
  isPromotedLyrics,
  lyricsTextKey,
  recordLyricsVote,
  sanitizeLyricLines,
  shouldApplyShared,
} from '../../src/lib/lyrics-share-logic.ts';

const lines = [
  { time: 1, text: 'Hello world', words: [{ time: 1, text: 'Hello' }, { time: 1.5, text: 'world' }] },
  { time: 3, text: 'Second line' },
];

test('lyrics text key is stable for the same words and changes with the text', () => {
  const retimed = lines.map((line) => ({ time: line.time + 10, text: line.text }));
  assert.equal(lyricsTextKey(lines), lyricsTextKey(retimed), 'timing does not affect identity');
  assert.notEqual(lyricsTextKey(lines), lyricsTextKey([{ time: 0, text: 'Different words' }]));
  assert.equal(lyricsTextKey(lines), lyricsTextKey(lines));
});

test('vote aggregation and promotion thresholds', () => {
  assert.deepEqual(aggregateVotes([1, 1, -1, 0, 1]), { up: 3, down: 1 });
  assert.equal(isPromotedLyrics({ up: 0, down: 0 }), false);
  assert.equal(isPromotedLyrics({ up: 2, down: 0 }), false); // too few votes yet
  assert.equal(isPromotedLyrics({ up: 3, down: 0 }), true);
  assert.equal(isPromotedLyrics({ up: 4, down: 1 }), true); // 80% positive
  assert.equal(isPromotedLyrics({ up: 3, down: 1 }), false); // 75% is not consistent enough
  assert.equal(isPromotedLyrics({ up: 1, down: 4 }), false);
});

test('shared copy applies only when net-positive and not rejected by this listener', () => {
  const good = { up: 3, down: 1 };
  assert.equal(shouldApplyShared({ aggregate: good, myVote: 0, dismissed: false }), true);
  assert.equal(shouldApplyShared({ aggregate: { up: 1, down: 1 }, myVote: 0, dismissed: false }), false);
  assert.equal(shouldApplyShared({ aggregate: { up: 9, down: 0 }, myVote: -1, dismissed: false }), false, 'my downvote opts me out');
  assert.equal(shouldApplyShared({ aggregate: good, myVote: 0, dismissed: true }), false, 'dismissed stays on normal lyrics');
  assert.equal(shouldApplyShared({ aggregate: good, myVote: 1, dismissed: true }), false);
});

test('feedback record: downvote dismisses, dismissal is clearable on regenerate', () => {
  const key = feedbackKey('video12345', 'abc');
  let state = recordLyricsVote({}, key, 1);
  assert.deepEqual(state[key], { vote: 1, dismissed: false });
  state = recordLyricsVote(state, key, -1);
  assert.deepEqual(state[key], { vote: -1, dismissed: true }, 'downvote reverts to normal lyrics');
  state = dismissLyrics(state, key);
  assert.equal(state[key].dismissed, true);
  state = clearLyricsDismissal(state, key);
  assert.deepEqual(state[key], { vote: -1 }, 'regenerating clears dismissal but keeps the vote history');
  // Immutability: earlier states are untouched.
  const original = { [key]: { vote: 1 } };
  recordLyricsVote(original, key, -1);
  assert.equal(original[key].vote, 1);
});

test('sanitizeLyricLines accepts valid payloads and rejects junk', () => {
  assert.deepEqual(sanitizeLyricLines(lines), lines);
  assert.equal(sanitizeLyricLines(null), null);
  assert.equal(sanitizeLyricLines([]), null);
  assert.equal(sanitizeLyricLines([{ time: 'x', text: 'a' }]), null);
  assert.equal(sanitizeLyricLines([{ time: 1, text: 'a', words: [{ time: 1 }] }]), null);
  const stripped = sanitizeLyricLines([{ time: 1, text: 'a', words: [{ time: 1, text: 'a', endTime: 2, extra: 1 }] }]);
  assert.deepEqual(stripped[0].words, [{ time: 1, text: 'a', endTime: 2 }]);
});
