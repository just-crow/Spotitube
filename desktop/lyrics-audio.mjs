// Audio decode and MMS_FA emission extraction, shared by the worker and the real-audio
// benchmark. Frames are 20 ms apart; each is a 29-wide log-probability row whose column
// 0 is the CTC blank.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ort from 'onnxruntime-node';
import ffmpeg from 'ffmpeg-static';

export const MAX_SECONDS = 900;

/** Decode any ffmpeg-readable audio file to 16 kHz mono float PCM. */
export async function decodeAudio(audio) {
  const exe = ffmpeg.replace('app.asar', 'app.asar.unpacked');
  const { stdout } = await promisify(execFile)(exe, ['-nostdin', '-v', 'error', '-i', audio, '-t', '901',
    '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
  { encoding: 'buffer', maxBuffer: 60_000_000, timeout: 120_000 });
  const pcm = new Float32Array(stdout.buffer, stdout.byteOffset, stdout.length / 4);
  if (pcm.length > MAX_SECONDS * 16000) throw new Error('Tracks over 15 minutes are unsupported.');
  return pcm;
}

/** Run the acoustic model over decoded PCM and collect emission frames. */
export async function emissionFrames({ session, pcm, onProgress }) {
  const frames = [];
  for (let offset = 0; offset < pcm.length; offset += 160000) {
    if (offset && pcm.length - offset <= 32000) break;
    let chunk = pcm.subarray(offset, offset + 192000);
    if (chunk.length < 400) { const padded = new Float32Array(400); padded.set(chunk); chunk = padded; }
    const { emission } = await session.run({ wav: new ort.Tensor('float32', chunk, [1, chunk.length]) });
    const start = offset / 320;
    frames.length = Math.min(frames.length, start + (offset ? 50 : 0));
    for (let i = frames.length - start; i < emission.dims[1]; i++) {
      frames.push(emission.data.subarray(i * 29, (i + 1) * 29));
    }
    onProgress?.(Math.min(1, (offset + chunk.length) / pcm.length));
  }
  return frames;
}
