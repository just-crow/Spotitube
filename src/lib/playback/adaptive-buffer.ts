// Adaptive buffering profiles (plan §2). Starting values for tuning; the
// controller applies hysteresis so profiles do not flap on every sample:
// downgrades (worse connection) apply immediately, upgrades need two
// consecutive better samples.
import type { PlaybackSettings } from './playback-settings';

export type ConnectionQuality = 'excellent' | 'good' | 'average' | 'poor' | 'unstable';
export const QUALITY_ORDER: ConnectionQuality[] = ['excellent', 'good', 'average', 'poor', 'unstable'];

export interface BufferProfile { startupMs: number; recoveryMs: number; forwardMs: number; }

export const BUFFER_PROFILES: Record<ConnectionQuality, BufferProfile> = {
  excellent: { startupMs: 750, recoveryMs: 3000, forwardMs: 60000 },
  good: { startupMs: 1500, recoveryMs: 5000, forwardMs: 60000 },
  average: { startupMs: 3000, recoveryMs: 10000, forwardMs: 90000 },
  poor: { startupMs: 6000, recoveryMs: 15000, forwardMs: 120000 },
  unstable: { startupMs: 10000, recoveryMs: 25000, forwardMs: 120000 },
};

/** Pre-adaptive behaviour (the old fixed Android 5 s / 15 s thresholds). */
export const LEGACY_PROFILE: BufferProfile = { startupMs: 5000, recoveryMs: 15000, forwardMs: 60000 };

export interface ConnectionSample {
  /** Measured transfer speed in bytes/second; 0 when unknown/offline. */
  speedBps?: number;
  /** Stream bitrate in bits/second; 0/undefined when unknown. */
  bitrateBps?: number;
  /** Interruptions (stalls to zero buffer) inside the current window. */
  interruptions?: number;
  /** 0..1, 1 = perfectly stable. */
  stability?: number;
  online?: boolean;
}

export function classifyConnection(sample: ConnectionSample): ConnectionQuality {
  if (sample.online === false) return 'unstable';
  const interruptions = sample.interruptions ?? 0;
  const stability = sample.stability ?? 1;
  let quality: ConnectionQuality;
  const speed = sample.speedBps ?? 0;
  const bitrate = sample.bitrateBps ?? 0;
  if (speed > 0 && bitrate > 0) {
    const ratio = (speed * 8) / bitrate;
    quality = ratio >= 8 ? 'excellent' : ratio >= 3 ? 'good' : ratio >= 1.5 ? 'average' : ratio >= 0.8 ? 'poor' : 'unstable';
  } else if (speed > 0) {
    const mbps = (speed * 8) / 1_000_000;
    quality = mbps >= 5 ? 'excellent' : mbps >= 2 ? 'good' : mbps >= 1 ? 'average' : mbps >= 0.35 ? 'poor' : 'unstable';
  } else {
    quality = 'good'; // No measurement yet: start optimistic, downgrade fast.
  }
  // Recent interruptions / instability pull the classification down.
  const demote = interruptions >= 3 || stability < 0.4 ? 2 : interruptions >= 1 || stability < 0.7 ? 1 : 0;
  const at = Math.min(QUALITY_ORDER.length - 1, QUALITY_ORDER.indexOf(quality) + demote);
  return QUALITY_ORDER[at];
}

export interface AdaptiveBufferInput {
  quality: ConnectionQuality;
  settings: Pick<PlaybackSettings, 'adaptiveBuffering'>;
  /** Media seconds remaining in the current track. */
  remainingMs?: number;
  durationMs?: number;
  playbackRate?: number;
  mode?: 'startup' | 'recovery';
}

export interface BufferTargets extends BufferProfile {
  quality: ConnectionQuality;
  /** Media-time startup/recovery target actually required for this track. */
  requiredMs: number;
}

export function bufferTargets(input: AdaptiveBufferInput): BufferTargets {
  const base = input.settings.adaptiveBuffering ? BUFFER_PROFILES[input.quality] : LEGACY_PROFILE;
  const rate = Math.max(0.25, Math.min(4, input.playbackRate ?? 1));
  // At 2x the buffer drains twice as fast in wall-clock terms, so the media
  // buffer target scales with the rate.
  const scaled = (ms: number) => Math.round(ms * rate);
  const modeMs = input.mode === 'recovery' ? base.recoveryMs : base.startupMs;
  let requiredMs = scaled(modeMs);
  // Near the end of a track we never need more buffered than what remains:
  // requiring the full startup/recovery target for the last seconds is what
  // used to stall (or block preloading of) short remainders.
  if (input.remainingMs !== undefined && input.remainingMs >= 0) {
    requiredMs = Math.min(requiredMs, Math.max(0, input.remainingMs));
  }
  return {
    quality: input.settings.adaptiveBuffering ? input.quality : 'good',
    startupMs: scaled(base.startupMs),
    recoveryMs: scaled(base.recoveryMs),
    forwardMs: base.forwardMs,
    requiredMs,
  };
}

/**
 * May the player start/resume? Buffered media ahead of the playhead must
 * reach the target, unless the remainder of the track is fully buffered.
 */
export function canStartPlayback(bufferedAheadMs: number, remainingMs: number, requiredMs: number): boolean {
  if (bufferedAheadMs >= requiredMs) return true;
  return remainingMs > 0 && bufferedAheadMs >= remainingMs;
}

/**
 * May speculative preparation of the next track start/continue? Allowed once
 * the forward-buffer target is reached — or when the rest of the current
 * song is already buffered (the track cannot stall anymore).
 */
export function canPreloadNext(bufferedAheadMs: number, remainingMs: number, forwardMs: number): boolean {
  if (bufferedAheadMs >= forwardMs) return true;
  return remainingMs >= 0 && bufferedAheadMs >= remainingMs;
}

export class AdaptiveBufferController {
  private quality: ConnectionQuality = 'good';
  private betterStreak = 0;
  private lastSampleAt = 0;

  update(sample: ConnectionSample, now = Date.now()): ConnectionQuality {
    const seen = classifyConnection(sample);
    const currentAt = QUALITY_ORDER.indexOf(this.quality);
    const seenAt = QUALITY_ORDER.indexOf(seen);
    if (seenAt > currentAt) {
      // Worse: apply immediately (protects playback).
      this.quality = seen;
      this.betterStreak = 0;
    } else if (seenAt < currentAt) {
      // Better: require a second consecutive better sample (and a small
      // dwell) before relaxing targets.
      if (++this.betterStreak >= 2 && now - this.lastSampleAt >= 1000) {
        this.quality = seen;
        this.betterStreak = 0;
      }
    } else {
      this.betterStreak = 0;
    }
    this.lastSampleAt = now;
    return this.quality;
  }

  current(): ConnectionQuality { return this.quality; }
  reset(): void { this.quality = 'good'; this.betterStreak = 0; }
}
