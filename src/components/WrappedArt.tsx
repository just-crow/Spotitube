import { useEffect, useRef } from 'react';

/**
 * Wrapped art direction: iridescent contour topographies on black.
 *
 * The aurora is drawn on a deliberately low-resolution buffer and scaled up, so
 * a full-screen field costs a fraction of a normal canvas. It only runs while
 * the deck is visible, caps itself at ~30fps on phones, and stops completely
 * for prefers-reduced-motion.
 */

type AuroraProps = {
  hue?: number;
  saturation?: number;
  intensity?: number;
  className?: string;
  /** Slow drift multiplier. */
  speed?: number;
  /** Beats gently when music is playing behind the deck. */
  pulse?: boolean;
};

const reduceMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Aurora({ hue = 232, saturation = 0.9, intensity = 1, className = '', speed = 1, pulse = false }: AuroraProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef({ hue, saturation, intensity, speed });
  target.current = { hue, saturation, intensity, speed };

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const context = element.getContext('2d', { alpha: true });
    if (!context) return;

    const still = reduceMotion();
    let width = 0;
    let height = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    let frame = 0;
    let running = true;
    let last = 0;
    const state = { hue, saturation, intensity, speed };
    const buffer = document.createElement('canvas');
    const bufferContext = buffer.getContext('2d');

    const resize = () => {
      const rect = element.getBoundingClientRect();
      cssWidth = Math.max(1, Math.round(rect.width));
      cssHeight = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
      element.width = Math.round(cssWidth * dpr);
      element.height = Math.round(cssHeight * dpr);
      // Low-res field: ~140px wide max keeps the per-pixel loop tiny.
      width = Math.max(48, Math.min(150, Math.round(cssWidth / 5)));
      height = Math.max(48, Math.round((width * cssHeight) / Math.max(1, cssWidth)));
      buffer.width = width;
      buffer.height = height;
    };

    // Iridescent ramp: indigo → blue → cyan → green → warm → magenta.
    const stops = [258, 222, 190, 150, 96, 28, 336];
    const hsl = (h: number, s: number, l: number) => {
      const a = s * Math.min(l, 1 - l);
      const f = (n: number) => {
        const k = (n + (h / 360) * 12) % 12;
        return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
      };
      return [f(0), f(8), f(4)] as const;
    };

    // 64-entry RGB table rebuilt only when saturation changes.
    let rgbTable = new Uint8ClampedArray(64 * 3);
    const buildCache = (sat: number) => {
      for (let i = 0; i < 64; i += 1) {
        const value = i / 63;
        const scaled = value * (stops.length - 1);
        const index = Math.floor(scaled);
        const next = Math.min(stops.length - 1, index + 1);
        const mix = scaled - index;
        const h = stops[index] + (stops[next] - stops[index]) * mix;
        const l = (46 + Math.sin(value * Math.PI) * 16) / 100;
        const [r, g, b] = hsl(h, sat, l);
        rgbTable[i * 3] = r * 255;
        rgbTable[i * 3 + 1] = g * 255;
        rgbTable[i * 3 + 2] = b * 255;
      }
    };
    buildCache(saturation);

    const render = (time: number) => {
      if (!bufferContext) return;
      const image = bufferContext.createImageData(width, height);
      const data = image.data;
      const t = still ? 0 : time * 0.00016 * state.speed;
      const energy = state.intensity;
      let p = 0;

      for (let y = 0; y < height; y += 1) {
        const v = y / height;
        for (let x = 0; x < width; x += 1) {
          const u = x / width;
          // Two warped waves + a diagonal ripple read as topography.
          const wave =
            Math.sin((u * 2.6 + Math.sin(v * 2.4 + t * 1.4) * 0.85) * Math.PI) +
            Math.cos((v * 2.9 + Math.cos(u * 2.1 - t * 1.1) * 0.95) * Math.PI) +
            0.55 * Math.sin((u + v) * 4.4 + t * 2.2);
          const ring = Math.sin(wave * 2.9 - t * 2.4);
          const band = 0.5 + 0.5 * ring;

          // Thin dark contour lines sit on the ring crests, like a map.
          const line = Math.pow(Math.abs(ring), 22);
          const dx = (u - 0.5) * 1.9;
          const dy = (v - 0.5) * 2.3;
          const distance = Math.sqrt(dx * dx + dy * dy);
          const falloff = Math.max(0, 1 - distance * 1.02) ** 1.35;

          const color = Math.min(63, Math.max(0, Math.round(band * 63))) * 3;
          const shade = falloff * energy * (1 - 0.62 * line);
          data[p] = rgbTable[color] * shade;
          data[p + 1] = rgbTable[color + 1] * shade;
          data[p + 2] = rgbTable[color + 2] * shade;
          data[p + 3] = 255;
          p += 4;
        }
      }
      bufferContext.putImageData(image, 0, 0);
      context.clearRect(0, 0, element.width, element.height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(buffer, 0, 0, element.width, element.height);
    };

    const loop = (time: number) => {
      if (!running) return;
      const limit = /Android|iPhone|iPad/i.test(navigator.userAgent) ? 1000 / 26 : 1000 / 40;
      if (time - last >= limit) {
        last = time;
        // Ease the palette between slides so colour changes glide.
        state.hue += (target.current.hue - state.hue) * 0.06;
        state.intensity += (target.current.intensity - state.intensity) * 0.06;
        state.speed += (target.current.speed - state.speed) * 0.06;
        if (Math.abs(state.saturation - target.current.saturation) > 0.01) {
          state.saturation += (target.current.saturation - state.saturation) * 0.06;
          buildCache(state.saturation);
        }
        if (!still) render(time);
      }
      frame = requestAnimationFrame(loop);
    };

    resize();
    if (still) {
      render(0);
    } else {
      frame = requestAnimationFrame(loop);
    }

    // Pause entirely when the deck is off-screen or the app is backgrounded.
    const visibility = () => {
      running = !document.hidden;
      if (running && !still) {
        frame = requestAnimationFrame(loop);
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      running = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
    };
    // Palette changes flow through target.current so the loop never restarts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <canvas ref={canvas} className={'wrapped-aurora' + (pulse ? ' is-pulsing' : '') + (className ? ' ' + className : '')} aria-hidden="true" />;
}

/** Static contour accent for cards; pure SVG, no per-frame cost. */
export function Contour({ className = '', tone = 'currentColor', opacity = 1 }: { className?: string; tone?: string; opacity?: number }) {
  const rings = Array.from({ length: 9 }, (_, index) => 18 + index * 13);
  return (
    <svg className={'wrapped-contour ' + className} viewBox="0 0 400 400" aria-hidden="true" style={{ opacity }}>
      <g fill="none" stroke={tone} strokeWidth="0.9">
        {rings.map((radius, index) => (
          <ellipse
            key={radius}
            cx={200 + Math.sin(index * 1.7) * 12}
            cy={200 + Math.cos(index * 1.3) * 10}
            rx={radius * 1.12}
            ry={radius * 0.78}
            style={{ transformOrigin: '200px 200px', transform: `rotate(${index * 7 - 24}deg)` }}
          />
        ))}
      </g>
    </svg>
  );
}

export function Grain({ className = '' }: { className?: string }) {
  return <span className={'wrapped-grain ' + className} aria-hidden="true" />;
}
