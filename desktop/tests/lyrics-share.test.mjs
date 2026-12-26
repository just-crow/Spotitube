import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateVotes,
  clearLyricsDismissal,
  compareSharedLyrics,
  dismissLyrics,
  feedbackKey,
  isBetterSharedLyrics,
  isPromotedLyrics,
  lyricsQualityScore,
  lyricsRatingScore,
  lyricsTextKey,
  lyricsTimingCoverage,
  lyricsVariantKey,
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

test('variant key identifies one timing of a text', () => {
  const retimed = lines.map((line) => ({ ...line, time: line.time + 10 }));
  assert.equal(lyricsVariantKey(lines), lyricsVariantKey(lines), 'stable for identical timings');
  assert.notEqual(lyricsVariantKey(lines), lyricsVariantKey(retimed), 'different timings are different variants');
  assert.equal(lyricsTextKey(lines), lyricsTextKey(retimed), 'text identity ignores timing');
});

test('timing coverage counts word-timed lines and words', () => {
  assert.deepEqual(lyricsTimingCoverage(lines), { lyricLines: 2, timedLines: 1, timedWords: 2, totalWords: 4 });
  const full = lines.map((line) => line.words ? line : { ...line, words: [{ time: line.time, text: 'Second' }, { time: 3.5, text: 'line' }] });
  assert.deepEqual(lyricsTimingCoverage(full), { lyricLines: 2, timedLines: 2, timedWords: 4, totalWords: 4 });
});

const candidate = (variantKey, timed, aggregate = { up: 3, down: 0 }, createdAt = '2026-01-01') => ({
  variantKey,
  lines: Array.from({ length: 3 }, (_, i) => ({
    time: i * 10,
    text: `Line ${i}`,
    ...(i < timed ? { words: [{ time: i * 10, text: 'Line' }, { time: i * 10 + 1, text: `${i}` }] } : {}),
  })),
  aggregate,
  promoted: isPromotedLyrics(aggregate),
  createdAt,
});

test('a better shared variant is recommended over the one in use', () => {
  const current = candidate('v1', 1);
  const moreLines = candidate('v2', 3);
  assert.equal(isBetterSharedLyrics(moreLines, current), true, 'more word-timed lines wins');
  assert.equal(isBetterSharedLyrics(current, moreLines), false, 'worse coverage never wins');
  assert.equal(isBetterSharedLyrics(candidate('v1', 1), current), false, 'same variant is not a recommendation');
  assert.equal(isBetterSharedLyrics(moreLines, candidate('v3', 1)), true, 'still better than another partial copy');
});

test('recommendation requires a concrete, trusted improvement', () => {
  const current = candidate('v1', 2, { up: 1, down: 0 }); // unpromoted, equal coverage below
  assert.equal(isBetterSharedLyrics(candidate('v2', 2, { up: 3, down: 0 }), current), true, 'promoted beats unpromoted at equal coverage');
  assert.equal(isBetterSharedLyrics(candidate('v2', 2, { up: 2, down: 0 }), current), false, 'one extra vote alone is not a recommendation');
  assert.equal(isBetterSharedLyrics(candidate('v2', 3, { up: 0, down: 4 }), candidate('v1', 1)), false, 'voted-down copies are never recommended');
  const promotedCurrent = candidate('v1', 2, { up: 3, down: 0 });
  assert.equal(isBetterSharedLyrics(candidate('v2', 2, { up: 8, down: 0 }), promotedCurrent), true, 'more trusted promoted copy wins at equal coverage');
  assert.equal(isBetterSharedLyrics(candidate('v2', 2, { up: 3, down: 0 }, '2027-01-01'), promotedCurrent), false, 'newer alone is not better');
});

test('shared variants sort by combined coverage+rating quality', () => {
  const partialPromoted = candidate('a', 1, { up: 5, down: 0 });
  const fullUnpromoted = candidate('b', 3, { up: 1, down: 0 });
  const fullPromoted = candidate('c', 3, { up: 4, down: 0 });
  const ranked = [fullUnpromoted, partialPromoted, fullPromoted].sort(compareSharedLyrics).map((item) => item.variantKey);
  assert.deepEqual(ranked, ['c', 'b', 'a'], 'full coverage beats partial coverage even when the partial copy is promoted');
});

test('rating score rewards both ratio and vote count (Wilson lower bound)', () => {
  assert.equal(lyricsRatingScore({ up: 0, down: 0 }), 0);
  assert.ok(lyricsRatingScore({ up: 1, down: 0 }) > 0);
  assert.ok(lyricsRatingScore({ up: 3, down: 0 }) > lyricsRatingScore({ up: 1, down: 0 }), 'more votes at the same ratio is better');
  assert.ok(lyricsRatingScore({ up: 20, down: 0 }) > lyricsRatingScore({ up: 3, down: 0 }));
  assert.ok(lyricsRatingScore({ up: 3, down: 1 }) < lyricsRatingScore({ up: 3, down: 0 }), 'downvotes hurt');
  assert.ok(lyricsRatingScore({ up: 0, down: 5 }) < 0.05);
});

test('someone else\'s timing is recommended over your own generated one', () => {
  const own = candidate('own', 3, { up: 0, down: 0 }); // your generation, never rated
  assert.equal(isBetterSharedLyrics(candidate('other', 3, { up: 1, down: 0 }), own), true,
    'equal alignment but better rated (someone else\'s) beats yours');
  assert.equal(isBetterSharedLyrics(candidate('other', 3, { up: 0, down: 0 }), own), false,
    'identical coverage, no rating advantage: no recommendation');
  const ownPartial = candidate('own', 1, { up: 3, down: 0 });
  assert.equal(isBetterSharedLyrics(candidate('other', 3, { up: 1, down: 0 }), ownPartial), true,
    'more aligned lines beats yours even with fewer votes');
});

test('rating can compensate for slightly fewer aligned lines, but not weak ratings', () => {
  const ownFull = candidate('own', 3, { up: 0, down: 0 });
  assert.equal(isBetterSharedLyrics(candidate('other', 2, { up: 20, down: 0 }), ownFull), true,
    '2/3 lines but overwhelmingly better rated outscores your unrated full coverage');
  assert.equal(isBetterSharedLyrics(candidate('other', 2, { up: 1, down: 0 }), ownFull), false,
    '2/3 lines with a single vote does not beat your full coverage');
  assert.ok(lyricsQualityScore(candidate('x', 3, { up: 0, down: 0 })) > lyricsQualityScore(candidate('y', 1, { up: 3, down: 0 })),
    'coverage dominates at equal-ish ratings (65/35 weighting)');
});

test('feedback keys can be scoped to a variant without breaking legacy keys', () => {
  assert.equal(feedbackKey('vid', 'txt'), 'vid|txt');
  assert.equal(feedbackKey('vid', 'txt', 'v2'), 'vid|txt|v2');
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
