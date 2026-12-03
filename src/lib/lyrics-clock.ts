import type { NativeState } from '../types';

export type LyricSample = { time: number; at: number; playing: boolean; version?: number };

export function readLyricSample(sample: LyricSample, now: number) {
  return sample.time + (sample.playing ? Math.max(0, Math.min((now - sample.at) / 1000, 0.5)) : 0);
}

export function reconcileLyricSample(previous: LyricSample, state: NativeState, now: number, force: boolean) {
  const age = Math.max(0, state.sampleAgeMs ?? 0);
  if (age > 500 || state.time === undefined || !Number.isFinite(state.time)) return;
  const playing = Boolean(state.playing && !state.loading && !state.preparing && !state.error && !state.ended);
  const position = Math.max(0, state.time + (playing ? age / 1000 : 0));
  const target = state.duration && state.duration > 0 ? Math.min(position, state.duration) : position;
  const predicted = readLyricSample(previous, now);
  const error = target - predicted;
  const jumped = force || now - previous.at > 500 ||
    state.positionVersion !== previous.version || Math.abs(error) > 0.25;
  const snap = jumped || !playing || playing !== previous.playing;
  return { sample: {
    time: snap ? target : predicted + Math.max(-0.005, Math.min(0.005, error)),
    playing, at: now, version: state.positionVersion,
  }, jumped };
}
