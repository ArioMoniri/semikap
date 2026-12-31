/**
 * The band under the view figure (#287, PV4): a scale bar and the layers'
 * key on one row, the display settings caption (#286) on the next. Drawn
 * on the figure's own canvas from what the viewer knows (its transform, the
 * slide's µm per pixel, the layers' names and styles), never captured from
 * the page, so no file name or other page text can end up in it. Layers
 * are named by place only ("Reference", "Product 1", …).
 */
import type { ScaleBar } from './scale-bar';

/** One entry of the figure's key. */
export interface FigureKey {
  /** "Reference", "Product 1", "Model result". */
  name: string;
  /** A line layer's style; an area (a mask) has none. */
  line?: { color: string; lineDash: string; lineWidth: number; double?: boolean };
  /** An area's colour; grey when not given. */
  fill?: string;
}

/** CSS-pixel sizes of the band, multiplied by the figure's device scale. */
export const BAND_ROW = 28;
const PAD = 8;
const SWATCH = 22;
const GAP = 20;
const BAND_BG = '#0b1220';
const INK = '#e5e7eb';
/** The scale bar: white with a dark edge, so it reads on the band and in print. */
const BAR_INK = '#ffffff';
const BAR_H = 4;

/** Height of the band in figure pixels: a row for the scale bar and key when there is either, then the caption row. */
export function bandHeight(o: { bar: ScaleBar | null; keys: readonly FigureKey[]; caption: string | null }, scale: number): number {
  const rows = (o.bar || o.keys.length > 0 ? 1 : 0) + (o.caption ? 1 : 0);
  return Math.round(BAND_ROW * rows * scale);
}

/**
 * Draw the band at `top` of a figure `width` pixels wide. `bar.px` is in CSS
 * pixels of the view; it is drawn `bar.px × scale` figure pixels long, so it
 * measures the image above it exactly.
 */
export function drawBand(
  ctx: CanvasRenderingContext2D,
  o: { top: number; width: number; scale: number; bar: ScaleBar | null; keys: readonly FigureKey[]; caption: string | null },
): void {
  const { top, width, scale: s } = o;
  const h = bandHeight(o, s);
  if (h === 0) return;
  ctx.save();
  ctx.fillStyle = BAND_BG;
  ctx.fillRect(0, top, width, h);
  ctx.font = `${Math.round(13 * s)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  let row = top;
  if (o.bar || o.keys.length > 0) {
    const mid = row + (BAND_ROW * s) / 2;
    let x = Math.round(PAD * s);
    if (o.bar) {
      const len = Math.round(o.bar.px * s);
      const y = Math.round(mid - (BAR_H * s) / 2);
      ctx.fillStyle = '#000000';
      ctx.fillRect(x - 1, y - 1, len + 2, Math.round(BAR_H * s) + 2);
      ctx.fillStyle = BAR_INK;
      ctx.fillRect(x, y, len, Math.round(BAR_H * s));
      x += len + Math.round(6 * s);
      ctx.fillStyle = INK;
      ctx.fillText(o.bar.label, x, mid);
      x += ctx.measureText(o.bar.label).width + GAP * s;
    }
    for (const k of o.keys) {
      if (x > width - 40 * s) break;
      drawSwatch(ctx, k, x, mid, s);
      x += (SWATCH + 6) * s;
      ctx.fillStyle = INK;
      ctx.fillText(k.name, x, mid, Math.max(0, width - x - PAD * s));
      x += ctx.measureText(k.name).width + GAP * s;
    }
    row += BAND_ROW * s;
  }
  if (o.caption) {
    ctx.fillStyle = INK;
    ctx.fillText(o.caption, Math.round(PAD * s), row + (BAND_ROW * s) / 2, width - 2 * PAD * s);
  }
  ctx.restore();
}

function drawSwatch(ctx: CanvasRenderingContext2D, k: FigureKey, x: number, mid: number, s: number): void {
  const w = SWATCH * s;
  if (!k.line) {
    ctx.fillStyle = k.fill ?? '#9ca3af';
    ctx.globalAlpha = 0.7;
    ctx.fillRect(x, mid - 5 * s, w, 10 * s);
    ctx.globalAlpha = 1;
    return;
  }
  const { color, lineDash, lineWidth, double } = k.line;
  ctx.lineWidth = lineWidth * s;
  ctx.strokeStyle = color;
  ctx.setLineDash(double ? [] : lineDash ? lineDash.split(',').map((d) => Number(d) * s) : []);
  const ys = double ? [mid - 2.5 * s, mid + 2.5 * s] : [mid];
  for (const y of ys) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
