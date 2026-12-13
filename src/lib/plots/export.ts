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
import type { ChartTable } from './kit';

/** Quote a CSV cell when it holds a comma, a quote or a line break. */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * RFC 4180 text for a chart's table: a header line, CRLF line ends, numbers
 * written in full. Save it through `downloadText` with the `bom` option on, so
 * spreadsheet programs read it as UTF-8.
 */
export function tableToCsv(table: ChartTable): string {
  const line = (cells: readonly (string | number | null)[]) =>
    cells.map((c) => csvCell(c === null ? '' : typeof c === 'number' ? (Number.isFinite(c) ? String(c) : '') : c)).join(',');
  return [line(table.columns.map((c) => c.label)), ...table.rows.map(line)].join('\r\n') + '\r\n';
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

export interface PngOptions {
  /** Device pixels per CSS pixel. Default 2. */
  scale?: number;
}

/** Paint a chart's SVG onto a new canvas at its natural size times `scale`, on the surface it sits on. */
function paintSvg(svg: SVGSVGElement, options: PngOptions = {}): HTMLCanvasElement {
  const scale = options.scale ?? 2;
  const { width, height } = svgSize(svg);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser gave no drawing surface.');
  ctx.fillStyle = backgroundBehind(svg);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const box = svg.viewBox.baseVal;
  ctx.scale(scale, scale);
  if (box && box.width > 0) ctx.translate(-box.x, -box.y);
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
