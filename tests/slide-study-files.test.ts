/**
 * The files a pathology draft loads before the lock (#258 D2): which files
 * each plan kind takes, and that reading and joining them gives the data
 * fingerprint the locked fixture records, so a plan set up and locked in the
 * app on the Ki-67 tables is the study the results page loads again.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinSlideFiles, parseSlideFile, slideFilesFor, type ParsedSlideFile } from '../src/lib/pathology/eval/study-files';
import { dataSha256 } from '../src/lib/plan/fingerprint';
import type { AnalysisPlan } from '../src/lib/plan/plan';

type Fixture = { salt: string; draft?: { draft: AnalysisPlan }; locked?: { versions: { plan: AnalysisPlan }[] }; study?: { versions: { plan: AnalysisPlan }[] } };
const fixture = (name: string) => JSON.parse(readFileSync(`e2e/fixtures/${name}.json`, 'utf8')) as Fixture;
const planOf = (f: Fixture) => (f.draft?.draft ?? f.study!.versions[0]!.plan);
const slots = (name: string) => slideFilesFor(planOf(fixture(name))).map((s) => `${s.label}${s.required ? '' : ' (optional)'}`);

describe('the files each plan kind takes', () => {
  it('scored, readers, annotated region, cells and QC', () => {
    expect(slots('pathology-ki67-study')).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'Exclusion list (optional)']);
    expect(slots('pathology-ki67-readers-study')).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'Scores of Reader 1', 'Scores of Reader 2', 'Scores of Reader 3', 'Exclusion list (optional)']);
    expect(slots('pathology-ki67-region-study')).toEqual([
      'Slide list',
      'Reference',
      'Scores of Product A',
      'Scoring region',
      'Reference positions (optional)',
      'Positions of Product A (optional)',
      'Exclusion list (optional)',
    ]);
    expect(slots('pathology-ki67-cells-study')).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'Reference cells', 'Cells of Product A', 'Exclusion list (optional)']);
    expect(slots('pathology-qc-study')).toEqual(['Slide list', 'Reference', 'Scores of Product A', 'QC reference', 'QC flags of QC product Q', 'Exclusion list (optional)']);
  });
});

describe('the Ki-67 tables, read and joined before the lock', () => {
  it('give the data fingerprint the locked fixture records', async () => {
    const f = fixture('pathology-ki67-study');
    const plan = f.draft!.draft;
    const dir = 'tests/fixtures/pathology-ki67';
    const files = new Map<string, ParsedSlideFile>();
    for (const [key, role, id, name] of [
      ['slide-manifest', 'slide-manifest', null, 'slides.csv'],
      ['reference', 'reference', null, 'reference.csv'],
      ['output:A', 'output', 'A', 'product-a.csv'],
    ] as const) {
      files.set(key, await parseSlideFile(role, id, { name, bytes: new Uint8Array(readFileSync(`${dir}/${name}`)) }, f.salt, plan));
    }
    const joined = joinSlideFiles(plan, files);
    if ('problem' in joined) throw new Error(joined.problem);
    expect(joined.check.problems).toEqual([]);
    expect(await dataSha256(joined.fingerprint!)).toBe(f.locked!.versions[0]!.plan.dataSha256);
    files.delete('reference');
    expect(joinSlideFiles(plan, files)).toEqual({ problem: 'Load the slide list and the reference.' });
  });
});
