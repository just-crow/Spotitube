import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLyricSample, reconcileLyricSample } from '../../src/lib/lyrics-clock.ts';
import { syncLyricAnimation } from '../../src/lib/lyrics-animation.ts';

const anchor = { time: 10, playing: true, at: 1000, version: 1 };

test('opening lyrics late or returning from the background immediately follows the live position', () => {
  const native = { time: 35, playing: true, positionVersion: 1, sampleAgeMs: 100 };
  for (const force of [false, true]) {
    const result = reconcileLyricSample(anchor, native, 26000, force);
    assert.equal(result.jumped, true);
    assert.equal(result.sample.time, 35.1);
  }
  assert.equal(reconcileLyricSample(anchor, { ...native, sampleAgeMs: 900 }, 26000, true), undefined);
});

test('a repeat or seek snaps backward, buffering freezes, and normal jitter stays smooth', () => {
  const seek = reconcileLyricSample(anchor, { time: 0, playing: true, positionVersion: 2 }, 1080, false);
  assert.equal(seek.sample.time, 0);
  const buffering = reconcileLyricSample(anchor, { time: 10.04, playing: true, loading: true, sampleAgeMs: 40, positionVersion: 1 }, 1080, false);
  assert.equal(readLyricSample(buffering.sample, 1180), 10.04);
  const jitter = reconcileLyricSample(anchor, { time: 10.11, playing: true, positionVersion: 1 }, 1080, false);
  assert.equal(jitter.jumped, false);
  assert.ok(Math.abs(jitter.sample.time - 10.085) < 0.001);
});

test('word fill resets on a backward seek and completes at its boundary', () => {
  const animation = { currentTime: 200, playState: 'running', pause() { this.playState = 'paused'; } };
  syncLyricAnimation(animation, -50, 200, true, false);
  assert.equal(animation.currentTime, 0);
  assert.equal(animation.playState, 'paused');
  syncLyricAnimation(animation, 200, 200, true, false);
  assert.equal(animation.currentTime, 200);
});
