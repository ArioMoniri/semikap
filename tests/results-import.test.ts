import { describe, expect, it } from 'vitest';
import {
  parseSegResultsCsv,
  pairSegResults,
  parseClsResultsCsv,
  MetricRangeError,
  missingCellsNote,
  readSegResults,
  type SegResultRow,
} from '../src/lib/stats/results-import';

describe('parseSegResultsCsv — comma, 2 models, 3 cases', () => {
  const csv = [
    'caseId,model,dice,iou',
    'c1,modelA,0.90,0.82',
    'c1,modelB,0.80,0.67',
    'c2,modelA,0.70,0.54',
    'c2,modelB,0.60,0.43',
    'c3,modelA,0.50,0.33',
    'c3,modelB,0.40,0.25',
  ].join('\n');

  it('parses 6 rows with the right fields', () => {
    const rows = parseSegResultsCsv(csv);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({ caseId: 'c1', model: 'modelA', dice: 0.9, iou: 0.82 });
    expect(rows[5]).toEqual({ caseId: 'c3', model: 'modelB', dice: 0.4, iou: 0.25 });
  });

  it('pairs by case and computes A-B diffs for dice', () => {
    const rows = parseSegResultsCsv(csv);
    const paired = pairSegResults(rows, 'modelA', 'modelB', 'dice');
    expect(paired.caseIds).toEqual(['c1', 'c2', 'c3']);
    expect(paired.a).toEqual([0.9, 0.7, 0.5]);
    expect(paired.b).toEqual([0.8, 0.6, 0.4]);
    // 0.9-0.8, 0.7-0.6, 0.5-0.4 (allow fp slack)
    expect(paired.diffs[0]!).toBeCloseTo(0.1, 12);
    expect(paired.diffs[1]!).toBeCloseTo(0.1, 12);
    expect(paired.diffs[2]!).toBeCloseTo(0.1, 12);
  });

  it('pairs on iou too', () => {
    const rows = parseSegResultsCsv(csv);
    const paired = pairSegResults(rows, 'modelA', 'modelB', 'iou');
    expect(paired.a).toEqual([0.82, 0.54, 0.33]);
    expect(paired.b).toEqual([0.67, 0.43, 0.25]);
  });
});

describe('parseSegResultsCsv — TAB delimited + header aliases', () => {
  const tsv = [
    'Case\tMethod\tDSC\tJaccard\tHD95',
    'a1\tunet\t0.95\t0.90\t3.2',
    'a1\tnnunet\t0.97\t0.94\t2.1',
  ].join('\n');

  it('auto-detects TAB and resolves DSC/Jaccard/HD95 aliases', () => {
    const rows = parseSegResultsCsv(tsv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      caseId: 'a1',
      model: 'unet',
      dice: 0.95,
      iou: 0.9,
      hd95Mm: 3.2,
    });
    expect(rows[1]!.hd95Mm).toBe(2.1);
  });

  it('pairs hd95 with correct sign', () => {
    const rows = parseSegResultsCsv(tsv);
    const paired = pairSegResults(rows, 'unet', 'nnunet', 'hd95Mm');
    expect(paired.caseIds).toEqual(['a1']);
    expect(paired.diffs[0]!).toBeCloseTo(3.2 - 2.1, 12);
  });
});

describe('pairSegResults — unpaired / missing-metric cases dropped', () => {
  it('drops a case present for only one model', () => {
    const rows: SegResultRow[] = [
      { caseId: 'c1', model: 'A', dice: 0.9 },
      { caseId: 'c1', model: 'B', dice: 0.8 },
      { caseId: 'c2', model: 'A', dice: 0.7 }, // no B row
    ];
    const paired = pairSegResults(rows, 'A', 'B', 'dice');
    expect(paired.caseIds).toEqual(['c1']);
    expect(paired.diffs).toHaveLength(1);
  });

  it('drops a case missing the chosen metric for one model', () => {
    const rows: SegResultRow[] = [
      { caseId: 'c1', model: 'A', dice: 0.9, iou: 0.8 },
      { caseId: 'c1', model: 'B', dice: 0.8 }, // no iou
    ];
    const onDice = pairSegResults(rows, 'A', 'B', 'dice');
    expect(onDice.caseIds).toEqual(['c1']);
    const onIou = pairSegResults(rows, 'A', 'B', 'iou');
    expect(onIou.caseIds).toEqual([]);
  });

  it('preserves first-appearance order', () => {
    const rows: SegResultRow[] = [
      { caseId: 'z', model: 'A', dice: 0.5 },
      { caseId: 'a', model: 'A', dice: 0.6 },
      { caseId: 'z', model: 'B', dice: 0.4 },
      { caseId: 'a', model: 'B', dice: 0.55 },
    ];
    const paired = pairSegResults(rows, 'A', 'B', 'dice');
    expect(paired.caseIds).toEqual(['z', 'a']);
  });
});

