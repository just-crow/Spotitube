import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LABELS, romanizeWord, tokensFor, wordsFor } from '../lyrics-text.mjs';

test('every label character maps to a unique acoustic model column', () => {
  assert.equal(LABELS.length, 28); // blank + 24 vowels/consonants + apostrophe + q + x
  assert.equal(LABELS[0], '-');
  const letters = LABELS.slice(1);
  assert.ok(/^[a-z']+$/.test(letters));
  assert.equal(new Set(letters).size, letters.length);
  for (const char of letters) assert.equal(LABELS.indexOf(char) > 0, true);
});

test('romanizes Latin letters the NFD pass cannot reduce', () => {
  assert.equal(romanizeWord('café'), 'cafe');
  assert.equal(romanizeWord('łódź'), 'lodz');
  assert.equal(romanizeWord('yıldız'), 'yildiz');
  assert.equal(romanizeWord('ŠĐČĆŽ'), 'sdjccz');
  assert.equal(romanizeWord('Ærøskøbing'), 'aeroskobing');
  assert.equal(romanizeWord('Straße'), 'strasse');
});

test('romanizes Cyrillic with uroman digraphs instead of sound collisions', () => {
  assert.equal(romanizeWord('Привет'), 'privet');
  assert.equal(romanizeWord('шапка'), 'shapka');
  assert.equal(romanizeWord('жизнь'), 'zhizn');
  assert.equal(romanizeWord('чай'), 'chaj');
  assert.equal(romanizeWord('царь'), 'tsar');
  assert.equal(romanizeWord('южный'), 'yuzhnyj');
  assert.equal(romanizeWord('Ёлка'), 'yolka');
});

test('romanizes Greek, Hebrew and Arabic lyrics that used to yield no tokens', () => {
  assert.equal(romanizeWord('θάλασσα'), 'thalassa');
  assert.equal(romanizeWord('ψυχή'), 'psychi');
  assert.equal(romanizeWord('שלום'), 'shlvm');
  assert.equal(romanizeWord('مرحبا'), 'mrhba');
  assert.ok(tokensFor('θάλασσα').length > 0);
  assert.ok(tokensFor('שלום').length > 0);
  assert.ok(tokensFor('مرحبا').length > 0);
});

test('defers CJK and Thai to the Whisper boundary pass like before', () => {
  assert.equal(romanizeWord('寿司'), '');
  assert.equal(romanizeWord('สวัสดี'), '');
  assert.deepEqual(tokensFor('寿司'), []);
});

test('falls back to transliteration for scripts without an explicit table', () => {
  assert.ok(tokensFor('გამარჯობა').length > 0); // Georgian
  assert.ok(tokensFor('հայերեն').length > 0); // Armenian
  assert.ok(tokensFor('नमस्ते').length > 0); // Devanagari
});

test('unalignable words stay empty so lines skip them like before', () => {
  assert.equal(romanizeWord(''), '');
  assert.equal(romanizeWord('123'), '');
  assert.equal(romanizeWord('!!!'), '');
  assert.deepEqual(tokensFor('123'), []);
});

test('word segmentation keeps contractions and punctuation with the words', () => {
  const line = "We don't stop, šđčćž!";
  const words = wordsFor(line);
  assert.deepEqual(words.map(word => word.text), ["We", "don't", 'stop', 'šđčćž']);
  assert.deepEqual(words.map(word => line.slice(word.index, word.index + word.text.length)), words.map(word => word.text));
});

test('segments CJK text into per-character words so the Whisper pass can use them', () => {
  if (!('Segmenter' in Intl)) return;
  assert.deepEqual(wordsFor('これはペンです').map(word => word.text), ['これ', 'は', 'ペン', 'です']);
});
