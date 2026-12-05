import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyWordBoundaries } from '../word-boundaries.mjs';

const wordsFor = text => [...text.matchAll(/\w+/g)];
const tokensFor = text => [...text.toLowerCase()];
const boundary = (text, time) => ({ text, time, endTime: time + 0.2, confidence: 0.9 });

test('uses the boundary of a misheard word between two matching anchors', () => {
  const [line] = applyWordBoundaries([{ time: 1, text: 'We sing, together' }],
    [boundary('We', 1), boundary('sink', 1.3), boundary('together', 1.6)], wordsFor, tokensFor);
  assert.deepEqual(line.words.map(word => word.time), [1, 1.3, 1.6]);
  assert.equal(line.words.map(word => word.text).join(''), 'We sing, together');
});

test('leaves line timing intact when a word boundary is missing', () => {
  const [line] = applyWordBoundaries([{ time: 1, text: 'We sing together' }],
    [boundary('We', 1), boundary('together', 1.6)], wordsFor, tokensFor);
  assert.equal(line.words, undefined);
});
