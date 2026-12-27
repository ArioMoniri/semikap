import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Glass surfaces (src/index.css, .glass and .glass-float). The tint is the
 * panel colour at --glass-alpha over a backdrop that --glass-filter blurs and
 * then pins to a range with contrast() and brightness(). Text on the result
 * must stay at 4.5:1 whatever the page shows behind it, in both themes. The
 * filter functions are worked out per channel in sRGB, as browsers apply the
 * CSS shorthand filters.
 */

const css = readFileSync('src/index.css', 'utf8');

type Rgb = [number, number, number];

function body(selector: RegExp): string {
  const m = selector.exec(css);
  if (!m) throw new Error(`no block for ${selector}`);
  return css.slice(m.index + m[0].length, css.indexOf('}', m.index));
}

function tokens(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of text.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[name!] = value!.trim();
  return out;
}

const dark = tokens(body(/:root,\s*\.dark\s*\{/));
const light = { ...dark, ...tokens(body(/html\.light\s*\{/)) };

function rgb(t: Record<string, string>, name: string): Rgb {
  let v = t[name];
  for (let i = 0; v && i < 4; i++) {
    const ref = /^var\(--([a-z0-9-]+)\)$/.exec(v);
    if (!ref) break;
    v = t[ref[1]!];
  }
  const m = /^(\d+)\s+(\d+)\s+(\d+)/.exec(v ?? '');
  if (!m) throw new Error(`--${name} is not an rgb triplet: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The range [lo, hi] (0–1) one channel of any backdrop can have after the filter. */
function backdropRange(filter: string): [number, number] {
  let lo = 0;
  let hi = 1;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  for (const [, fn, arg] of filter.matchAll(/([a-z-]+)\(([^)]*)\)/g)) {
    const x = Number.parseFloat(arg!);
    if (fn === 'blur') continue; // an average of what is behind: inside the same range
    if (fn === 'saturate') {
      // Saturation can push a channel anywhere.
      [lo, hi] = [0, 1];
    } else if (fn === 'contrast') {
      [lo, hi] = [clamp((lo - 0.5) * x + 0.5), clamp((hi - 0.5) * x + 0.5)];
    } else if (fn === 'brightness') {
      [lo, hi] = [clamp(lo * x), clamp(hi * x)];
    } else {
      throw new Error(`no rule for ${fn}() in --glass-filter`);
    }
  }
  return [lo, hi];
}

const TEXT = ['text', 'text-muted', 'text-subtle', 'accent', 'success', 'warning', 'danger'];

describe('glass surfaces keep text at WCAG AA over any backdrop', () => {
  for (const [name, t] of Object.entries({ dark, light })) {
    const alpha = Number(t['glass-alpha']);
    const tint = rgb(t, 'glass-tint');
    const [lo, hi] = backdropRange(t['glass-filter'] ?? '');
    const corners: Rgb[] = [];
    for (const r of [lo, hi]) for (const g of [lo, hi]) for (const b of [lo, hi]) corners.push([r * 255, g * 255, b * 255]);
    const surfaces = corners.map((c) => tint.map((v, i) => alpha * v + (1 - alpha) * c[i]!) as Rgb);

    it(`${name}: the tint is translucent and the backdrop is pinned`, () => {
      expect(alpha).toBeGreaterThan(0);
      expect(alpha).toBeLessThan(1);
      expect(hi - lo).toBeLessThan(1);
    });
    for (const fg of TEXT) {
      it(`${name}: ${fg} on glass ≥ 4.5:1`, () => {
        const worst = Math.min(...surfaces.map((s) => contrast(rgb(t, fg), s)));
        expect(worst).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe('the bars (no backdrop filter: only the canvas is behind them)', () => {
  for (const [name, t] of Object.entries({ dark, light })) {
    const alpha = Number(t['glass-alpha']);
    const canvas = rgb(t, 'bg-canvas');
    const bar = rgb(t, 'glass-tint').map((v, i) => alpha * v + (1 - alpha) * canvas[i]!) as Rgb;
    for (const fg of TEXT) {
      it(`${name}: ${fg} on a bar ≥ 4.5:1`, () => {
        expect(contrast(rgb(t, fg), bar)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe('glass falls back to a solid surface', () => {
  const flat = css.replace(/\s+/g, ' ');
  it('when the backdrop cannot be blurred', () => {
    expect(flat).toMatch(
      /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{ \.glass, \.glass-float::before \{ background-color: rgb\(var\(--glass-tint\)\); \}/
    );
  });
  it('when less transparency, more contrast or less motion is asked for, and in forced colours', () => {
    const m = /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\), \(prefers-reduced-motion: reduce\), \(forced-colors: active\) \{(.*?)\} \}/.exec(flat);
    expect(m).not.toBeNull();
    expect(m![1]).toContain('.glass, .glass-float::before, html[data-viewer] .glass-float::before');
    expect(m![1]).toContain('background-color: rgb(var(--glass-tint));');
    expect(m![1]).toContain('backdrop-filter: none;');
    expect(m![1]).toContain('-webkit-backdrop-filter: none;');
  });
  it('for menus, popovers and dialogs while a viewer is on screen', () => {
    expect(flat).toMatch(
      /html\[data-viewer\] \.glass-float::before \{ background-color: rgb\(var\(--glass-tint\)\); -webkit-backdrop-filter: none; backdrop-filter: none; \}/
    );
  });
  it('the frost is on a layer under the content, so fixed popovers inside a menu or dialog are not clipped to it', () => {
    const block = (sel: string) => new RegExp(`${sel.replace(/[.[\]:]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`).exec(flat)?.[1] ?? '';
    expect(block('.glass-float')).not.toContain('backdrop-filter');
    expect(block('.glass')).not.toContain('backdrop-filter');
    expect(block('.glass-float::before')).toContain('backdrop-filter: var(--glass-filter)');
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : [];
  });
}

describe('no glass in or over the viewers', () => {
  // The radiology viewer (its iframe) and the slide viewer with its tools, which sit on the slide.
  const viewers = walk('src/components').filter((f) => {
    const s = readFileSync(f, 'utf8');
    return /<iframe\b/.test(s) || /[\\/]pathology[\\/]Pathology(?:Shell|Tools|Viewer|Overlay)/.test(f);
  });
  it('finds the viewer files', () => {
    expect(viewers.some((f) => /OhifViewer\.tsx$/.test(f))).toBe(true);
    expect(viewers.some((f) => /PathologyTools\.tsx$/.test(f))).toBe(true);
  });
  for (const f of viewers) {
    it(f, () => {
      expect(readFileSync(f, 'utf8')).not.toMatch(/\bglass(?:-float)?\b|backdrop-(?:blur|filter)/);
    });
  }
});
