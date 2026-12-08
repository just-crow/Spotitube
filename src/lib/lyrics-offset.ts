// Per-track lyric timing offset, persisted so a song keeps its correction across
// track switches and restarts.
type Entry = { seconds: number; at: number };

const KEY = 'spotitube-lyrics-offset';
const MAX_ENTRIES = 500;

function readAll(): Record<string, Entry> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, Entry> : {};
  } catch {
    return {};
  }
}

/** Saved offset for a track in seconds, or 0 when it was never adjusted. */
export function readOffset(id: string): number {
  const entry = readAll()[id];
  return entry && Number.isFinite(entry.seconds) ? entry.seconds : 0;
}

/** Persist an offset rounded to 0.1 s. Near-zero offsets are removed instead. */
export function writeOffset(id: string, seconds: number): void {
  const rounded = Math.round(seconds * 10) / 10;
  const all = readAll();
  if (Math.abs(rounded) < 0.05) delete all[id];
  else all[id] = { seconds: rounded, at: Date.now() };
  const entries = Object.entries(all);
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => a[1].at - b[1].at);
    for (const [key] of entries.slice(0, entries.length - MAX_ENTRIES)) delete all[key];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or unavailable: keep playing, just skip persisting.
  }
}
