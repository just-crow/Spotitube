import { parentPort, workerData } from 'node:worker_threads';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ort from 'onnxruntime-node';
import ffmpeg from 'ffmpeg-static';
import { fileURLToPath } from 'node:url';
import { applyWordBoundaries } from './word-boundaries.mjs';

const labels = "-aienoutsrmkldghybpwcvjzf'qx";
const cyrillic = Object.fromEntries(Array.from('абвгдђежзијклљмнњопрстћуфхцчџш', (letter, i) =>
  [letter, 'a b v g d dj e z z i j k l lj m n nj o p r s t c u f h c c dz s'.split(' ')[i]]));
const wordsFor = text => [...text.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu)];
const tokensFor = text => [...[...text.toLowerCase()].map(c => cyrillic[c] ?? c).join('')
  .replaceAll('đ', 'dj').replaceAll('’', "'").normalize('NFD')].map(c => labels.indexOf(c)).filter(i => i > 0);

function align(frames, tokens) {
  const count = tokens.length * 2 + 1;
  if (!tokens.length || !frames.length || frames.length * count > 80_000_000) return;
  const stride = Math.ceil(count / 4);
  const choices = new Uint8Array(frames.length * stride);
  let previous = new Float32Array(count).fill(-Infinity);
  let current = previous.slice();
  previous[0] = 0;
  frames.forEach((frame, index) => {
    for (let i = 0; i < count; i++) {
      const token = tokens[i >> 1];
      let step = 0, best = previous[i];
      if (previous[i - 1] > best) { step = 1; best = previous[i - 1]; }
      if (i > 1 && i % 2 && token !== tokens[(i >> 1) - 1] && previous[i - 2] > best) {
        step = 2; best = previous[i - 2];
      }
      current[i] = best + frame[i % 2 ? token : 0];
      choices[index * stride + (i >> 2)] |= step << ((i % 4) * 2);
    }
    [previous, current] = [current, previous];
  });
  let state = previous[count - 1] >= previous[count - 2] ? count - 1 : count - 2;
  if (!Number.isFinite(previous[state])) return;
  const spans = tokens.map(() => ({ start: 0, end: 0, score: 0 }));
  for (let i = frames.length - 1; i >= 0; i--) {
    if (state % 2) {
      const span = spans[state >> 1];
      span.start = i;
      span.end ||= i + 1;
      span.score += frames[i][tokens[state >> 1]];
    }
    state -= (choices[i * stride + (state >> 2)] >> ((state % 4) * 2)) & 3;
  }
  return spans;
}

const confident = spans => spans?.length && spans.reduce((sum, span) =>
  sum + span.score / (span.end - span.start), 0) / spans.length >= -4;

async function generate({ model, audio, lines, whisper }) {
  const exe = ffmpeg.replace('app.asar', 'app.asar.unpacked');
  const { stdout } = await promisify(execFile)(exe, ['-nostdin', '-v', 'error', '-i', audio, '-t', '901',
    '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 60_000_000, timeout: 120_000 });
  const pcm = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
  if (pcm.length > 900 * 16000) throw new Error('Tracks over 15 minutes are unsupported.');
  const session = await ort.InferenceSession.create(model, { intraOpNumThreads: 2, interOpNumThreads: 1 });
  const frames = [];
  try {
    for (let offset = 0; offset < pcm.length; offset += 160000) {
      if (offset && pcm.length - offset <= 32000) break;
      let chunk = pcm.subarray(offset, offset + 192000);
      if (chunk.length < 400) { const padded = new Float32Array(400); padded.set(chunk); chunk = padded; }
      const { emission } = await session.run({ wav: new ort.Tensor('float32', chunk, [1, chunk.length]) });
      const start = offset / 320;
      frames.length = Math.min(frames.length, start + (offset ? 50 : 0));
      for (let i = frames.length - start; i < emission.dims[1]; i++) frames.push(emission.data.subarray(i * 29, (i + 1) * 29));
      parentPort.postMessage({ progress: Math.min(1, (offset + chunk.length) / pcm.length) });
    }
  } finally { await session.release(); }
  const entries = lines.map(line => ({ ...line, wordsFound: wordsFor(line.text) }));
  const groups = entries.map(line => line.wordsFound.map(word => tokensFor(word[0])));
  const plain = !Number.isFinite(lines[0].time);
  const all = plain ? align(frames, groups.flat(2)) : undefined;
  if (plain && !all) throw new Error('Could not align the lyrics to this recording.');
  let cursor = 0, previous = 0;
  const timed = entries.map(({ wordsFound, ...line }, index) => {
    const target = groups[index].flat();
    let spans, from = 0;
    if (plain) {
      spans = all.slice(cursor, cursor += target.length);
      if (!confident(spans) || spans.at(-1).end - spans[0].start > 750) throw new Error('Could not place every line confidently.');
      line.time = spans[0].start / 50;
    } else if (!line.words?.length && target.length) {
      const end = lines.slice(index + 1).find(next => next.time > line.time)?.time ?? line.time + 8;
      for (const pad of [0.25, 1.5]) {
        from = Math.min(frames.length, Math.max(previous, Math.floor((line.time - pad) * 50)));
        const to = Math.floor(Math.min(end + pad, line.time + 15) * 50);
        spans = align(frames.slice(from, to), target);
        if (confident(spans)) break;
      }
      if (!confident(spans)) return line;
    }
    if (!spans?.length || groups[index].some(group => !group.length)) return line;
    previous = from + spans.at(-1).end;
    let token = 0;
    line.words = wordsFound.map((word, i) => ({
      text: line.text.slice(i ? word.index : 0, wordsFound[i + 1]?.index),
      time: (from + spans[token].start) / 50,
      endTime: (from + spans[(token += groups[index][i].length) - 1].end) / 50,
    }));
    return line;
  });
  if (!whisper || timed.every(line => line.words?.length || !wordsFor(line.text).length)) return timed;
  parentPort.postMessage({ stage: 'Checking word boundaries with Whisper' });
  try {
    const script = fileURLToPath(new URL('./whisper-boundaries.py', import.meta.url))
      .replace('app.asar', 'app.asar.unpacked');
    const { stdout } = await promisify(execFile)(whisper.python, [script, whisper.model, audio],
      { timeout: 900_000, maxBuffer: 8_000_000, windowsHide: true });
    return applyWordBoundaries(timed, JSON.parse(stdout), wordsFor, tokensFor);
  } catch {
    return timed;
  }
}
generate(workerData).then(lines => parentPort.postMessage({ lines }), error => parentPort.postMessage({ error: error.message }));
