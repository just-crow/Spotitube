// Local music discovery for Windows (plan §5): recursive scan of selected
// folders, tag probing via ffmpeg, incremental index persisted as JSON,
// directory watching, and manual/auto recording matches. Local recordings
// are played in place from their original path — never copied.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export const SUPPORTED_EXTENSIONS = ['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus'];
export const MIME_BY_EXTENSION = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/opus',
};

export const isSupportedAudio = name => SUPPORTED_EXTENSIONS.some(ext => name.toLowerCase().endsWith(ext));
export const mimeForFile = file => MIME_BY_EXTENSION[path.extname(file).toLowerCase()] || 'application/octet-stream';

/** Stable 11-char playback id for a local path (same shape as video ids). */
export const localIdForPath = file => crypto.createHash('sha1').update(path.resolve(file)).digest('base64url').slice(0, 11);

export function parseFilenameMetadata(name) {
  const base = path.basename(name).replace(/\.[^.]+$/, '').replace(/^\d+\s*[-._]\s*/, '').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { title: base || name, artist: '' };
}

/** Parse `ffmpeg -i` stderr: Duration line + Metadata tags. Pure for tests. */
export function parseProbeOutput(text) {
  const duration = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(text || '');
  const tag = key => {
    const match = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, 'im').exec(text || '');
    return match ? match[1].trim() : '';
  };
  return {
    durationSec: duration ? Math.round(Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) : 0,
    title: tag('title'), artist: tag('artist'), album: tag('album'),
    bitrateKbps: Number((/bitrate:\s*(\d+)\s*kb\/s/.exec(text || '') || [])[1]) || 0,
  };
}

export async function probeWithFfmpeg(ffmpegPath, file) {
  const stderr = await new Promise(resolve => {
    execFile(ffmpegPath, ['-nostdin', '-i', file], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
      (_error, _stdout, err) => resolve(err || ''));
  });
  return parseProbeOutput(stderr);
}

const MAX_FILES = 20000;

