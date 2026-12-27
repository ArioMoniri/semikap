/**
 * Clinical wording guard (#263): no screen may claim a product is validated,
 * approved, certified, pre-registered, or that a result proves or guarantees
 * anything. TAMIAS reports whether a pre-stated target was met on these cases;
 * it never says a product is safe or validated.
 *
 * Every file under src/components is read as text, comments included, so a
 * claim cannot hide in a string built across lines.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'src/components');

const BANNED = /\b(validated|approved|certified|pre-?registered|proves|guarantees)\b/gi;

/**
 * Allowed uses, each matched on the words around the hit. Only code identifiers
 * or quoted standards and terms of art belong here, each with its reason.
 */
const EXCEPTIONS: { pattern: RegExp; why: string }[] = [
  {
    // BenchmarkStatsPanel: "tests that stay valid on cross-validated or resampled data".
    pattern: /\bcross-validated\b/i,
    why: 'Statistics term (k-fold cross-validation, a resampling scheme); it makes no claim about a product.',
  },
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(tsx?|css)$/.test(name) ? [p] : [];
  });
}

/** Every banned word in `text` that no exception covers, as "file:line: word". */
function bannedHits(text: string, file: string): string[] {
  const out: string[] = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(BANNED)) {
      const at = m.index ?? 0;
      // Exempt only when the hit lies inside a match of an exception.
      const covered = EXCEPTIONS.some((e) =>
        [...line.matchAll(new RegExp(e.pattern.source, 'gi'))].some((x) => x.index! <= at && at + m[0].length <= x.index! + x[0].length),
      );
      if (covered) continue;
      out.push(`${file}:${i + 1}: ${m[0]}`);
    }
  });
  return out;
}

describe('clinical wording in src/components', () => {
  it('uses none of the banned claim words', () => {
    const hits = files(DIR).flatMap((f) => bannedHits(readFileSync(f, 'utf8'), relative(ROOT, f)));
    expect(hits).toEqual([]);
  });

  it('finds each banned word, and the exceptions cover only what they name', () => {
    const text = [
      'The model is validated.',
      'FDA approved',
      'CE certified product',
      'a pre-registered plan',
      'a preregistered plan',
      'This proves it works.',
      'It guarantees safety.',
      'valid on cross-validated data',
      'cross-validated, and validated',
    ].join('\n');
    expect(bannedHits(text, 'x')).toEqual([
      'x:1: validated',
      'x:2: approved',
      'x:3: certified',
      'x:4: pre-registered',
      'x:5: preregistered',
      'x:6: proves',
      'x:7: guarantees',
      'x:9: validated',
    ]);
  });

  it('gives every exception a reason', () => {
    for (const e of EXCEPTIONS) expect(e.why.length).toBeGreaterThan(20);
  });
});
