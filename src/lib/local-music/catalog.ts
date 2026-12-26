// Local music catalog primitives (plan §5): format support, filename
// fallback parsing, duplicate detection and incremental-scan diffing.
// Platform scanners (Windows fs walk / Android SAF + MediaMetadataRetriever)
// produce LocalRecording rows; this module is shared pure logic.

export const SUPPORTED_EXTENSIONS = ['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus'] as const;

export function isSupportedAudioFile(name: string): boolean {
  const lower = name.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function audioExtension(name: string): string {
  const lower = name.toLowerCase();
  return SUPPORTED_EXTENSIONS.find((ext) => lower.endsWith(ext)) || '';
}

export interface LocalRecording {
  /** Stable local id (derived from the canonical path/uri by the scanner). */
  id: string;
  /** Filesystem path (Windows) or content uri string (Android). */
  path: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  sizeBytes?: number;
  mtimeMs?: number;
  /** File extension including dot, e.g. ".flac". */
  format?: string;
  /** Data URL or native-handle artwork reference, when extracted. */
  artwork?: string;
}

export function normalizeText(value: string): string {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** "Artist - Title.mp3" / "Title.mp3" fallback when tags are missing. */
export function parseFilenameMetadata(name: string): { title: string; artist: string } {
  const base = name.replace(/\.[^.]+$/, '').replace(/^\d+\s*[-._]\s*/, '').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2 && parts[0].trim() && parts[1].trim()) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  }
  return { title: base || name, artist: '' };
}

export interface CatalogDiff {
  added: LocalRecording[];
  changed: LocalRecording[];
  removed: LocalRecording[];
  unchanged: LocalRecording[];
}

/** Incremental rescan diff keyed by path, using size+mtime as change signal. */
export function diffCatalog(previous: LocalRecording[], next: LocalRecording[]): CatalogDiff {
  const before = new Map(previous.map((r) => [r.path, r]));
  const seen = new Set<string>();
  const diff: CatalogDiff = { added: [], changed: [], removed: [], unchanged: [] };
  for (const rec of next) {
    seen.add(rec.path);
    const old = before.get(rec.path);
    if (!old) diff.added.push(rec);
    else if (old.sizeBytes !== rec.sizeBytes || old.mtimeMs !== rec.mtimeMs) diff.changed.push(rec);
    else diff.unchanged.push(rec);
  }
  for (const rec of previous) if (!seen.has(rec.path)) diff.removed.push(rec);
  return diff;
}

/**
 * Duplicate groups: same normalized artist+title and (when both durations
 * are known) durations within 2 seconds. The first entry of each group is
 * the kept canonical copy; the rest are duplicates.
 */
export function findDuplicates(recordings: LocalRecording[]): LocalRecording[][] {
  const groups = new Map<string, LocalRecording[]>();
  for (const rec of recordings) {
    const key = normalizeText(rec.artist) + '/' + normalizeText(rec.title);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(rec);
  }
  const out: LocalRecording[][] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Split further when durations clearly disagree.
    const buckets: LocalRecording[][] = [];
    for (const rec of group) {
      const bucket = buckets.find((b) => {
        const known = b.map((r) => r.durationSec).filter((d): d is number => typeof d === 'number' && d > 0);
        return !known.length || typeof rec.durationSec !== 'number' || rec.durationSec <= 0
          || known.some((d) => Math.abs(d - rec.durationSec!) <= 2);
      });
      if (bucket) bucket.push(rec); else buckets.push([rec]);
    }
    for (const bucket of buckets) if (bucket.length > 1) out.push(bucket);
  }
  return out;
}

export function isDuplicateOf(candidate: LocalRecording, others: LocalRecording[]): boolean {
  return findDuplicates([candidate, ...others]).some((g) => g.includes(candidate));
}