export class LocalMusic {
  constructor(indexPath, { ffmpegPath = '', probe = null, onChanged = null, shouldYield = null } = {}) {
    this.indexPath = indexPath;
    this.ffmpegPath = ffmpegPath;
    this.probe = probe || (ffmpegPath ? file => probeWithFfmpeg(ffmpegPath, file) : null);
    this.onChanged = onChanged;
    this.shouldYield = shouldYield;
    this.folders = [];
    this.recordings = new Map(); // path -> recording
    this.matches = new Map(); // localId -> videoId (auto or manual)
    this.watchers = [];
    this.watchTimer = null;
    this.load();
  }
  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      this.folders = Array.isArray(data.folders) ? data.folders.filter(f => typeof f === 'string') : [];
      for (const rec of data.recordings || []) if (rec && rec.path) this.recordings.set(rec.path, rec);
      this.matches = new Map(Object.entries(data.matches || {}));
    } catch { /* Missing/corrupt index starts empty. */ }
  }
  save() {
    try {
      fs.mkdirSync(path.dirname(this.indexPath), { recursive: true });
      const tmp = this.indexPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({
        folders: this.folders,
        recordings: [...this.recordings.values()],
        matches: Object.fromEntries(this.matches),
      }));
      fs.renameSync(tmp, this.indexPath);
    } catch { /* A full disk must not break playback. */ }
    this.onChanged?.(this.snapshot());
  }
  snapshot() {
    return {
      folders: [...this.folders],
      recordings: [...this.recordings.values()].filter(r => fs.existsSync(r.path)),
      matches: Object.fromEntries(this.matches),
    };
  }
  addFolders(folders) {
    let added = 0;
    for (const folder of folders || []) {
      if (typeof folder === 'string' && folder && !this.folders.includes(folder)) { this.folders.push(folder); added++; }
    }
    if (added) this.save();
    return added;
  }
  removeFolder(folder) {
    const folderPrefix = folder.endsWith(path.sep) ? folder : folder + path.sep;
    const isUnder = p => p === folder || p.startsWith(folderPrefix);
    this.folders = this.folders.filter(f => f !== folder);
    for (const [p, rec] of [...this.recordings]) {
      if (!this.folders.some(isUnder)) { this.recordings.delete(p); this.matches.delete(rec.id); }
    }
    this.save();
  }
  setMatch(localId, videoId) {
    if (typeof localId !== 'string' || !localId) return false;
    if (videoId) this.matches.set(localId, String(videoId));
    else this.matches.delete(localId);
    this.save();
    return true;
  }
  /** Local file for a playback id: a local recording id, or a video id with a matched local recording. */
  fileFor(id) {
    for (const rec of this.recordings.values()) {
      if (rec.id === id && fs.existsSync(rec.path)) return rec.path;
    }
    for (const [localId, videoId] of this.matches) {
      if (videoId !== id) continue;
      const rec = [...this.recordings.values()].find(r => r.id === localId);
      if (rec && fs.existsSync(rec.path)) return rec.path;
    }
    return null;
  }
  mimeFor(file) { return mimeForFile(file); }
  /** Inverse lookup: which local recording is matched to this video? */
  localForVideo(videoId) {
    for (const [localId, matched] of this.matches) {
      if (matched === videoId) return [...this.recordings.values()].find(r => r.id === localId) || null;
    }
    return null;
  }
  async scan() {
    const found = new Map();
    const stack = [...this.folders];
    while (stack.length && found.size < MAX_FILES) {
      const dir = stack.pop();
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && isSupportedAudio(entry.name)) found.set(path.resolve(full), full);
      }
    }
    let added = 0, changed = 0, probed = 0;
    const queue = [];
    for (const [resolved, file] of found) {
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      const existing = this.recordings.get(resolved);
      if (existing && existing.sizeBytes === stat.size && existing.mtimeMs === Math.round(stat.mtimeMs)) continue;
      queue.push({ file: resolved, stat, existing: Boolean(existing) });
    }
    const workers = Array.from({ length: 4 }, async () => {
      while (queue.length) {
        // Probing is background work: step aside while something is playing.
        if (this.shouldYield?.()) await new Promise(resolve => setTimeout(resolve, 80));
        const item = queue.shift();
        if (!item) break;
        const { file, stat, existing } = item;
        let tags = {};
        if (this.probe) { try { tags = await this.probe(file); probed++; } catch { tags = {}; } }
        const named = parseFilenameMetadata(file);
        this.recordings.set(file, {
          id: localIdForPath(file),
          path: file,
          title: tags.title || named.title,
          artist: tags.artist || named.artist,
          album: tags.album || '',
          durationSec: tags.durationSec || 0,
          sizeBytes: stat.size,
          mtimeMs: Math.round(stat.mtimeMs),
          format: path.extname(file).toLowerCase(),
          bitrateKbps: tags.bitrateKbps || 0,
        });
        if (existing) changed++; else added++;
      }
    });
    await Promise.all(workers);
    let removed = 0;
    for (const rec of [...this.recordings.values()]) {
      if (!found.has(rec.path) && !fs.existsSync(rec.path)) { this.recordings.delete(rec.path); this.matches.delete(rec.id); removed++; }
    }
    this.save();
    this.watch();
    return { added, changed, removed, probed, total: this.recordings.size };
  }
  watch() {
    this.unwatch();
    for (const folder of this.folders) {
      try {
        const watcher = fs.watch(folder, { recursive: true }, () => {
          clearTimeout(this.watchTimer);
          this.watchTimer = setTimeout(() => { this.scan().catch(() => {}); }, 1200);
          this.watchTimer.unref?.();
        });
        watcher.on('error', () => {});
        this.watchers.push(watcher);
      } catch { /* Folder may be on a removed drive; rescan on demand. */ }
    }
  }
  unwatch() { for (const w of this.watchers) try { w.close(); } catch {} this.watchers = []; }
  close() { clearTimeout(this.watchTimer); this.unwatch(); }
}
