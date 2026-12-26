// Desktop Smart Cache store (plan §4): automatic copies live in their own
// directory, fully separate from manual downloads (which are never tracked
// or evicted here). Only sources the caller flags as authorized are
// registered; the policy checks (Wi-Fi, free space, allowance, duplicates)
// happen before `register` is called by main.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

export class SmartCache {
  constructor(directory) {
    this.directory = directory;
    this.indexPath = path.join(directory, 'index.json');
    this.entries = new Map(); // id -> {id, file, size, score, addedAt}
    fs.mkdirSync(directory, { recursive: true });
    this.load();
  }
  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      for (const entry of data.entries || []) {
        if (entry && entry.id && entry.file && fs.existsSync(entry.file)) this.entries.set(entry.id, entry);
        else if (entry && entry.id) this.entries.delete(entry.id);
      }
    } catch { /* Start empty. */ }
  }
  save() {
    try {
      const tmp = this.indexPath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ entries: [...this.entries.values()] }));
      fs.renameSync(tmp, this.indexPath);
    } catch { /* Keep playing. */ }
  }
  fileFor(id) {
    const entry = this.entries.get(id);
    return entry && fs.existsSync(entry.file) ? entry.file : null;
  }
  has(id) { return this.fileFor(id) !== null; }
  totalBytes() {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.size || 0;
    return total;
  }
  list() { return [...this.entries.values()].map(e => ({ ...e, automatic: true })); }
  async register(id, sourceFile, score = 0) {
    if (this.has(id)) return this.entries.get(id); // duplicate prevention
    const ext = path.extname(sourceFile) || '.audio';
    const target = path.join(this.directory, id + ext);
    if (path.resolve(sourceFile) !== path.resolve(target)) {
      await pipeline(fs.createReadStream(sourceFile), fs.createWriteStream(target + '.part'));
      fs.renameSync(target + '.part', target);
    }
    const entry = { id, file: target, size: fs.statSync(target).size, score, addedAt: Date.now(), automatic: true };
    this.entries.set(id, entry);
    this.save();
    return entry;
  }
  /** Register an already-downloaded byte stream (authorized sources only). */
  async registerStream(id, body, score = 0) {
    if (this.has(id)) return this.entries.get(id);
    const target = path.join(this.directory, id + '.audio');
    await pipeline(Readable.fromWeb(body), fs.createWriteStream(target + '.part'));
    fs.renameSync(target + '.part', target);
    const entry = { id, file: target, size: fs.statSync(target).size, score, addedAt: Date.now(), automatic: true };
    this.entries.set(id, entry);
    this.save();
    return entry;
  }
  /**
   * Evict lowest-retention automatic copies until the allowance and the
   * free-space floor both hold. Returns evicted ids. Manual downloads live
   * elsewhere and are unreachable from here by construction.
   */
  enforce({ limitBytes = Infinity, minFreeBytes = 0, freeBytes = null, scores = {} } = {}) {
    for (const [id, score] of Object.entries(scores || {})) {
      const entry = this.entries.get(id);
      if (entry) entry.score = score;
    }
    const evicted = [];
    let used = this.totalBytes();
    let free = freeBytes;
    const sorted = [...this.entries.values()].sort((a, b) => (a.score || 0) - (b.score || 0));
    for (const entry of sorted) {
      const over = used > limitBytes;
      const under = free !== null && free < minFreeBytes;
      if (!over && !under) break;
      try { fs.rmSync(entry.file, { force: true }); } catch {}
      this.entries.delete(entry.id);
      used -= entry.size || 0;
      if (free !== null) free += entry.size || 0;
      evicted.push(entry.id);
    }
    if (evicted.length) this.save();
    return evicted;
  }
  clear() {
    for (const entry of this.entries.values()) { try { fs.rmSync(entry.file, { force: true }); } catch {} }
    this.entries.clear();
    this.save();
  }
  close() {}
}