describe('parseSegResultsCsv — error cases', () => {
  it('throws when the dice column is missing', () => {
    const csv = ['caseId,model,iou', 'c1,A,0.8'].join('\n');
    expect(() => parseSegResultsCsv(csv)).toThrow(/Column "Dice" not found\. Accepted names: dice, DSC/);
  });

  it('throws when caseId column is missing', () => {
    const csv = ['model,dice', 'A,0.8'].join('\n');
    expect(() => parseSegResultsCsv(csv)).toThrow(/Column "case ID" not found\. Accepted names: caseId, case_id, CaseID, case/);
  });

  it('throws on unparseable dice', () => {
    const csv = ['caseId,model,dice', 'c1,A,notanumber'].join('\n');
    expect(() => parseSegResultsCsv(csv)).toThrow(/Row 2: Dice value "notanumber" is not a number/);
  });

  it('skips blank lines', () => {
    const csv = ['caseId,model,dice', '', 'c1,A,0.8', '  ', 'c2,A,0.7'].join('\n');
    expect(parseSegResultsCsv(csv)).toHaveLength(2);
  });
});

describe('missing metric cells (issue 70)', () => {
  // Synthetic: 2 models × 15 cases; Dice is NaN in 2 rows and HD95 in 1 (as the tester's nan-dice.csv).
  const lines = ['caseId,patientId,model,dice,hd95'];
  for (let i = 1; i <= 15; i++) {
    for (const m of ['Alpha', 'Beta']) {
      const row = lines.length + 1;
      const dice = row === 9 || row === 18 ? 'NaN' : (0.85 + (i % 4) * 0.01).toFixed(3);
      const hd = row === 25 ? 'NA' : (8 + (i % 3) * 0.1).toFixed(2);
      lines.push(`c${i},P${i},${m},${dice},${hd}`);
    }
  }
  const text = lines.join('\n');

  it('imports every row and keeps NaN / NA cells as missing', () => {
    const { rows, missing } = readSegResults(text);
    expect(rows).toHaveLength(30);
    expect(missing).toEqual({ dice: [9, 18], hd95Mm: [25] });
    expect(rows[7]).toEqual({ caseId: 'c4', patientId: 'P4', model: 'Beta', hd95Mm: 8.1 });
    expect(rows[7]!.dice).toBeUndefined();
  });

  it('says how many cells are missing, in plain words', () => {
    expect(missingCellsNote(readSegResults(text).missing)).toBe(
      '2 rows have no Dice value (rows 9 and 18). 1 row has no HD95 value (row 25). Those cases are left out of that measure only.',
    );
    expect(missingCellsNote({ dice: [], hd95Mm: [] })).toBeNull();
    expect(missingCellsNote({ assd: [2, 3, 4, 5, 6] })).toBe(
      '5 rows have no ASSD value (rows 2, 3, 4 and 2 more). Those cases are left out of that measure only.',
    );
  });

  it('every missing token counts as missing, never as "empty"', () => {
    const tokens = ['', 'NaN', 'nan', 'NA', 'n/a', 'null', 'None', '-'];
    const csv = ['caseId,model,dice', 'c0,A,0.9', ...tokens.map((t, i) => `c${i + 1},A,${t}`)].join('\n');
    const { missing } = readSegResults(csv);
    expect(missing.dice).toHaveLength(tokens.length);
  });

  it('refuses a Dice column with no value at all, naming the column and rows', () => {
    const csv = ['caseId,model,dice', 'c1,A,NaN', 'c2,A,', 'c1,B,NA'].join('\n');
    expect(() => readSegResults(csv)).toThrow('The Dice column has no values (rows 2, 3 and 4).');
  });

  it('lists every unreadable cell by row and column, up to five, before refusing', () => {
    const csv = ['caseId,model,dice,hd95', 'c1,A,abc,1', 'c2,A,0.8,x', ...Array.from({ length: 5 }, (_, i) => `c${i + 3},A,?,2`)].join('\n');
    let message = '';
    try {
      readSegResults(csv);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('Row 2: Dice value "abc" is not a number.');
    expect(message).toContain('Row 3: HD95 (mm) value "x" is not a number.');
    expect(message).toContain('… and 2 more cells.');
    expect(message).toMatch(/Nothing was imported\.$/);
  });
});

describe('parseClsResultsCsv', () => {
  it('parses a comma classification CSV with label coercion', () => {
    const csv = [
      'caseId,label,scoreA,scoreB',
      'c1,1,0.9,0.7',
      'c2,positive,0.6,0.8',
      'c3,false,0.2,0.1',
      'c4,0,0.4,0.3',
    ].join('\n');
    const rows = parseClsResultsCsv(csv);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({ caseId: 'c1', label: 1, scoreA: 0.9, scoreB: 0.7 });
    expect(rows[1]!.label).toBe(1); // positive
    expect(rows[2]!.label).toBe(0); // false
    expect(rows[3]!.label).toBe(0);
  });

  it('resolves aliases (truth/proba/probb) and TAB', () => {
    const tsv = ['id\ttruth\tproba\tprobb', 'x\tpresent\t0.55\t0.45'].join('\n');
    const rows = parseClsResultsCsv(tsv);
    expect(rows[0]).toEqual({ caseId: 'x', label: 1, scoreA: 0.55, scoreB: 0.45 });
  });

  it('throws when scoreB is missing', () => {
    const csv = ['caseId,label,scoreA', 'c1,1,0.9'].join('\n');
    expect(() => parseClsResultsCsv(csv)).toThrow(/Column "model B score" not found/);
  });

  it('throws on an uncoercible label', () => {
    const csv = ['caseId,label,scoreA,scoreB', 'c1,maybe,0.9,0.7'].join('\n');
    expect(() => parseClsResultsCsv(csv)).toThrow(/Row 2: label .* is not a binary outcome/);
  });

  it('throws on unparseable score', () => {
    const csv = ['caseId,label,scoreA,scoreB', 'c1,1,foo,0.7'].join('\n');
    expect(() => parseClsResultsCsv(csv)).toThrow(/Row 2: model A score value .* is not a number/);
  });
});

describe('parseSegResultsCsv — metric ranges (#56)', () => {
  const tester = ['caseId,model,dice,iou,hd95,assd', 'c1,A,87.6,0.8,-3,-1', 'c2,A,0.8,1.4,4,1', 'c1,B,0.7,0.6,5,2', 'c2,B,0.75,0.6,6,2'].join('\n');

  it('rejects Dice and IoU outside 0 to 1 and negative distances, naming each row', () => {
    let err: unknown;
    try {
      parseSegResultsCsv(tester);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MetricRangeError);
    const msg = (err as Error).message;
    expect(msg).toContain('Row 2: Dice 87.6 is outside 0 to 1.');
    expect(msg).toContain('Row 2: HD95 (mm) -3 is negative.');
    expect(msg).toContain('Row 2: ASSD (mm) -1 is negative.');
    expect(msg).toContain('Row 3: IoU 1.4 is outside 0 to 1.');
    // A mixed column is not a percent column: no one-click fix.
    expect((err as MetricRangeError).percentColumns).toEqual([]);
  });

  it('offers to divide a Dice column in percent by 100, and does so only when asked', () => {
    const pct = ['caseId,model,dice,iou', 'c1,A,87.6,0.8', 'c2,A,80,0.7', 'c1,B,70,0.6', 'c2,B,0,0'].join('\n');
    let err: unknown;
    try {
      parseSegResultsCsv(pct);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MetricRangeError);
    expect((err as MetricRangeError).percentColumns).toEqual(['dice']);
    expect((err as Error).message).toMatch(/look like percentages/);
    const rows = parseSegResultsCsv(pct, { fromPercent: ['dice'] });
    expect(rows.map((r) => r.dice)).toEqual([0.876, 0.8, 0.7, 0]);
    expect(rows.map((r) => r.iou)).toEqual([0.8, 0.7, 0.6, 0]);
  });

  it('offers divide-by-100 only with at least two non-zero values and a maximum above 1.5', () => {
    const percentCols = (csv: string): string[] => {
      try {
        parseSegResultsCsv(csv);
      } catch (e) {
        if (e instanceof MetricRangeError) return e.percentColumns;
        throw e;
      }
      return ['parsed'];
    };
    // One non-zero value out of range: could be a typo, not a percent column.
    expect(percentCols(['caseId,model,dice', 'c1,A,87.6', 'c2,A,0', 'c3,A,0'].join('\n'))).toEqual([]);
    // Values just above 1 (1.2, 1.4): too small to be percent Dice.
    expect(percentCols(['caseId,model,dice', 'c1,A,1.2', 'c2,A,1.4'].join('\n'))).toEqual([]);
    expect(percentCols(['caseId,model,dice', 'c1,A,1.2', 'c2,A,86'].join('\n'))).toEqual(['dice']);
  });

  it('accepts the bounds and an infinite HD95', () => {
    const ok = ['caseId,model,dice,iou,hd95,assd', 'c1,A,0,0,0,0', 'c2,A,1,1,inf,0.5'].join('\n');
    const rows = parseSegResultsCsv(ok);
    expect(rows[0]).toEqual({ caseId: 'c1', model: 'A', dice: 0, iou: 0, hd95Mm: 0, assd: 0 });
    expect(rows[1]!.hd95Mm).toBe(Infinity);
  });

  it('lists at most a few rows and counts the rest', () => {
    const many = ['caseId,model,dice', ...Array.from({ length: 12 }, (_, i) => `c${i},A,${i % 2 ? 0.5 : -0.5}`)].join('\n');
    expect(() => parseSegResultsCsv(many)).toThrow(/and 1 more row\./);
  });
});
