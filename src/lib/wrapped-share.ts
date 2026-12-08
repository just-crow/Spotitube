/**
 * Renders Wrapped story cards to a 1080×1920 PNG.
 *
 * Everything is drawn by hand on a canvas so the app stays dependency-free.
 * Artwork is loaded with CORS and silently dropped if the CDN refuses, which
 * keeps `toBlob` from failing on a tainted canvas.
 */

export type ShareCardArt = {
  eyebrow: string;
  title: string;
  stat?: string;
  statLabel?: string;
  body?: string;
  art?: string[];
  accent?: string;
  hue?: number;
};

const W = 1080;
const H = 1920;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    const timer = setTimeout(() => resolve(null), 6000);
    image.onload = () => {
      clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    image.src = src;
  });
}

function aurora(ctx: CanvasRenderingContext2D, hue: number) {
  ctx.fillStyle = '#050409';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'screen';
  const blobs = [
    { x: 0.18, y: 0.22, r: 0.75, h: hue, s: 95, l: 52 },
    { x: 0.86, y: 0.16, r: 0.66, h: hue + 58, s: 92, l: 48 },
    { x: 0.72, y: 0.7, r: 0.8, h: hue - 42, s: 96, l: 46 },
    { x: 0.1, y: 0.86, r: 0.7, h: hue + 120, s: 90, l: 44 },
  ];
  for (const blob of blobs) {
    const gradient = ctx.createRadialGradient(blob.x * W, blob.y * H, 0, blob.x * W, blob.y * H, blob.r * W);
    gradient.addColorStop(0, `hsla(${blob.h} ${blob.s}% ${blob.l}% / 0.85)`);
    gradient.addColorStop(0.55, `hsla(${blob.h} ${blob.s}% ${blob.l}% / 0.22)`);
    gradient.addColorStop(1, 'hsla(0 0% 0% / 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, W, H);
  }
  // Topographic contour lines.
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 26; i += 1) {
    const radius = 120 + i * 62;
    const alpha = 0.16 * (1 - i / 30);
    ctx.strokeStyle = `hsla(${(hue + i * 7) % 360} 90% 60% / ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(W / 2, H * 0.52, radius * 1.25, radius * 0.86, (i * 4 * Math.PI) / 180, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  // Vignette so text stays readable.
  const vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.18, W / 2, H / 2, H * 0.72);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, 'rgba(0,0,0,0.82)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function display(ctx: CanvasRenderingContext2D, size: number) {
  ctx.font = `italic 900 ${size}px "Inter", "Segoe UI", system-ui, sans-serif`;
}

export async function renderShareCard(card: ShareCardArt, year: number): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  aurora(ctx, card.hue ?? 232);

  const accent = card.accent ?? '#c9a7ff';
  const left = 96;
  const right = W - 96;

  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = '600 34px "Inter", system-ui, sans-serif';
  ctx.letterSpacing = '6px';
  ctx.fillText(`SPOTITUBE ${year} WRAPPED`, left, 170);

  // Load art first so the layout can be measured before anything is drawn.
  const sources = (card.art ?? []).slice(0, 4).filter(Boolean);
  const images = await Promise.all(sources.map(loadImage));
  const usable = images.filter((image): image is HTMLImageElement => Boolean(image));
  const artSize = usable.length > 1 ? 268 : 500;
  const artBlock = usable.length > 1 ? artSize * 2 + 18 : artSize;

  display(ctx, 96);
  const titleLines = wrap(ctx, card.title, right - left);
  const titleLineHeight = 108;
  let bodyLines: string[] = [];
  if (card.body) {
    ctx.font = '500 40px "Inter", system-ui, sans-serif';
    bodyLines = wrap(ctx, card.body, right - left);
  }
  const statHeight = card.stat ? 226 : 0;
  const labelHeight = card.statLabel ? 78 : 0;
  const total =
    (usable.length ? artBlock + 96 : 0) +
    statHeight +
    labelHeight +
    titleLines.length * titleLineHeight +
    (bodyLines.length ? 34 + bodyLines.length * 54 : 0);

  let cursor = Math.max(300, (H - total) / 2 + 40);

  if (usable.length) {
    const startX = (W - (usable.length > 1 ? artSize * 2 + 18 : artSize)) / 2;
    usable.forEach((image, index) => {
      const x = usable.length === 1 ? startX : startX + (index % 2) * (artSize + 18);
      const y = usable.length === 1 ? cursor : cursor + Math.floor(index / 2) * (artSize + 18);
      ctx.save();
      roundRect(ctx, x, y, artSize, artSize, usable.length === 1 ? 36 : 20);
      ctx.clip();
      ctx.drawImage(image, x, y, artSize, artSize);
      ctx.restore();
    });
    cursor += artBlock + 96;
  }

  if (card.stat) {
    display(ctx, card.stat.length > 6 ? 150 : 220);
    ctx.fillStyle = accent;
    ctx.fillText(card.stat, left, cursor + 150);
    cursor += statHeight;
    if (card.statLabel) {
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.font = '600 34px "Inter", system-ui, sans-serif';
      ctx.letterSpacing = '5px';
      ctx.fillText(card.statLabel.toUpperCase(), left, cursor - 20);
      cursor += labelHeight;
    }
  }

  display(ctx, 96);
  ctx.fillStyle = '#fff';
  ctx.letterSpacing = '0px';
  for (const line of titleLines) {
    ctx.fillText(line, left, cursor + 78);
    cursor += titleLineHeight;
  }

  if (bodyLines.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.74)';
    ctx.font = '500 40px "Inter", system-ui, sans-serif';
    cursor += 34;
    for (const line of bodyLines) {
      ctx.fillText(line, left, cursor + 40);
      cursor += 54;
    }
  }

  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.font = '500 30px "Inter", system-ui, sans-serif';
  ctx.letterSpacing = '1px';
  ctx.fillText('spotitube', left, H - 96);

  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

export type ShareOutcome = 'shared' | 'downloaded' | 'unavailable';

const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

export async function shareCard(blob: Blob, filename: string, title: string): Promise<ShareOutcome> {
  const file = new File([blob], filename, { type: 'image/png' });
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean; share?: (data: { files?: File[]; title?: string; text?: string }) => Promise<void> };
  if (nav.canShare?.({ files: [file] }) && nav.share) {
    // Some platforms expose share() but never settle it; never block the UI.
    const result = await withTimeout(nav.share({ files: [file], title }), 2200);
    if (result !== null) return 'shared';
  }
  try {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6000);
    return 'downloaded';
  } catch {
    return 'unavailable';
  }
}
