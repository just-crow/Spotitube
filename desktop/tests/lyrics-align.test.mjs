import assert from 'node:assert/strict';
import { test } from 'node:test';
import { align, confident, estimateLineTimes, alignLines, FRAME_RATE } from '../lyrics-align.mjs';
import { tokensFor, wordsFor } from '../lyrics-text.mjs';

// Synthetic emissions stand in for the ONNX model: the true token of each frame gets a
// strong log probability, everything else a weak one, with seeded noise on top.
export function mulberry32(seed) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/** Build frames that sing `tokens` starting at `startFrame`, 2 frames per token plus
 *  a blank between words, and return the frames plus each token's true frame span. */
export function synthesize(tokens, startFrame, random, width = 28) {
  const silent = () => { const frame = new Float32Array(width).fill(-5); frame[0] = -0.02; return frame; };
  const frames = [];
  const spans = [];
  for (const token of tokens) {
    spans.push({ start: frames.length, end: frames.length + 2 });
    for (let repeat = 0; repeat < 2; repeat++) {
      const frame = new Float32Array(width).fill(-5);
      frame[token] = -0.02;
      frames.push(frame);
    }
    frames.push(silent()); // blank between tokens
  }
  frames.length--; // no trailing blank needed
  const padded = [];
  for (let i = 0; i < startFrame; i++) padded.push(silent());
  // Noise jitter on emission strength so the search is not trivially perfect.
  return {
    frames: padded.concat(frames.map(frame => {
      if (random() < 0.1) return Float32Array.from(frame, value => value - random() * 0.5);
      return frame;
    })),
    spans: spans.map(span => ({ start: span.start + startFrame, end: span.end + startFrame })),
  };
}

const line = 'we are singing in the wind';
const tokens = tokensFor(line);

test('align recovers token frames through noise', () => {
  const random = mulberry32(7);
  const { frames, spans } = synthesize(tokens, 40, random);
  const result = align(frames, tokens);
  assert.ok(confident(result));
  for (const [recovered, truth] of [result, spans].reduce((all, _, index, [a, b]) =>
    index < a.length ? [...all, [a[index], b[index]]] : all, [])) {
    assert.ok(Math.abs(recovered.start - truth.start) <= 2, `${recovered.start} vs ${truth.start}`);
  }
});

test('estimateLineTimes distributes duration by token count and stays ordered', () => {
  const lines = [{ text: 'aa' }, { text: 'bbbb' }, { text: 'cc' }];
  const groups = lines.map(l => [tokensFor(l.text)]);
  const times = estimateLineTimes(lines, groups, 100);
  assert.equal(times.length, 3);
  assert.equal(times[0], 0);
  assert.ok(times[1] > times[0] && times[2] > times[1]);
  const long = estimateLineTimes(lines, groups, 100);
  assert.ok(long.every(time => time >= 0 && time <= 100));
});

test('a song with some unconfident lines keeps partial word timing instead of failing', () => {
  const random = mulberry32(11);
  const good = ['we are singing', 'in the wind', 'under starlight'];
  // Garbage lines share no acoustic tokens with the sung material.
  const lines = [{ text: 'qxzjv bkvqx' }, ...good.map(text => ({ text })), { text: 'qxzj vbk qx' }];
  // Build one recording where lines 2-4 are really sung and the others are noise.
  const { frames, spans } = synthesize(tokensFor(good.join(' ')), 20, random);
  const result = alignLines({ frames, lines, wordsFor,
    tokensFor, durationSeconds: frames.length / FRAME_RATE });
  assert.equal(result.timedCount, 3);
  assert.ok(!result.lines[0].words);
  assert.ok(!result.lines.at(-1).words);
  for (let index = 1; index <= 3; index++) {
    assert.ok(result.lines[index].words?.length, `line ${index} should have words`);
  }
  // Sung lines keep their original anchors in synced mode; plain mode gets aligned times.
  const plain = alignLines({ frames, lines: good.map(text => ({ text })), wordsFor,
    tokensFor, durationSeconds: frames.length / FRAME_RATE });
  assert.equal(plain.timedCount, 3);
  assert.ok(plain.lines.every((l, i) => Number.isFinite(l.time)));
  const truth = spans.map(span => span.start / FRAME_RATE);
  assert.ok(Math.abs(plain.lines[0].time - truth[0]) < 2);
});

test('windowed retries with the wider ladder recover lines old padding missed', () => {
  const random = mulberry32(23);
  const { frames } = synthesize(tokens, 90, random); // vocals start 1.8 s after the anchor
  const lines = [{ time: 0, text: line }];
  const result = alignLines({ frames, lines, wordsFor,
    tokensFor, durationSeconds: frames.length / FRAME_RATE });
  assert.ok(result.lines[0].words?.length, '3 s padding should reach vocals 1.8 s late');
});

test('per-track offset moves the search window and returns lyric coordinates', () => {
  const random = mulberry32(31);
  const { frames } = synthesize(tokens, 90, random); // vocals start at 1.8 s
  const lines = [{ time: 1.5, text: line }];
  const plain = alignLines({ frames, lines, wordsFor,
    tokensFor, durationSeconds: frames.length / FRAME_RATE });
  const shifted = alignLines({ frames, lines, wordsFor, tokensFor,
    durationSeconds: frames.length / FRAME_RATE, offset: 0.3 });
  assert.ok(plain.lines[0].words?.length);
  assert.ok(shifted.lines[0].words?.length);
  // The written timestamp is untouched; only the search anchor moved.
  assert.equal(shifted.lines[0].time, 1.5);
  const delta = plain.lines[0].words[0].time - shifted.lines[0].words[0].time;
  assert.ok(Math.abs(delta - 0.3) < 0.1, `expected a ~0.3 s difference, got ${delta}`);
});

test('plain lyrics ignore the per-track offset because they have no anchors', () => {
  const random = mulberry32(37);
  const { frames } = synthesize(tokens, 40, random);
  const lines = [{ text: line }];
  const plain = alignLines({ frames, lines, wordsFor,
    tokensFor, durationSeconds: frames.length / FRAME_RATE });
  const shifted = alignLines({ frames, lines, wordsFor, tokensFor,
    durationSeconds: frames.length / FRAME_RATE, offset: 2 });
  assert.deepEqual(shifted.lines[0].words, plain.lines[0].words);
  assert.equal(shifted.lines[0].time, plain.lines[0].time);
});

test('existing word timings are preserved and count as timed', () => {
  const lines = [{ time: 1, text: 'we are singing', words: [{ text: 'we ', time: 1, endTime: 1.4 }] }];
  const result = alignLines({ frames: [], lines, wordsFor,
    tokensFor, durationSeconds: 10 });
  assert.equal(result.timedCount, 1);
  assert.deepEqual(result.lines[0].words, lines[0].words);
});
