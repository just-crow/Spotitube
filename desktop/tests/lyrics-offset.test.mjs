import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { readOffset, writeOffset } from '../../src/lib/lyrics-offset.ts';

const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => { store.delete(key); },
  clear: () => store.clear(),
};

beforeEach(() => store.clear());

test('unknown tracks start at zero', () => {
  assert.equal(readOffset('dQw4w9WgXcQ'), 0);
});

test('round-trips an offset rounded to 0.1 s', () => {
  writeOffset('dQw4w9WgXcQ', 0.34);
  assert.equal(readOffset('dQw4w9WgXcQ'), 0.3);
  writeOffset('dQw4w9WgXcQ', -0.36);
  assert.equal(readOffset('dQw4w9WgXcQ'), -0.4);
});

test('reset removes the entry instead of storing zero', () => {
  writeOffset('abc', 0.8);
  writeOffset('abc', 0);
  assert.equal(readOffset('abc'), 0);
  assert.equal(store.get('spotitube-lyrics-offset'), '{}');
});

test('keeps offsets independent per track', () => {
  writeOffset('one', 0.5);
  writeOffset('two', -1.2);
  assert.equal(readOffset('one'), 0.5);
  assert.equal(readOffset('two'), -1.2);
});

test('evicts the oldest entries beyond 500 tracks', () => {
  const realNow = Date.now;
  let now = 1000;
  Date.now = () => now++;
  try {
    for (let index = 0; index <= 500; index++) writeOffset('track-' + index, 0.5);
  } finally {
    Date.now = realNow;
  }
  assert.equal(readOffset('track-0'), 0);
  assert.equal(readOffset('track-1'), 0.5);
  assert.equal(readOffset('track-500'), 0.5);
});

test('corrupt storage falls back to zero and heals on the next write', () => {
  store.set('spotitube-lyrics-offset', '{not json');
  assert.equal(readOffset('abc'), 0);
  writeOffset('abc', 0.2);
  assert.equal(readOffset('abc'), 0.2);
});
