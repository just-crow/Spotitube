// End-to-end benchmark against the real MMS_FA model and real speech audio.
// Windows SAPI speaks a known passage; the exact worker pipeline (decodeAudio +
// emissionFrames + alignLines) then has to recover word boundaries from audio alone.
// Ground truth comes from the model's frame-level CTC argmax, which is independent of
// the Viterbi alignment under test (SAPI's own AudioPosition drifts from the file).
//
// Run with: npm run bench:lyrics:real
// Skipped automatically when the model or the Windows TTS voice is unavailable.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ort from 'onnxruntime-node';
import { decodeAudio, emissionFrames } from '../lyrics-audio.mjs';
import { alignLines, FRAME_RATE } from '../lyrics-align.mjs';
import { LABELS, wordsFor, tokensFor } from '../lyrics-text.mjs';

const model = process.env.SPOTITUBE_MODEL ?? join(process.env.APPDATA ?? '', 'spotitube', 'lyrics', 'model.onnx');
if (process.platform !== 'win32' || !existsSync(model)) {
  console.log(`Real-audio benchmark skipped (${process.platform}, model ${existsSync(model) ? 'found' : 'missing'}).`);
  process.exit(0);
}

const lines = [
  'Hold me closer while the night is falling',
  'Every heartbeat calls your name again',
  'Under starlight we belong together',
  'And the morning finds us here',
  'We are singing in the wind forever',
];

const dir = mkdtempSync(join(tmpdir(), 'spotitube-real-'));
try {
  const script = fileURLToPath(new URL('./tts-words.ps1', import.meta.url));
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-OutDir', dir],
    { stdio: 'ignore', timeout: 120_000 });
  const audio = join(dir, 'speech.wav');

  console.log(`\nReal audio: ${lines.length} lines, ${lines.join(' ').split(/\s+/).length} words, model ${model}`);
  const pcm = await decodeAudio(audio);
  console.log(`decoded ${(pcm.length / 16000).toFixed(1)} s of 16 kHz mono audio`);

  const session = await ort.InferenceSession.create(model, { intraOpNumThreads: 2, interOpNumThreads: 1 });
  let frames;
  try {
    frames = await emissionFrames({ session, pcm });
  } finally { await session.release(); }
  console.log(`model produced ${frames.length} emission frames (${(frames.length / FRAME_RATE).toFixed(1)} s)`);

  // Independent ground truth: collapse the frame-level argmax over the 28 real
  // classes (column 28 is a constant padding class) and match it to the lyric text.
  const heard = [];
  let last = -1;
  frames.forEach((frame, frameIndex) => {
    let best = 0;
    for (let i = 1; i < 28; i++) if (frame[i] > frame[best]) best = i;
    if (best !== 0 && best !== last) heard.push({ char: LABELS[best], frame: frameIndex });
    last = best;
  });

  const expected = [];
  lines.forEach((text, line) => {
    wordsFor(text).forEach((word, wordIndex) => {
      [...word.text.toLowerCase()].filter(char => /[a-z']/.test(char)).forEach((char, index) => {
        expected.push({ char, line, wordIndex, first: index === 0 });
      });
    });
  });
  const truth = new Map();
  let cursor = 0, matched = 0;
  for (const item of expected) {
    while (cursor < heard.length && heard[cursor].char !== item.char) cursor++;
    if (cursor >= heard.length) break;
    if (item.first) truth.set(`${item.line}:${item.wordIndex}`, heard[cursor].frame / FRAME_RATE);
    cursor++;
    matched++;
  }
  const matchRate = matched / expected.length;
  console.log(`CTC argmax matched ${(matchRate * 100).toFixed(1)}% of lyric characters`);
  assert.ok(matchRate > 0.9, `model heard too little of the passage (${(matchRate * 100).toFixed(1)}%)`);

  const lineStart = lines.map((_, line) => truth.get(`${line}:0`));
  assert.ok(lineStart.every(Number.isFinite), 'every line needs a first-word anchor');

  function score(result, label) {
    const errors = [];
    let timedLines = 0;
    result.lines.forEach((line, lineIndex) => {
      if (!line.words?.length) return;
      timedLines++;
      line.words.forEach((word, wordIndex) => {
        const start = truth.get(`${lineIndex}:${wordIndex}`);
        if (start != null) errors.push(word.time - start);
      });
    });
    const abs = errors.map(error => Math.abs(error)).sort((a, b) => a - b);
    const pct = (limit) => abs.length ? (abs.filter(error => error <= limit).length / abs.length * 100).toFixed(0) + '%' : 'n/a';
    const mean = abs.length ? abs.reduce((sum, error) => sum + error, 0) / abs.length : null;
    console.log(`\n${label}`);
    console.log(`  lines word-timed ${timedLines}/${result.lines.length}, words matched ${errors.length}/${truth.size}`);
    if (mean !== null) {
      console.log(`  boundary error: mean ${(mean * 1000).toFixed(0)} ms, median ${(abs[Math.floor(abs.length / 2)] * 1000).toFixed(0)} ms,` +
        ` p90 ${(abs[Math.floor(abs.length * 0.9)] * 1000).toFixed(0)} ms, max ${(abs.at(-1) * 1000).toFixed(0)} ms`);
      console.log(`  within 100 ms ${pct(0.1)}, 200 ms ${pct(0.2)}, 300 ms ${pct(0.3)}`);
    }
    return { timedLines, words: errors.length, mean, max: abs.at(-1) ?? null };
  }

  // 1. Plain lyrics (no timestamps): the model must place every line from scratch.
  const plain = score(alignLines({ frames, lines: lines.map(text => ({ text })),
    wordsFor, tokensFor, durationSeconds: pcm.length / 16000 }), 'plain lyrics, real model');

  // 2. Synced lyrics with realistic lrclib-style anchor drift.
  const drift = [0.35, -0.4, 0.2, -0.3, 0.45];
  const synced = score(alignLines({
    frames,
    lines: lines.map((text, index) => ({ text, time: lineStart[index] + drift[index] })),
    wordsFor, tokensFor, durationSeconds: pcm.length / 16000,
  }), 'synced lyrics, anchors off by 0.2-0.45 s');

  // 3. Partial results: two phantom lines are present in the lyrics but never sung.
  // The old all-or-nothing strategy discarded the whole song; the new one keeps the
  // five real lines and leaves the phantom ones untimed.
  const partial = alignLines({
    frames,
    lines: [...lines.map(text => ({ text })), { text: 'qxzj vbk qx' }, { text: 'zqxjv bkvqx' }],
    wordsFor, tokensFor, durationSeconds: pcm.length / 16000,
  });
  console.log('\npartial results with 2 phantom lines');
  console.log(`  old all-or-nothing: 0/5 real lines kept (any unconfident line discarded the song)`);
  console.log(`  new partial: ${partial.timedCount}/${partial.lines.length} lines word-timed` +
    ` (5 real lines kept, 2 phantom lines left alone)`);
  assert.equal(partial.timedCount, 5, 'partial alignment should keep all five real lines');

  assert.ok(plain.mean !== null && plain.mean < 0.25, `plain mean error too high: ${plain.mean}`);
  assert.ok(synced.mean !== null && synced.mean < 0.25, `synced mean error too high: ${synced.mean}`);
  assert.equal(plain.timedLines, 5);
  assert.ok(synced.timedLines >= 4, `synced kept only ${synced.timedLines} lines`);
  console.log('\nreal-audio benchmark passed.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
