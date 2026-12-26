// Local-only playback diagnostics (plan §9). Intentionally has no API that
// accepts URLs, tokens or credentials: call sites pass a format label and
// timings, so signed streaming addresses can never leak into diagnostics.

import type { SourceKind } from './source-selection';

export interface PlaybackSnapshot {
  source: SourceKind | null;
  format: string;
  prepareMs: number | null;
  timeToFirstAudioMs: number | null;
  bufferedSec: number;
  transferBps: number;
  interruptions: number;
  nextStatus: string;
  cacheHits: number;
  cacheMisses: number;
  /** 0..1 share of plays served without a fresh online preparation. */
  cacheEffectiveness: number;
}

export class PlaybackMetrics {
  private source: SourceKind | null = null;
  private format = '';
  private prepareMs: number | null = null;
  private firstAudioMs: number | null = null;
  private bufferedSec = 0;
  private transferBps = 0;
  private interruptions = 0;
  private nextStatus = 'idle';
  private cacheHits = 0;
  private cacheMisses = 0;
  private prepareStartedAt = 0;
  private loadStartedAt = 0;

  preparationStarted(now = Date.now()): void { this.prepareStartedAt = now; }

  preparationFinished(source: SourceKind, format: string, now = Date.now()): void {
    this.source = source;
    this.format = format;
    if (this.prepareStartedAt) this.prepareMs = Math.max(0, now - this.prepareStartedAt);
    if (source === 'online') this.cacheMisses++; else this.cacheHits++;
    this.nextStatus = source === 'prepared' ? 'prepared' : this.nextStatus;
  }

  loadStarted(now = Date.now()): void { this.loadStartedAt = now; }
  firstAudio(now = Date.now()): void {
    if (this.loadStartedAt && this.firstAudioMs === null) this.firstAudioMs = Math.max(0, now - this.loadStartedAt);
  }
  resetLoad(): void { this.loadStartedAt = 0; this.firstAudioMs = null; }
  bufferingInterrupted(now = Date.now()): void { this.interruptions++; void now; }
  setBuffered(seconds: number): void { this.bufferedSec = Math.max(0, seconds); }
  setTransferBps(bps: number): void { this.transferBps = Math.max(0, bps); }
  setNextStatus(status: string): void { this.nextStatus = status; }
  recordCacheHit(): void { this.cacheHits++; }
  recordCacheMiss(): void { this.cacheMisses++; }

  snapshot(): PlaybackSnapshot {
    const total = this.cacheHits + this.cacheMisses;
    return {
      source: this.source,
      format: this.format,
      prepareMs: this.prepareMs,
      timeToFirstAudioMs: this.firstAudioMs,
      bufferedSec: Math.round(this.bufferedSec * 10) / 10,
      transferBps: Math.round(this.transferBps),
      interruptions: this.interruptions,
      nextStatus: this.nextStatus,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      cacheEffectiveness: total ? Math.round((this.cacheHits / total) * 100) / 100 : 0,
    };
  }

  reset(): void {
    this.source = null; this.format = ''; this.prepareMs = null; this.firstAudioMs = null;
    this.bufferedSec = 0; this.transferBps = 0; this.interruptions = 0;
    this.nextStatus = 'idle'; this.cacheHits = 0; this.cacheMisses = 0; this.prepareStartedAt = 0;
  }
}
