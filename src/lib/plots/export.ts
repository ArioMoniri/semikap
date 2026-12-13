/**
 * Chart downloads: the table behind a chart as CSV text, and the chart
 * itself as a PNG.
 *
 * The PNG is painted straight onto a canvas from the chart's own SVG
 * elements, with the colours and fonts the page has computed for them. The
 * SVG is never serialised and never loaded as an image, so nothing here
 * depends on `data:` or `blob:` image sources in the Content-Security-Policy,
 * theme variables need no inlining, and the text uses the page's own font.
 * No network request is made.
 *
 * The painter knows the shapes the chart kit draws: rect, circle, line,
 * polyline, polygon, path and single-run text, inside nested groups with
 * `transform` attributes. An element marked `data-export="skip"` (focus
 * rings, pointer targets) is left out.
 */
import { csvCell } from '../monitor/csv';
import { isMissing, type ChartTable } from './kit';

/** Text that is nothing but a number, as a spreadsheet reads it: "-3", "+7", "0.25", "-1e-3". */
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * A text cell made safe for a spreadsheet: one that starts with =, +, -, @,
 * a tab or a carriage return would be run as a formula there, so it gets a
 * leading apostrophe and is read as text. Text that is only a number (a
 * slice label "-3") is no formula and stays as it is. Quoting is the shared
 * `csvCell`.
 */
export function csvText(value: string): string {
  return csvCell(/^[=+\-@\t\r]/.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value);
}

/**
 * A number as the CSV writes it: every digit it has. 15 significant digits
 * are kept, which loses nothing a measurement holds and drops the tail that
 * arithmetic leaves behind (183.42000000000004 is 183.42). With `precision`,
 * a number that is not whole is rounded to that many significant digits.
 * Nothing for a missing value.
 */
export function csvNumber(value: number | null, precision?: number): string {
  if (isMissing(value)) return '';
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(precision ?? 15)));
}

/**
 * RFC 4180 text for a chart's table: a header line and CRLF line ends. A
 * missing value (null or not a finite number) is an empty field; numbers are
 * never changed into text, and are written in full unless their column sets
 * `csvPrecision`. Save it through `downloadText` with the `bom` option on,
 * so spreadsheet programs read it as UTF-8.
 */
export function tableToCsv(table: ChartTable): string {
  const line = (cells: readonly (string | number | null)[], header = false) =>
    cells.map((c, i) => (typeof c === 'string' ? csvText(c) : csvNumber(c, header ? undefined : table.columns[i]?.csvPrecision))).join(',');
  return [line(table.columns.map((c) => c.label), true), ...table.rows.map((r) => line(r))].join('\r\n') + '\r\n';
}

export const CSV_TYPE = 'text/csv;charset=utf-8';

/** A file-name stem from a chart title: lower case, words joined by hyphens. */
export function fileStem(title: string): string {
  const stem = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return stem || 'chart';
}

/** The chart's natural size in CSS px: its viewBox, else its width and height attributes. */
function svgSize(svg: SVGSVGElement): { width: number; height: number } {
  const box = svg.viewBox.baseVal;
  if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  const rect = svg.getBoundingClientRect();
  return {
    width: svg.width.baseVal.value || rect.width,
    height: svg.height.baseVal.value || rect.height,
  };
}

const num = (el: Element, name: string) => Number.parseFloat(el.getAttribute(name) ?? '') || 0;

/** The outline of one shape, or null for an element that is not a shape. */
function shapePath(el: Element): Path2D | null {
  const path = new Path2D();
  switch (el.localName) {
    case 'rect': {
      const [x, y, w, h] = [num(el, 'x'), num(el, 'y'), num(el, 'width'), num(el, 'height')];
      const r = Math.min(num(el, 'rx') || num(el, 'ry'), w / 2, h / 2);
      if (r > 0) path.roundRect(x, y, w, h, r);
      else path.rect(x, y, w, h);
      return path;
    }
    case 'circle':
      path.arc(num(el, 'cx'), num(el, 'cy'), num(el, 'r'), 0, Math.PI * 2);
      return path;
    case 'line':
      path.moveTo(num(el, 'x1'), num(el, 'y1'));
      path.lineTo(num(el, 'x2'), num(el, 'y2'));
      return path;
    case 'polyline':
    case 'polygon': {
      const pts = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < pts.length; i += 2) {
        if (i === 0) path.moveTo(pts[i]!, pts[i + 1]!);
        else path.lineTo(pts[i]!, pts[i + 1]!);
      }
      if (el.localName === 'polygon') path.closePath();
      return path;
    }
    case 'path':
      return new Path2D(el.getAttribute('d') ?? '');
    default:
      return null;
  }
}

const isPaint = (v: string) => v !== '' && v !== 'none' && v !== 'transparent';
const alpha = (v: string) => {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 1;
};

