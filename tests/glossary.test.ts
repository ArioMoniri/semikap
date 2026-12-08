import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GLOSSARY, DIRECTIONS, directionText, term, termLabel } from '../src/lib/ui/glossary';

/**
 * The glossary (UX spec 9.1.6, 9.2) is the one source for metric and method
 * explanations: Term popovers read it now, the command palette's Help group later.
 */
describe('glossary', () => {
  it('has no duplicate ids', () => {
    const ids = GLOSSARY.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('covers the metric and method terms of spec 9.2', () => {
    const ids = new Set(GLOSSARY.map((t) => t.id));
    for (const id of [
      'dice',
      'iou',
      'hd95',
      'assd',
      'volume-error',
      'auroc',
      'delong',
      'mcnemar',
      'decision-cost',
      'decision-curve',
      'froc',
      'holm',
      'alpha',
      'input-change',
      'concordance',
      'stop-rule',
      'knn-k',
      'probe-folds',
      'jepa',
      'opset',
      'paired-comparison',
      'freeze',
      'agent-workups',
      'encoders-vlms',
      'idc',
      'browser-storage',
      // Threshold table (benchmarking plan, #50)
      'sensitivity',
      'specificity',
      'ppv',
      'npv',
      'f1',
      'youden-j',
      // Monitor › Alerts (Phase 3, #91)
      'cusum',
      'page-hinkley',
      'psi',
      'chi-square',
      'ks',
      'domain-classifier-auc',
      'mmd',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  for (const t of GLOSSARY) {
    describe(t.id, () => {
      it('has a label and a technical name', () => {
        expect(t.label.trim()).not.toBe('');
        expect(t.technical.trim()).not.toBe('');
      });
      it('has a one-line definition ending in a full stop', () => {
        expect(t.definition.trim()).not.toBe('');
        expect(t.definition).not.toMatch(/\n/);
        expect(t.definition.length).toBeLessThanOrEqual(120);
        expect(t.definition).toMatch(/[.)]$/);
      });
      it('has a valid direction', () => {
        expect(DIRECTIONS).toContain(t.direction);
      });
      it('gives a range or unit for every metric with a direction', () => {
        if (t.direction !== 'n/a') expect(t.range ?? t.unit, 'range or unit').toBeTruthy();
      });
      it('points its docs anchor at a heading that exists', () => {
        if (!t.docs) return;
        expect(t.docs).toMatch(/^[A-Z_]+\.md(#[a-z0-9-]+)?$/);
        const [file, anchor] = t.docs.split('#') as [string, string | undefined];
        const md = readFileSync(`docs/${file}`, 'utf8');
        if (anchor) expect(headingSlugs(md), `${t.docs}`).toContain(anchor);
      });
      it('has at most a one-line note on when to use it', () => {
        if (t.whenToUse === undefined) return;
        expect(t.whenToUse).not.toMatch(/\n/);
        expect(t.whenToUse.length).toBeLessThanOrEqual(120);
        expect(t.whenToUse).toMatch(/\.$/);
      });
    });
  }

  it('says when to use the main metrics and tests (spec 9.1.6)', () => {
    for (const id of [
      'dice',
      'hd95',
      'auroc',
      'delong',
      'mcnemar',
      'decision-curve',
      'froc',
      'holm',
    ] as const) {
      expect(term(id).whenToUse, id).toBeTruthy();
    }
  });

  it('describes the metrics as the code computes them', () => {
    // HD95 is symmetric: the worse of the two directed 95th percentiles.
    expect(term('hd95').definition).toMatch(/worse of the two directions/);
    // Mean IoU and mean Dice can rank models differently, so IoU is not called redundant.
    expect(term('iou').definition).not.toMatch(/same as Dice/i);
    expect(term('mcnemar').definition).toMatch(/only one of them is right/);
    expect(term('decision-curve').definition).toMatch(/Can be negative/);
    expect(term('decision-curve').range).not.toMatch(/^Up to/);
    expect(term('input-change').range).toMatch(/^About 0/);
    expect(term('jepa').definition).toMatch(/features \(not pixels\)/);
  });

  it('looks terms up by id', () => {
    expect(term('dice').technical).toBe('Dice');
    expect(() => term('nope' as never)).toThrow(/nope/);
  });

  it('keeps the technical name in parentheses in labels (rule 9.1.1)', () => {
    expect(termLabel(term('dice'))).toBe('Overlap with reference (Dice)');
    expect(termLabel(term('dice'), 'short')).toBe('Overlap (Dice)');
    expect(termLabel(term('hd95'), 'short')).toBe('Boundary error (HD95, mm)');
    expect(termLabel(term('volume-error'))).toBe('Volume error (mL)');
  });

  it('states direction in plain words (rule 9.1.2)', () => {
    expect(directionText('higher')).toBe('Higher is better');
    expect(directionText('lower')).toBe('Lower is better');
    expect(directionText('closer-to-0')).toBe('Closer to 0 is better');
    expect(directionText('n/a')).toBe('');
  });
});

/** GitHub heading anchors: lower case, punctuation dropped, spaces to hyphens, repeats numbered. */
function headingSlugs(md: string): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  let fenced = false;
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = m[1]!
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.push(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

describe('headingSlugs', () => {
  it('follows GitHub rules', () => {
    expect(
      headingSlugs('## 1. Paired comparison\n### Input drift: has it changed?\n## A\n## A')
    ).toEqual(['1-paired-comparison', 'input-drift-has-it-changed', 'a', 'a-1']);
    expect(headingSlugs('### World models (a clip, read as frames)')).toEqual([
      'world-models-a-clip-read-as-frames',
    ]);
  });
});
