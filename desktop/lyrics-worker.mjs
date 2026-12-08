import { parentPort, workerData } from 'node:worker_threads';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ort from 'onnxruntime-node';
import { fileURLToPath } from 'node:url';
import { decodeAudio, emissionFrames } from './lyrics-audio.mjs';
import { wordsFor, tokensFor } from './lyrics-text.mjs';
import { alignLines } from './lyrics-align.mjs';
import { applyWordBoundaries } from './word-boundaries.mjs';

async function generate({ model, audio, lines, whisper, offset = 0 }) {
  const pcm = await decodeAudio(audio);
  const session = await ort.InferenceSession.create(model, { intraOpNumThreads: 2, interOpNumThreads: 1 });
  let frames;
  try {
    frames = await emissionFrames({ session, pcm,
      onProgress: progress => parentPort.postMessage({ progress }) });
  } finally { await session.release(); }
  const shift = Number.isFinite(lines[0]?.time) ? Number(offset) || 0 : 0;
  const { lines: timed, timedCount } = alignLines({ frames, lines, wordsFor, tokensFor,
    durationSeconds: pcm.length / 16000, offset: shift });
  if (!timedCount) throw new Error('No reliable word timings found.');
  if (!whisper || timed.every(line => line.words?.length || !wordsFor(line.text).length)) return timed;
  parentPort.postMessage({ stage: 'Checking word boundaries with Whisper' });
  try {
    const script = fileURLToPath(new URL('./whisper-boundaries.py', import.meta.url))
      .replace('app.asar', 'app.asar.unpacked');
    const { stdout } = await promisify(execFile)(whisper.python, [script, whisper.model, audio],
      { timeout: 900_000, maxBuffer: 8_000_000, windowsHide: true });
    return applyWordBoundaries(timed, JSON.parse(stdout), wordsFor, tokensFor, shift);
  } catch {
    return timed;
  }
}
generate(workerData).then(lines => parentPort.postMessage({ lines }), error => parentPort.postMessage({ error: error.message }));