function paintElement(ctx: CanvasRenderingContext2D, el: Element, inherited: number): void {
  if (el.getAttribute('data-export') === 'skip') return;
  const tag = el.localName;
  if (tag === 'title' || tag === 'desc' || tag === 'defs' || tag === 'style') return;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  const opacity = inherited * alpha(cs.opacity);
  if (opacity <= 0) return;

  ctx.save();
  const m = (el as SVGGraphicsElement).transform?.baseVal.consolidate()?.matrix;
  if (m) ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);

  if (tag === 'g' || tag === 'svg' || tag === 'a') {
    for (const child of el.children) paintElement(ctx, child, opacity);
  } else if (tag === 'text') {
    if (isPaint(cs.fill)) {
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const anchor = cs.textAnchor;
      ctx.textAlign = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left';
      const base = cs.dominantBaseline;
      ctx.textBaseline =
        base === 'central' || base === 'middle' ? 'middle' : base === 'hanging' || base === 'text-before-edge' ? 'top' : 'alphabetic';
      ctx.globalAlpha = opacity * alpha(cs.fillOpacity);
      ctx.fillStyle = cs.fill;
      ctx.fillText(el.textContent ?? '', num(el, 'x'), num(el, 'y'));
    }
  } else {
    const path = shapePath(el);
    if (path) {
      if (isPaint(cs.fill) && tag !== 'line' && tag !== 'polyline') {
        ctx.globalAlpha = opacity * alpha(cs.fillOpacity);
        ctx.fillStyle = cs.fill;
        ctx.fill(path);
      }
      const width = Number.parseFloat(cs.strokeWidth);
      if (isPaint(cs.stroke) && width > 0) {
        ctx.globalAlpha = opacity * alpha(cs.strokeOpacity);
        ctx.strokeStyle = cs.stroke;
        ctx.lineWidth = width;
        ctx.lineCap = cs.strokeLinecap as CanvasLineCap;
        ctx.lineJoin = cs.strokeLinejoin as CanvasLineJoin;
        const dash = cs.strokeDasharray;
        ctx.setLineDash(dash && dash !== 'none' ? dash.split(/[\s,]+/).map((d) => Number.parseFloat(d)) : []);
        ctx.stroke(path);
      }
    }
  }
  ctx.restore();
}

/** The first background colour behind the element that is not transparent. */
function backgroundBehind(el: Element): string {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const bg = getComputedStyle(node).backgroundColor;
    if (bg && bg !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(bg)) return bg;
  }
  return getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)';
}

/** A line of words to put on the image, in the face and colour of an element of the page. */
export interface PngWords {
  text: string;
  /** The element whose font and colour the words take (the frame's heading, its caption). */
  like: Element;
}

export interface PngOptions {
  /** Device pixels per CSS pixel. Default 2. */
  scale?: number;
  /** Clear space around the chart, in CSS px. Default 0; ChartFrame asks for 12. */
  padding?: number;
  /** Written above the chart, so the image says what it shows when it stands alone in a report. */
  title?: PngWords;
  /** Written under the chart. */
  caption?: PngWords;
}

interface Block {
  lines: string[];
  font: string;
  color: string;
  lineHeight: number;
}

/** The words broken into lines that fit `width`, with the font and colour of their element. */
function block(ctx: CanvasRenderingContext2D, words: PngWords | undefined, width: number): Block | null {
  if (!words?.text.trim()) return null;
  const cs = getComputedStyle(words.like);
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const size = Number.parseFloat(cs.fontSize) || 12;
  ctx.font = font;
  const lines: string[] = [];
  let line = '';
  for (const word of words.text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (!line || ctx.measureText(next).width <= width) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return { lines, font, color: cs.color, lineHeight: Number.parseFloat(cs.lineHeight) || Math.round(size * 1.4) };
}

function write(ctx: CanvasRenderingContext2D, b: Block, x: number, y: number): void {
  ctx.font = b.font;
  ctx.fillStyle = b.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  b.lines.forEach((line, i) => ctx.fillText(line, x, y + i * b.lineHeight + b.lineHeight / 2));
}

/** Space between the title, the chart and the caption on the image. */
const BLOCK_GAP = 8;

/**
 * Paint a chart's SVG onto a new canvas at its natural size times `scale`,
 * on the surface it sits on, with the padding, title and caption asked for.
 */
function paintSvg(svg: SVGSVGElement, options: PngOptions = {}): HTMLCanvasElement {
  const scale = options.scale ?? 2;
  const pad = options.padding ?? 0;
  const { width, height } = svgSize(svg);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser gave no drawing surface.');
  const title = block(ctx, options.title, width);
  const caption = block(ctx, options.caption, width);
  const above = title ? title.lines.length * title.lineHeight + BLOCK_GAP : 0;
  const under = caption ? caption.lines.length * caption.lineHeight + BLOCK_GAP : 0;
  canvas.width = Math.round((width + pad * 2) * scale);
  canvas.height = Math.round((height + pad * 2 + above + under) * scale);
  ctx.fillStyle = backgroundBehind(svg);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  if (title) write(ctx, title, pad, pad);
  if (caption) write(ctx, caption, pad, pad + above + height + BLOCK_GAP);
  ctx.translate(pad, pad + above);
  const box = svg.viewBox.baseVal;
  if (box && box.width > 0) ctx.translate(-box.x, -box.y);
  ctx.globalAlpha = 1;
  for (const child of svg.children) paintElement(ctx, child, 1);
  return canvas;
}

/** A chart's SVG as a PNG blob, made in the page. */
export async function svgToPng(svg: SVGSVGElement, options: PngOptions = {}): Promise<Blob> {
  // Text is drawn with the page's fonts: wait until they have loaded.
  await document.fonts?.ready;
  const canvas = paintSvg(svg, options);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be encoded.'))), 'image/png');
  });
}
