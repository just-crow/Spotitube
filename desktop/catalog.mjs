import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const validId = id => typeof id === 'string' && /^[\w-]{11}$/.test(id);
export const video = item => ({
  id: item.id, title: item.title || 'Untitled', author_name: item.channel || item.uploader || '',
  thumbnail_url: `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`,
  duration: Math.max(0, Number(item.duration) || 0), channel_url: item.channel_url || item.uploader_url,
});

export class Catalog {
  constructor(tools, { fetcher = fetch, activationDelayMs = 350, cachePath } = {}) {
    this.tools = tools;
    this.streams = new Map();
    this.pending = new Map();
    this.children = new Set();
    this.details = new Map();
    this.fetcher = fetcher;
    // Freshly minted googlevideo URLs briefly return 403. Instead of a fixed
    // sleep we probe right away and retry until the stream answers, which is
    // usually within the first second.
    this.activationDelayMs = activationDelayMs;
    this.cachePath = cachePath;
    this.saveTimer;
    this.restore();
  }
  restore() {
    if (!this.cachePath) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      const now = Date.now();
      for (const [id, stream] of Object.entries(parsed || {})) {
        if (stream && stream.url && stream.until > now) this.streams.set(id, stream);
      }
    } catch { /* Missing or corrupt cache starts empty. */ }
  }
  save() {
    if (!this.cachePath) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        // Keep the freshest entries so the file stays small.
        const entries = [...this.streams.entries()]
          .filter(([, stream]) => stream.until > Date.now())
          .sort((a, b) => b[1].until - a[1].until)
          .slice(0, 200);
        fs.writeFileSync(this.cachePath, JSON.stringify(Object.fromEntries(entries)));
      } catch { /* A full disk must not break playback. */ }
    }, 800);
    this.saveTimer.unref?.();
  }
  run(args, { signal, timeout = 65000 } = {}) {
    return new Promise((resolve, reject) => {
      const child = execFile(path.join(this.tools, 'yt-dlp.exe'), [
        '--ignore-config', '--no-warnings', '--no-colors', '--socket-timeout', '15', '--retries', '2',
        '--js-runtimes', `node:${path.join(this.tools, 'node.exe')}`, ...args,
      ], { windowsHide: true, timeout, signal, maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
        this.children.delete(child);
        if (error) reject(new Error(signal?.aborted ? 'Canceled' : error.killed ? 'YouTube request timed out.' : 'YouTube could not process this request. The video may be unavailable or the connection interrupted.'));
        else { try { resolve(JSON.parse(stdout)); } catch { reject(new Error('YouTube returned an incomplete response.')); } }
      });
      this.children.add(child);
    });
  }
  async metadata(id) {
    if (!validId(id)) throw new Error('Invalid video link.');
    if (this.details.has(id)) return this.details.get(id);
    const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}&format=json`, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('This video is private, unavailable or removed.');
    const data = await response.json();
    const result = { id, title: data.title, author_name: data.author_name || '', thumbnail_url: data.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, channel_url: data.author_url };
    if (!result.title) throw new Error('YouTube returned incomplete video details.');
    this.details.set(id, result);
    if (this.details.size > 300) this.details.delete(this.details.keys().next().value);
    return result;
  }
  async search(query, musicOnly = true) {
    if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new Error('Enter a song or artist (up to 200 characters).');
    // Music search, rather than the all-videos catalog, keeps interviews and tutorials out.
    const target = musicOnly
      ? `https://music.youtube.com/search?q=${encodeURIComponent(query)}&sp=EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D`
      : `ytsearch20:${query}`;
    const result = await this.run(['--flat-playlist', '--playlist-end', '20', '--dump-single-json', '--', target]);
    const videos = (result.entries || []).filter(item => validId(item.id)).map(video);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, videos.length) }, async () => {
      while (next < videos.length) {
        const at = next++;
        if (!videos[at].author_name) { try { videos[at] = { ...videos[at], ...await this.metadata(videos[at].id) }; } catch {} }
      }
    }));
    return videos;
  }
  async related(id) {
    if (!validId(id)) throw new Error('Invalid video.');
    const url = 'https://www.youtube.com/playlist?list=RD' + id;
    const result = await this.run(['--flat-playlist', '--skip-download', '--playlist-end', '20',
      '--dump-single-json', '--', url], { timeout: 12000 });
    return (result.entries || []).filter(item => validId(item.id) && item.id !== id).map(video);
  }
  async playlist(id) {
    if (typeof id !== 'string' || !/^[\w-]{10,100}$/.test(id)) throw new Error('Invalid playlist link.');
    const data = await this.run(['--flat-playlist', '--dump-single-json', '--', `https://www.youtube.com/playlist?list=${id}`], { timeout: 180000 });
    if (!Array.isArray(data.entries) || data.entries.some(item => !item || !validId(item.id))) throw new Error('The complete playlist could not be loaded. Your saved copy has been kept.');
    return { name: data.title || 'YouTube playlist', videos: data.entries.map(video) };
  }
  async artist(url) {
    if (typeof url !== 'string' || !/^https:\/\/(www\.)?youtube\.com\/(channel\/[\w-]+|@[\w.%\-]+)\/?$/.test(url)) throw new Error('Invalid artist channel.');
    const data = await this.run(['--flat-playlist', '--playlist-end', '30', '--dump-single-json', '--', url.replace(/\/$/, '') + '/videos']);
    return { name: data.channel || data.uploader || data.title, description: data.description || '', avatar_url: '', channel_url: url, uploads: (data.entries || []).filter(item => validId(item.id)).map(video), playlists: [] };
  }
  async resolve(id, refresh = false, signal) {
    if (!validId(id)) throw new Error('Invalid video.');
    if (refresh) this.streams.delete(id);
    const cached = this.streams.get(id);
    if (cached && cached.until > Date.now()) return cached;
    // Concurrent callers share one extraction, even with different abort
    // signals: the extraction runs on an internal controller and is only
    // aborted when its last waiter detaches. A preload therefore survives
    // being promoted to playback (and vice versa) with zero duplicate work.
    let entry = this.pending.get(id);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, waiters: 0, promise: null };
      entry.promise = this.extractStream(id, controller.signal).finally(() => {
        if (this.pending.get(id) === entry) this.pending.delete(id);
      });
      entry.promise.catch(() => {});
      this.pending.set(id, entry);
    }
    entry.waiters++;
    if (!signal) return entry.promise;
    if (signal.aborted) {
      entry.waiters--;
      if (entry.waiters <= 0) entry.controller.abort();
      throw Object.assign(new Error('Canceled'), { name: 'AbortError' });
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        entry.waiters--;
        if (entry.waiters <= 0) entry.controller.abort();
        reject(Object.assign(new Error('Canceled'), { name: 'AbortError' }));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        value => { signal.removeEventListener('abort', onAbort); resolve(value); },
        error => { signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }
  async extractStream(id, signal) {
    const started = Date.now();
    let extractedAt = started;
    const promise = this.run(['--socket-timeout', '8', '--retries', '0', '--no-playlist', '-f', 'bestaudio[protocol=https]/bestaudio', '--dump-single-json', '--', `https://www.youtube.com/watch?v=${id}`], { signal, timeout: 20000 }).then(async data => {
      extractedAt = Date.now();
      const url = new URL(data.url);
      if (url.protocol !== 'https:' || !(url.hostname.endsWith('.googlevideo.com'))) throw new Error('No supported audio stream is available.');
      // A freshly generated URL is unusable for a moment (403). Probe in a
      // tight loop instead of sleeping a fixed 3+ seconds: most URLs answer
      // within the first probe or two.
      if (this.activationDelayMs > 0) await delay(this.activationDelayMs, undefined, { signal });
      const deadline = Date.now() + 4500;
      let ready = false, lastStatus = 0;
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        try {
          const probeSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);
          const response = await this.fetcher(url.href, { headers: { ...data.http_headers, Range: 'bytes=0-1023' }, signal: probeSignal });
          lastStatus = response.status;
          await response.body?.cancel();
          if ((lastStatus === 200 || lastStatus === 206) && /^(audio|video|application\/octet-stream)/i.test(response.headers.get('content-type') || '')) { ready = true; break; }
          if (![403, 429, 503].includes(lastStatus)) break;
        } catch (error) {
          if (error.name === 'AbortError' || signal?.aborted) throw error;
          lastStatus = 0; // The probe itself timed out; the URL may still activate.
        }
        if (Date.now() >= deadline) break;
        await delay(350, undefined, { signal });
      }
      if (!ready) {
        throw lastStatus
          ? new Error(`The audio server rejected this stream (${lastStatus}).`)
          : new Error('The audio stream is not ready. Please retry.');
      }
      signal?.throwIfAborted();
      // googlevideo URLs stay valid for hours, and their expiry ships in the
      // URL itself. Trust it (with a safety margin) instead of a fixed
      // five-minute cache, so replays skip extraction entirely.
      const expiresAt = (Number(url.searchParams.get('expire')) || 0) * 1000;
      const until = Math.max(
        Date.now() + 5 * 60000,
        Math.min(expiresAt ? expiresAt - 10 * 60000 : Infinity, Date.now() + 5 * 3600000),
      );
    const readyAt = Date.now();
    const stream = { url: url.href, headers: data.http_headers || {}, format: `${data.acodec || 'audio'} · ${Math.round(data.abr || 0)} kbps`, until, prepareMs: readyAt - started, extractMs: extractedAt - started, activationMs: readyAt - extractedAt };
    this.streams.set(id, stream);
    this.save();
    return stream;
    });
    return promise;
  }
  close() { for (const child of this.children) child.kill(); }
}
