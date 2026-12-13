/**
 * Figure files for Evaluate › Many models: a chart's SVG as a standalone
 * vector file, a 300-dpi PNG, and the light theme the exports are drawn in.
 *
 * Ported in part from the released line (v0.16.2, src/lib/ui/figure-export.ts:
 * the pHYs tag). The released figures were drawn by their own SVG code with
 * fixed colours; here they are the chart kit's (src/components/plots), whose
 * colours are the theme's tokens. So a vector file is made from the drawing
 * on the page with each element's computed paint written onto it as
 * attributes (no classes, no CSS variables: it opens the same in any editor),
 * and the PNG is painted by the kit's own painter (../plots/export svgToPng),
 * which never loads the SVG as an image: nothing depends on `blob:` or
 * `data:` image sources and no request is made.
 *
 * Exports are drawn in the light theme on white, whichever theme is on
 * screen: {@link lightThemeStyle} gives the light tokens as inline custom
 * properties, which a container sets so everything inside it resolves them.
 */
import { crc32 } from '../export/zip';

/** 300 dpi relative to 96 CSS px per inch. */
export const EXPORT_SCALE = 300 / 96;

/** Insert (or replace) a pHYs chunk so image viewers read the PNG as `dpi`. */
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array {
  const sig = 8;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const ihdrLen = dv.getUint32(sig);
  const afterIhdr = sig + 12 + ihdrLen;
  const parts: Uint8Array[] = [png.subarray(0, afterIhdr)];
  let p = afterIhdr;
  while (p + 8 <= png.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8));
    if (type !== 'pHYs') parts.push(png.subarray(p, p + 12 + len));
    p += 12 + len;
  }
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const cv = new DataView(chunk.buffer);
  cv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  cv.setUint32(8, ppm);
  cv.setUint32(12, ppm);
  chunk[16] = 1; // unit: metre
  cv.setUint32(17, crc32(chunk.subarray(4, 17)));
  parts.splice(1, 0, chunk);
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
}

/** The theme's tokens for light mode (the `html.light` rule of src/index.css), as inline custom properties. */
export function lightThemeStyle(): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof document === 'undefined') return out;
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    const visit = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        // Inside @layer or @media blocks too.
        if (typeof CSSGroupingRule !== 'undefined' && rule instanceof CSSGroupingRule) visit(rule.cssRules);
        if (!(rule instanceof CSSStyleRule) || !rule.selectorText.split(',').some((s) => s.trim() === 'html.light')) continue;
        for (let i = 0; i < rule.style.length; i++) {
          const name = rule.style.item(i);
          if (name.startsWith('--')) out[name] = rule.style.getPropertyValue(name).trim();
        }
      }
    };
    visit(rules);
  }
  return out;
}

const PAINT = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity'] as const;
const TEXT = ['font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline'] as const;

/**
 * A chart's SVG as a standalone file: a copy with every element's computed
 * paint and text style as attributes, without the parts the kit marks
 * `data-export="skip"` (focus rings, pointer targets), the accessibility
 * attributes and the classes, on a white background when `background` is
 * given. The live element is not changed.
 */
export function standaloneSvg(svg: SVGSVGElement, background?: string): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const live = [svg, ...Array.from(svg.querySelectorAll('*'))];
  const dup = [copy, ...Array.from(copy.querySelectorAll('*'))];
  live.forEach((el, i) => {
    const out = dup[i]!;
    if (el.getAttribute('data-export') === 'skip') {
      out.setAttribute('data-export', 'skip');
      return;
    }
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      out.setAttribute('data-export', 'skip');
      return;
    }
    if (el !== svg) {
      for (const p of PAINT) {
        const v = cs.getPropertyValue(p);
        if (v && v !== 'normal') out.setAttribute(p, v);
      }
      if (el.localName === 'text') for (const p of TEXT) {
        const v = cs.getPropertyValue(p);
        if (v) out.setAttribute(p, v);
      }
    }
    for (const a of ['class', 'style', 'tabindex', 'role', 'aria-label', 'aria-describedby', 'aria-hidden', 'focusable']) out.removeAttribute(a);
    for (const a of Array.from(out.attributes)) if (a.name.startsWith('data-') && a.name !== 'data-export') out.removeAttribute(a.name);
  });
  for (const el of Array.from(copy.querySelectorAll('[data-export="skip"]'))) el.remove();
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const box = svg.viewBox.baseVal;
  const width = box && box.width > 0 ? box.width : svg.width.baseVal.value;
  const height = box && box.height > 0 ? box.height : svg.height.baseVal.value;
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  if (background) {
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(box?.x ?? 0));
    bg.setAttribute('y', String(box?.y ?? 0));
    bg.setAttribute('width', String(width));
    bg.setAttribute('height', String(height));
    bg.setAttribute('fill', background);
    copy.insertBefore(bg, copy.firstChild);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}\n`;
}
