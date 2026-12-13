/**
 * Chart kit: the real width of a piece of text, measured in the page with a
 * canvas and remembered. The charts lay their labels out with it, so a label
 * is cut where it stops fitting and not where an average says it might.
 *
 * Where there is no page (the server, unit tests) it falls back to the
 * estimate in ./kit. Widths measured before the web font has loaded are
 * thrown away when it arrives; `subscribeFonts` tells a chart to lay out again
 * with `currentMeasure`.
 */
import { textWidth, type Measure } from './kit';

let ctx: CanvasRenderingContext2D | null | undefined;
let family = 'sans-serif';
const widths = new Map<string, number>();
const listeners = new Set<() => void>();

function fontsChanged(): void {
  widths.clear();
  // A new function, so a layout that depends on the measure is worked out again.
  handle = (text, fontPx, weight) => measureText(text, fontPx, weight);
  for (const tell of listeners) tell();
}

function context(): CanvasRenderingContext2D | null {
  if (ctx !== undefined) return ctx;
  if (typeof document === 'undefined' || !document.body) return null;
  ctx = document.createElement('canvas').getContext('2d');
  if (ctx) {
    // Chart text takes the page's own face.
    family = getComputedStyle(document.body).fontFamily || family;
    document.fonts?.addEventListener?.('loadingdone', fontsChanged);
  }
  return ctx;
}

/** The width of `text` in px in the page's face; an estimate where there is no page. */
const measureText: Measure = (text, fontPx, weight = 400) => {
  const c = context();
  if (!c) return textWidth(text, fontPx);
  const key = `${weight}/${fontPx}/${text}`;
  let width = widths.get(key);
  if (width === undefined) {
    c.font = `${weight} ${fontPx}px ${family}`;
    width = c.measureText(text).width;
    if (widths.size > 4000) widths.clear();
    widths.set(key, width);
  }
  return width;
};

/** Call back when a font has loaded and earlier widths no longer hold. Returns the way to stop. */
export function subscribeFonts(tell: () => void): () => void {
  listeners.add(tell);
  return () => listeners.delete(tell);
}

let handle: Measure = (text, fontPx, weight) => measureText(text, fontPx, weight);

/** The measure to lay out with now. It is a different function after each font load, and the same one in between. */
export function currentMeasure(): Measure {
  return handle;
}
