import { describe, expect, it } from 'vitest';

import { caseAgreement, caseReadsFromTable, parseCategories } from '../src/lib/agreement/case-reads';
import { parseDelimited } from '../src/lib/stats/table-import';

describe('case-level reads from a wide table', () => {
  it('reads numbers per reader and reproduces Shrout & Fleiss (1979) through the table', () => {
    const csv = ['case,J1,J2,J3,J4', 't1,9,2,5,8', 't2,6,1,3,2', 't3,8,4,6,8', 't4,7,1,2,6', 't5,10,5,6,9', 't6,6,2,4,7'].join('\n');
    const reads = caseReadsFromTable(parseDelimited(csv), 'numbers');
    expect(reads.readers).toEqual(['J1', 'J2', 'J3', 'J4']);
    expect(reads.caseIds).toHaveLength(6);
    const a = caseAgreement(reads, 'numbers');
    if (a.kind !== 'numbers') throw new Error('kind');
    expect(a.icc!.icc21.icc).toBeCloseTo(0.2897637795275592, 12);
    expect(a.icc!.icc31.icc).toBeCloseTo(0.7148407148407154, 12);
  });

  it('treats blank and NA cells as reads not made, and keeps categories as text', () => {
    const csv = ['case;A;B;C', 'c1;yes;yes;', 'c2;no;NA;no', 'c3;yes;no;yes'].join('\n');
    const reads = caseReadsFromTable(parseDelimited(csv), 'categories');
    expect(reads.values).toEqual([
      ['yes', 'yes', null],
      ['no', null, 'no'],
      ['yes', 'no', 'yes'],
    ]);
    const a = caseAgreement(reads, 'categories');
    if (a.kind !== 'categories') throw new Error('kind');
    expect(a.fleiss.cases).toBe(3);
    expect(a.alpha.pairedCases).toBe(3);
  });

  it('accepts a decimal comma in a semicolon file and names a bad number with its row', () => {
    const ok = caseReadsFromTable(parseDelimited('case;A;B\nc1;1,5;2\nc2;3;4,25'), 'numbers');
    expect(ok.values).toEqual([
      [1.5, 2],
      [3, 4.25],
    ]);
    expect(() => caseReadsFromTable(parseDelimited('case,A,B\nc1,1,two'), 'numbers')).toThrow(/Row 2: B value "two" is not a number/);
  });

  it('needs a case column and two readers', () => {
    expect(() => caseReadsFromTable(parseDelimited('case,A\nc1,1'), 'numbers')).toThrow(/at least two reader columns/);
  });

  it('gives no ICC with fewer than two complete cases, but still alpha', () => {
    const reads = caseReadsFromTable(parseDelimited('case,A,B\nc1,1,\nc2,2,2\nc3,,3'), 'numbers');
    const a = caseAgreement(reads, 'numbers');
    if (a.kind !== 'numbers') throw new Error('kind');
    expect(a.icc).toBeNull();
    expect(a.alpha.pairedCases).toBe(1);
  });
});

describe('declared categories', () => {
  it('parse from a comma list and make AC1 defined when every reader said yes', () => {
    expect(parseCategories(' yes, no ,yes;; maybe ')).toEqual(['yes', 'no', 'maybe']);
    const reads = caseReadsFromTable(parseDelimited('case,A,B\nc1,yes,yes\nc2,yes,yes'), 'categories');
    const plain = caseAgreement(reads, 'categories');
    if (plain.kind !== 'categories') throw new Error('kind');
    expect(plain.ac1.coefficient).toBeNaN();
    expect(plain.ac1.pa).toBe(1);
    const declared = caseAgreement(reads, 'categories', { categories: ['yes', 'no'] });
    if (declared.kind !== 'categories') throw new Error('kind');
    expect(declared.ac1.coefficient).toBe(1);
    expect(declared.fleiss.undefinedReason).toBeTruthy();
  });

  it('name a read that is not one of them', () => {
    const reads = caseReadsFromTable(parseDelimited('case,A,B\nc1,yes,maybe'), 'categories');
    expect(() => caseAgreement(reads, 'categories', { categories: ['yes', 'no'] })).toThrow(/"maybe" is not one of the categories/);
  });
});
