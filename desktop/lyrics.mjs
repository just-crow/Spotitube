import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { validId } from './catalog.mjs';

const size = 1262352580;
const revision = '259b06ee19af763597f91ae34f4760d325109938';
const hash = '31fc3e043343b95073f8eb71967c21a4d4d482bbb97b2200d3d9de9d9a96a186';
const length = async file => (await fs.stat(file).catch(() => null))?.size ?? 0;

export function createLyricsJobs(directory, localAudio, remoteAudio) {
  const model = path.join(directory, 'model.onnx');
  async function whisperConfig() {
    try {
      const config = JSON.parse(await fs.readFile(path.join(directory, 'whisper.json'), 'utf8'));
      if (!path.isAbsolute(config.python) || !path.isAbsolute(config.model)) return;
      await Promise.all([fs.access(config.python), fs.access(path.join(config.model, 'model.bin'))]);
      return config;
    } catch { return undefined; }
  }
  let controller, status = {};
  // v2 key: romanization and partial alignment changed the timing format. A nonzero
  // per-track offset is part of the key so each correction gets its own alignment;
  // zero keeps the original key so existing timings stay valid.
  const offsetKey = value => {
    const shift = Math.round((Number(value) || 0) * 1000) / 1000;
    return shift ? shift.toFixed(3) + '\n' : '';
  };
  const key = ({ id, lines, offset }) => createHash('sha256')
    .update('v2\n' + id + '\n' + offsetKey(offset) + lines).digest('hex');
  const valid = args => validId(args.id) && typeof args.lines === 'string' && args.lines.length <= 200000 &&
    (args.offset === undefined || (Number.isFinite(args.offset) && Math.abs(args.offset) <= 30));
  const result = args => path.join(directory, key(args) + '.json');
  const installed = async () => await length(model) === size;
  async function writeResponse(response, destination, signal, max, progress) {
    if (!response.ok || !response.body) throw new Error('Download failed.');
    const file = await fs.open(destination, 'w');
    let total = 0;
    const digest = createHash('sha256');
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        total += chunk.byteLength;
        if (total > max) throw new Error('Download exceeds the size limit.');
        await file.writeFile(chunk);
        digest.update(chunk);
        progress?.(total);
      }
    } finally { await file.close(); }
    if (!total || (response.headers.has('content-length') && total !== Number(response.headers.get('content-length'))))
      throw new Error('Incomplete download.');
    return { total, hash: digest.digest('hex') };
  }
  async function run(args, signal) {
    const request = args ? key(args) : 'model';
    const report = (stage, progress = 0) => { status = { id: args?.id, request, stage, progress }; };
    report('Preparing');
    const partial = model + '.part', audio = path.join(directory, 'audio.part');
    try {
      await fs.mkdir(directory, { recursive: true });
      if (!await installed()) {
        const response = await fetch('https://huggingface.co/toc3/mms-fa-onnx/resolve/' + revision + '/model.onnx', { signal });
        const check = await writeResponse(response, partial, signal, size, bytes => report('Downloading model', bytes / size));
        if (check.total !== size || check.hash !== hash) throw new Error('Model verification failed.');
        signal.throwIfAborted();
        await fs.rename(partial, model);
      }
      if (!args) { report('Model installed'); return; }
      const cached = localAudio(args.id);
      if (!cached) {
        report('Fetching audio');
        await writeResponse(await remoteAudio(args.id, signal), audio, signal, 128 * 1024 * 1024);
      }
      report('Aligning lyrics');
      signal.throwIfAborted();
      const whisper = await whisperConfig();
      signal.throwIfAborted();
      const lines = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./lyrics-worker.mjs', import.meta.url), {
          workerData: { model, audio: cached || audio, lines: JSON.parse(args.lines), whisper,
            offset: Number(args.offset) || 0 },
        });
        const cancel = () => { void worker.terminate(); reject(new Error('Canceled')); };
        signal.addEventListener('abort', cancel, { once: true });
        worker.on('exit', () => { signal.removeEventListener('abort', cancel); reject(new Error('Alignment worker stopped.')); });
        worker.on('error', reject);
        worker.on('message', message => {
          if (message.lines) resolve(message.lines);
          else if (message.error) reject(new Error(message.error));
          else report(message.stage || 'Aligning lyrics', message.progress);
        });
      });
      signal.throwIfAborted();
      if (!lines.some(line => line.words?.length)) throw new Error('No reliable word timings found.');
      const name = result(args);
      await fs.writeFile(name + '.part', JSON.stringify(lines));
      await fs.rename(name + '.part', name);
      report('Completed');
    } catch (error) {
      report(signal.aborted ? 'Canceled' : error.message);
    } finally {
      await Promise.allSettled([fs.rm(partial, { force: true }), fs.rm(audio, { force: true })]);
      controller = undefined;
    }
  }
  return async (method, args) => {
    switch (method) {
      case 'lyricsModelInstalled': return installed();
      case 'lyricsAudioDownloaded': return Boolean(validId(args.id) && localAudio(args.id));
      case 'lyricsTimingStatus': return JSON.stringify(status);
      case 'lyricsTimingRequest': return valid(args) ? key(args) : '';
      case 'lyricsTimingResult': return valid(args) ? fs.readFile(result(args), 'utf8').catch(() => '') : '';
      case 'lyricsTimingStorage': {
        const files = await fs.readdir(directory).catch(() => []);
        const sizes = await Promise.all(files.filter(file => /^[a-f0-9]{64}\.json$/.test(file)).map(file => length(path.join(directory, file))));
        return JSON.stringify({ modelBytes: await installed() ? size : 0, timingBytes: sizes.reduce((a, b) => a + b, 0), active: Boolean(controller) });
      }
      case 'deleteLyricsTimingStorage': {
        if (controller) return false;
        const files = await fs.readdir(directory).catch(() => []);
        await Promise.all(files.filter(file => args.model ? file === 'model.onnx' : /^[a-f0-9]{64}\.json$/.test(file))
          .map(file => fs.rm(path.join(directory, file), { force: true })));
        return true;
      }
      case 'cancelLyricsTiming': controller?.abort(); return true;
      case 'downloadLyricsModel':
      case 'startLyricsTiming': {
        if (controller || (method === 'startLyricsTiming' && !valid(args))) return false;
        if (method === 'startLyricsTiming') {
          let lines;
          try { lines = JSON.parse(args.lines); } catch { return false; }
          if (!Array.isArray(lines) || !lines.length || lines.length > 1000 ||
              lines.some(line => !line || typeof line.text !== 'string')) return false;
        }
        controller = new AbortController();
        void run(method === 'startLyricsTiming' ? args : null, controller.signal);
        return true;
      }
      default: throw new Error('Unsupported lyrics operation.');
    }
  };
}
