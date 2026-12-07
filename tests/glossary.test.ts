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
      it('points its docs anchor at a docs file', () => {
        if (t.docs) expect(t.docs).toMatch(/^[A-Z_]+\.md(#[a-z0-9-]+)?$/);
      });
    });
  }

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
