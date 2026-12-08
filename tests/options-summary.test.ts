import { describe, expect, it } from 'vitest';
import {
  alphaOptions,
  aurocOptions,
  decisionOptions,
  detectionOptions,
  optionsOpenKey,
  pairedOptions,
  readOptionsOpen,
  summarizeOptions,
  writeOptionsOpen,
} from '../src/lib/ui/options-summary';

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

describe('summarizeOptions', () => {
  it('joins the current values into one line and flags none as changed at defaults', () => {
    const s = summarizeOptions([
      { label: 'Multiplicity', value: 'holm', defaultValue: 'holm', text: 'Holm correction' },
      { label: 'α', value: 0.05, defaultValue: 0.05, text: 'α 0.05' },
    ]);
    expect(s).toEqual({ summary: 'Holm correction · α 0.05', changed: [], isDefault: true });
  });

  it('lists every setting that differs from its default', () => {
    const s = summarizeOptions([
      { label: 'Multiplicity', value: 'bh', defaultValue: 'holm', text: 'Benjamini–Hochberg' },
      { label: 'α', value: 0.1, defaultValue: 0.05, text: 'α 0.1' },
      { label: 'Margin', value: 0, defaultValue: 0, text: '' },
    ]);
    expect(s.changed).toEqual(['Multiplicity', 'α']);
    expect(s.isDefault).toBe(false);
    // Empty texts drop out of the summary.
    expect(s.summary).toBe('Benjamini–Hochberg · α 0.1');
  });
});

describe('call-site settings', () => {
  it('paired comparison: defaults are Holm, all pairs, α 0.05, no margin', () => {
    const at = pairedOptions({
      metric: 'dice',
      metricLabel: 'Dice',
      defaultMetric: 'dice',
      mode: 'all-pairs',
      adjust: 'holm',
      alpha: 0.05,
      margin: 0,
    });
    const s = summarizeOptions(at);
    expect(s.isDefault).toBe(true);
    expect(s.summary).toBe('Dice · all pairs · Holm correction · α 0.05 · equivalence off');
    const changed = summarizeOptions(
      pairedOptions({
        metric: 'iou',
        metricLabel: 'IoU',
        defaultMetric: 'dice',
        mode: 'vs-baseline',
        adjust: 'none',
        alpha: 0.05,
        margin: 0.02,
      })
    );
    expect(changed.changed).toEqual(['Metric', 'Comparisons', 'Multiplicity', 'Margin']);
    expect(changed.summary).toContain('each vs baseline');
    expect(changed.summary).toContain('no correction');
    expect(changed.summary).toContain('margin ±0.02');
  });

  it('paired comparison names the baseline it compares against', () => {
    const s = summarizeOptions(
      pairedOptions({
        metric: 'dice',
        metricLabel: 'Dice',
        defaultMetric: 'dice',
        mode: 'vs-baseline',
        baseline: 'nnUNet-3d',
        adjust: 'holm',
        alpha: 0.05,
        margin: 0,
      })
    );
    expect(s.summary).toContain('each vs nnUNet-3d');
    // Without a name it still reads.
    expect(
      summarizeOptions(
        pairedOptions({
          metric: 'dice',
          metricLabel: 'Dice',
          defaultMetric: 'dice',
          mode: 'vs-baseline',
          baseline: '',
          adjust: 'holm',
          alpha: 0.05,
          margin: 0,
        })
      ).summary
    ).toContain('each vs baseline');
  });

  it('significance level on its own (scores-file tools)', () => {
    expect(summarizeOptions(alphaOptions({ alpha: 0.05 }))).toMatchObject({
      isDefault: true,
      summary: 'α 0.05 (95% CI)',
    });
    expect(summarizeOptions(alphaOptions({ alpha: 0.1 }))).toMatchObject({
      isDefault: false,
      changed: ['α'],
      summary: 'α 0.1 (90% CI)',
    });
  });

  it('decision-aware: defaults are kernels at 0.1 and 0.3 with SD 0.03', () => {
    const s = summarizeOptions(
      decisionOptions({ nuKind: 'kernels', centers: '0.1, 0.3', width: 0.03, betaA: 2, betaB: 5 })
    );
    expect(s).toMatchObject({
      isDefault: true,
      summary: 'Around clinical thresholds 0.1, 0.3 · SD 0.03',
    });
    expect(
      summarizeOptions(
        decisionOptions({ nuKind: 'uniform', centers: '0.1, 0.3', width: 0.03, betaA: 2, betaB: 5 })
      )
    ).toMatchObject({
      isDefault: false,
      summary: 'Uniform (Brier / 2)',
    });
    expect(
      summarizeOptions(
        decisionOptions({ nuKind: 'beta', centers: '0.1, 0.3', width: 0.03, betaA: 1, betaB: 5 })
      ).summary
    ).toBe('Beta(1, 5)');
    // Spacing in the threshold list is not a change.
    expect(
      summarizeOptions(
        decisionOptions({ nuKind: 'kernels', centers: '0.1,0.3', width: 0.03, betaA: 2, betaB: 5 })
      ).isDefault
    ).toBe(true);
  });

  it('AUROC and detection thresholds', () => {
    expect(summarizeOptions(aurocOptions({ threshold: 0.5 }))).toMatchObject({
      isDefault: true,
      summary: 'McNemar at threshold 0.5',
    });
    expect(summarizeOptions(aurocOptions({ threshold: 0.4 })).changed).toEqual([
      'McNemar threshold',
    ]);
    expect(summarizeOptions(detectionOptions({ iou: 0.3 }))).toMatchObject({
      isDefault: true,
      summary: 'Match at IoU ≥ 0.30',
    });
    expect(summarizeOptions(detectionOptions({ iou: 0.5 })).isDefault).toBe(false);
  });
});

describe('remembered open state', () => {
  it('is namespaced per panel and per profile', () => {
    expect(optionsOpenKey('leaderboard.paired', 'alice')).toBe(
      'tamias.options.v1.leaderboard.paired__u_alice'
    );
    expect(optionsOpenKey('leaderboard.paired', null)).toBe(
      'tamias.options.v1.leaderboard.paired__u_local-default'
    );
  });

  it('defaults to closed and round-trips', () => {
    const store = memoryStore();
    expect(readOptionsOpen('detection', 'alice', store)).toBe(false);
    writeOptionsOpen('detection', 'alice', true, store);
    expect(readOptionsOpen('detection', 'alice', store)).toBe(true);
    expect(readOptionsOpen('detection', 'bob', store)).toBe(false);
    expect(readOptionsOpen('auroc', 'alice', store)).toBe(false);
    writeOptionsOpen('detection', 'alice', false, store);
    expect(readOptionsOpen('detection', 'alice', store)).toBe(false);
  });

  it('survives a store that throws or holds junk', () => {
    const bad = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {},
    };
    expect(readOptionsOpen('x', 'a', bad)).toBe(false);
    expect(() => writeOptionsOpen('x', 'a', true, bad)).not.toThrow();
    const junk = memoryStore();
    junk.setItem(optionsOpenKey('x', 'a'), 'maybe');
    expect(readOptionsOpen('x', 'a', junk)).toBe(false);
    expect(readOptionsOpen('x', 'a', null)).toBe(false);
  });
});
