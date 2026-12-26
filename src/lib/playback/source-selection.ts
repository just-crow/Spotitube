// Unified playback source selection (plan §7). Pure ordering logic shared
// by the desktop bridge, Android service glue and tests: every request
// tries sources in the same order and falls through on failure.

export type SourceKind = 'local' | 'offline' | 'cache' | 'prepared' | 'online';

export interface SourceCandidates {
  /** Matched recording in a selected local folder (never copied). */
  localRef?: string | null;
  /** User-requested offline download. */
  offlineRef?: string | null;
  /** Eligible Smart Cache copy (authorized sources only). */
  cacheRef?: string | null;
  /** Already-prepared/in-flight online preparation for this recording. */
  preparedRef?: string | null;
}

export const DEFAULT_SOURCE_ORDER: SourceKind[] = ['local', 'offline', 'cache', 'prepared', 'online'];

export function sourceOrder(preferLocal: boolean): SourceKind[] {
  // With "prefer local" off, an already-prepared stream wins over starting a
  // local file, but a manual download still beats a fresh network prepare.
  return preferLocal ? DEFAULT_SOURCE_ORDER : ['prepared', 'offline', 'cache', 'local', 'online'];
}

/**
 * Ordered attempt list for a playback request. `online` is always the last
 * resort so a missing local file degrades to streaming instead of failing.
 */
export function selectPlaybackSources(
  candidates: SourceCandidates,
  opts: { preferLocal?: boolean; onlineRef?: string } = {},
): { kind: SourceKind; ref: string }[] {
  const order = sourceOrder(opts.preferLocal ?? true);
  const refs: Record<SourceKind, string | null | undefined> = {
    local: candidates.localRef,
    offline: candidates.offlineRef,
    cache: candidates.cacheRef,
    prepared: candidates.preparedRef,
    online: opts.onlineRef ?? 'online',
  };
  const out: { kind: SourceKind; ref: string }[] = [];
  for (const kind of order) {
    const ref = refs[kind];
    if (ref) out.push({ kind, ref });
  }
  return out;
}

/** First available source, or null when only the online fallback remains unavailable. */
export function firstAvailableSource(
  candidates: SourceCandidates & { onlineAvailable?: boolean },
  opts: { preferLocal?: boolean } = {},
): { kind: SourceKind; ref: string } | null {
  const sources = selectPlaybackSources(candidates, { preferLocal: opts.preferLocal });
  return sources.find((s) => s.kind !== 'online' || candidates.onlineAvailable !== false) ?? null;
}
