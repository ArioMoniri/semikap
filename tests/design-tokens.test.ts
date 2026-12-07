import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Design system guards (G9): token colour pairs meet WCAG AA, and the shell's
 * components use tokens, not ad-hoc colours, sizes, gradients or emoji.
 */

const css = readFileSync('src/index.css', 'utf8');

function block(selector: RegExp): Record<string, [number, number, number]> {
  const m = selector.exec(css);
  if (!m) throw new Error(`no block for ${selector}`);
  const body = css.slice(m.index + m[0].length, css.indexOf('}', m.index));
  const out: Record<string, [number, number, number]> = {};
  for (const [, name, r, g, b] of body.matchAll(/--([a-z-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)) {
    out[name!] = [Number(r), Number(g), Number(b)];
  }
  return out;
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themes = {
  dark: block(/:root,\s*\.dark\s*\{/),
  light: block(/html\.light\s*\{/),
};

/** [foreground, background, minimum ratio]. 4.5 for text, 3 for UI parts. */
const PAIRS: Array<[string, string, number]> = [
  ['text', 'bg-canvas', 4.5],
  ['text', 'bg-panel', 4.5],
  ['text', 'bg-raised', 4.5],
  ['text', 'bg-hover', 4.5],
  ['text-muted', 'bg-canvas', 4.5],
  ['text-muted', 'bg-panel', 4.5],
  ['text-muted', 'bg-raised', 4.5],
  ['text-muted', 'bg-hover', 4.5],
  ['text-subtle', 'bg-canvas', 4.5],
  ['text-subtle', 'bg-panel', 4.5],
  ['text-subtle', 'bg-raised', 4.5],
  ['accent', 'bg-panel', 4.5],
  ['accent', 'bg-canvas', 4.5],
  ['accent', 'bg-raised', 4.5],
  ['accent-contrast', 'accent-fill', 4.5],
  ['accent-contrast', 'accent-fill-hover', 4.5],
  ['success', 'bg-panel', 4.5],
  ['warning', 'bg-panel', 4.5],
  ['danger', 'bg-panel', 4.5],
  ['success', 'bg-canvas', 4.5],
  ['warning', 'bg-canvas', 4.5],
  ['danger', 'bg-canvas', 4.5],
  ['focus', 'bg-panel', 3],
  ['focus', 'bg-canvas', 3],
  ['border-strong', 'bg-panel', 1.4],
];

describe('design tokens', () => {
  for (const [name, t] of Object.entries(themes)) {
    it(`${name} theme defines every token`, () => {
      expect(Object.keys(t).sort()).toEqual(Object.keys(themes.dark).sort());
    });
    for (const [fg, bg, min] of PAIRS) {
      it(`${name}: ${fg} on ${bg} ≥ ${min}:1`, () => {
        expect(t[fg], fg).toBeDefined();
        expect(t[bg], bg).toBeDefined();
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min);
      });
    }
  }
});

/** Components that belong to other in-flight work and are not restyled here. */
const EXEMPT = [/[\\/]pathology[\\/]/];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

const RULES: Array<[string, RegExp]> = [
  ['emoji or status glyph', /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u],
  ['raw Tailwind palette colour', /\b(?:bg|text|border|ring|from|to|via|fill|stroke|divide|outline|accent|placeholder)-(?:slate|gray|zinc|neutral|stone|blue|sky|indigo|violet|purple|fuchsia|pink|rose|red|orange|amber|yellow|lime|green|emerald|teal|cyan|white|black|tamias)\b/],
  ['arbitrary font size', /\btext-\[\d+px\]/],
  ['gradient', /\bbg-gradient-/],
  ['wide tracking', /\btracking-\[0?\.(?:[1-9]|0[5-9])/],
  ['version number in UI', /['">]\s*v0\.\d+\.\d+/],
];

describe('components use the design system', () => {
  const files = walk('src/components').filter((f) => !EXEMPT.some((re) => re.test(f)));
  for (const file of files) {
    it(file, () => {
      const problems: string[] = [];
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const code = line.trim();
          if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return;
          for (const [what, re] of RULES) if (re.test(line)) problems.push(`${i + 1}: ${what}: ${code.slice(0, 120)}`);
        });
      expect(problems).toEqual([]);
    });
  }
});
