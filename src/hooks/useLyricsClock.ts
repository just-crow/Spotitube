import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isNative, nativeState } from '../lib/platform';
import { readLyricSample, reconcileLyricSample, type LyricSample } from '../lib/lyrics-clock';

export function useLyricsClock(time: number, playing: boolean, trackKey?: string) {
  const [clock, setClock] = useState(time);
  const [revision, setRevision] = useState(0);
  const input = useRef({ time, playing });
  const sample = useRef<LyricSample>({ time, playing, at: performance.now() });
  const read = useCallback(() => readLyricSample(sample.current, performance.now()), []);

  useLayoutEffect(() => {
    input.current = { time, playing };
    if (!isNative) {
      const now = performance.now();
      if (Math.abs(time - readLyricSample(sample.current, now)) > 0.25) setRevision(value => value + 1);
      sample.current = { time, playing: playing && !document.hidden, at: now };
      setClock(time);
    }
  }, [time, playing, trackKey]);

  useLayoutEffect(() => {
    let needsAnchor = true;
    sample.current = { time: input.current.time, playing: false, at: performance.now() };
    const update = () => {
      if (document.hidden) return;
      if (isNative) {
        const state = nativeState();
        const now = performance.now();
        const next = state && trackKey && state.key === trackKey
          ? reconcileLyricSample(sample.current, state, now, needsAnchor) : undefined;
        if (next) {
          sample.current = next.sample;
          needsAnchor = false;
          if (next.jumped) setRevision(value => value + 1);
        } else {
          sample.current = { time: readLyricSample(sample.current, now), playing: false, at: now };
          needsAnchor = true;
        }
      } else if (needsAnchor) {
        sample.current = { ...input.current, at: performance.now() };
        needsAnchor = false;
        setRevision(value => value + 1);
      }
      setClock(read());
    };
    const sync = () => {
      needsAnchor = true;
      if (document.hidden) {
        sample.current = { time: read(), playing: false, at: performance.now() };
        return;
      }
      update();
    };
    update();
    const timer = setInterval(update, 80);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('spotitube-resume', sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('spotitube-resume', sync);
    };
  }, [trackKey, read]);
  return { time: clock, read, revision };
}
