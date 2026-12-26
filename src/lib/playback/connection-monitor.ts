// Continuous connection evaluation feeding the adaptive buffer:
// transfer-speed EMA, interruption counting and a stability score.
import { AdaptiveBufferController, classifyConnection, type ConnectionSample, type ConnectionQuality } from './adaptive-buffer';

export interface ConnectionSnapshot extends ConnectionSample {
  quality: ConnectionQuality;
  speedBps: number;
  interruptions: number;
  stability: number;
  online: boolean;
}

const WINDOW_MS = 60_000;

export class ConnectionMonitor {
  private speedEma = 0;
  private interruptions: number[] = [];
  private lastBytes = -1;
  private lastAt = 0;
  private controller = new AdaptiveBufferController();
  online = true;

  /** Feed byte-counter samples (e.g. buffered-position deltas, Downloads progress). */
  sampleBytes(totalBytes: number, now = Date.now()): void {
    if (this.lastBytes >= 0 && now > this.lastAt && totalBytes >= this.lastBytes) {
      const instant = ((totalBytes - this.lastBytes) * 1000) / (now - this.lastAt);
      this.speedEma = this.speedEma === 0 ? instant : this.speedEma * 0.7 + instant * 0.3;
    }
    this.lastBytes = totalBytes;
    this.lastAt = now;
  }

  /** A stall where the buffer hit zero while playback was wanted. */
  recordInterruption(now = Date.now()): void {
    this.interruptions.push(now);
    this.interruptions = this.interruptions.filter((at) => now - at <= WINDOW_MS);
  }

  setOnline(online: boolean): void { this.online = online; }

  stability(now = Date.now()): number {
    const recent = this.interruptions.filter((at) => now - at <= WINDOW_MS).length;
    return Math.max(0, Math.min(1, 1 - recent / 4));
  }

  snapshot(bitrateBps = 0, now = Date.now()): ConnectionSnapshot {
    const interruptions = this.interruptions.filter((at) => now - at <= WINDOW_MS).length;
    const stability = this.stability(now);
    const quality = this.controller.update(
      { speedBps: this.speedEma, bitrateBps, interruptions, stability, online: this.online },
      now,
    );
    return { quality, speedBps: this.speedEma, bitrateBps, interruptions, stability, online: this.online };
  }

  classify(bitrateBps = 0): ConnectionQuality {
    return classifyConnection({ speedBps: this.speedEma, bitrateBps, interruptions: this.interruptions.length, stability: this.stability(), online: this.online });
  }

  reset(): void {
    this.speedEma = 0; this.lastBytes = -1; this.interruptions = []; this.controller.reset();
  }
}
