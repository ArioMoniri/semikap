/**
 * Monitor › Inputs: the verdict sentence, the per-field share table, the
 * display range (shown only, never tested) and the image-check verdict.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { monitorDrift } from '../src/lib/monitor/drift';
import {
  INPUT_RANGES,
  durationText,
  expectedRunSeconds,
  chartUnit,
  fieldMixes,
  imageVerdict,
  inputVerdict,
  inputsView,
  dateSpan,
  longDate,
  rangeNote,
  splitFields,
  toyExampleSets,
  readInputRange,
  recordsInRange,
  writeInputRange,
} from '../src/lib/monitor/input-verdict';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';
import type { KVStore } from '../src/lib/workspace/profiles';
import { minMax } from '../src/lib/monitor/stats';

const RECORDS: MonitorRecord[] = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;

function mk(i: number, stationName: string): MonitorRecord {
  return {
    schema: 'tamias.monitor.v2',
    accessionNumber: `e${String(i).padStart(15, '0')}`,
    examDate: new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString(),
    stationName,
    aiResult: { model: 'm', swVersion: '1', result: 'negative' },
  };
}

/** 40 reference exams (days 0–39), then 40 more: `station(i)` picks each one's station. */
function series(base: (i: number) => string, later: (i: number) => string): MonitorRecord[] {
  return [
    ...Array.from({ length: 40 }, (_, i) => mk(i, base(i))),
    ...Array.from({ length: 40 }, (_, i) => mk(40 + i, later(i))),
  ];
}

const verdictOf = (records: MonitorRecord[]) => inputVerdict(monitorDrift(records, { windows: { baseline: { to: '2024-02-10' } } }));

describe('inputVerdict', () => {
  it('a new value names its first date and the count', () => {
    const v = verdictOf(series(() => 'CT-1', (i) => (i >= 30 ? 'CT-9' : 'CT-1')));
    expect(v.tone).toBe('changed');
    expect(v.text).toBe('Scanner and protocol mix changed from 11 March 2024: 1 new value');
  });

  it('a shift in an existing mix counts the field, from the start of the period compared', () => {
    const v = verdictOf(series((i) => (i % 2 ? 'CT-1' : 'CT-2'), (i) => (i % 10 ? 'CT-1' : 'CT-2')));
    expect(v.tone).toBe('changed');
    expect(v.text).toBe('Scanner and protocol mix changed from 10 February 2024: 1 field shifted');
  });

  it('no change says so, against the reference period', () => {
    const v = verdictOf(series((i) => (i % 2 ? 'CT-1' : 'CT-2'), (i) => (i % 2 ? 'CT-1' : 'CT-2')));
    expect(v).toEqual({ tone: 'none', text: 'No clear change since the reference period' });
  });

  it('a new value on too few exams to alarm is a small change to look at', () => {
    const v = verdictOf(series(() => 'CT-1', (i) => (i >= 38 ? 'CT-9' : 'CT-1')));
    expect(v).toEqual({ tone: 'watch', text: 'No clear change since the reference period; 1 small change to look at' });
  });

  it('too few exams says how many are needed', () => {
    expect(verdictOf(series(() => 'CT-1', () => 'CT-1').slice(0, 12)).tone).toBe('too-few');
    expect(inputVerdict(null)).toEqual({ tone: 'too-few', text: 'Too few exams to compare with a reference period yet: 30 needed in each' });
  });

  it('the sample names its new values and shifted fields; every sentence fits in 120 characters', () => {
    const v = inputVerdict(monitorDrift(RECORDS));
    expect(v.tone).toBe('changed');
    expect(v.text).toMatch(/^Scanner and protocol mix changed from \d{1,2} \w+ 2024: 2 new values/);
    const texts = [
      v.text,
      inputVerdict(null).text,
      verdictOf(series(() => 'CT-1', (i) => (i >= 38 ? 'CT-9' : 'CT-1'))).text,
      imageVerdict({ alarms: 3, warnings: 0 }).text,
      imageVerdict({ alarms: 0, warnings: 1 }).text,
      imageVerdict({ alarms: 0, warnings: 0 }).text,
    ];
    for (const t of texts) expect(t.length).toBeLessThanOrEqual(120);
  });
});

describe('imageVerdict', () => {
  it('leads with what changed, in plain words', () => {
    expect(imageVerdict({ alarms: 2, warnings: 1 })).toEqual({ tone: 'changed', text: 'The current images look different from the reference set' });
    expect(imageVerdict({ alarms: 0, warnings: 1 }).tone).toBe('watch');
    expect(imageVerdict({ alarms: 0, warnings: 0 })).toEqual({ tone: 'none', text: 'No clear change from the reference set' });
  });
});

describe('fieldMixes', () => {
  const fields = fieldMixes(RECORDS, monitorDrift(RECORDS));
  const by = (f: string) => fields.find((m) => m.field === f)!;

  it('one row per value with its share before and since, and the change', () => {
    const sw = by('softwareVersion');
    expect(sw.status).toBe('alarm');
    const revo = sw.rows.find((r) => r.value === 'revo_ct_23')!;
    expect(revo.isNew).toBe(true);
    expect(revo.reference).toBe(0);
    expect(revo.since).toBeGreaterThan(0);
    expect(revo.change).toBeCloseTo(revo.since - revo.reference, 12);
    expect(sw.rows.reduce((a, r) => a + r.reference, 0)).toBeCloseTo(1, 12);
    expect(sw.rows.reduce((a, r) => a + r.since, 0)).toBeCloseTo(1, 12);
  });

  it('carries the test behind each field for "How we decided"', () => {
    const sw = by('softwareVersion');
    expect(sw.test).toMatchObject({ kind: 'chi-square', df: 3 });
    expect(sw.test!.pAdjusted).toBeGreaterThanOrEqual(sw.test!.p);
    expect(by('sliceThickness').test).toMatchObject({ kind: 'ks' });
    expect(by('site').status).toBe('none');
  });

  it('changed fields come first', () => {
    const firstQuiet = fields.findIndex((f) => f.status === 'none' || f.status === 'too-few');
    expect(fields.slice(firstQuiet).every((f) => f.status === 'none' || f.status === 'too-few')).toBe(true);
  });
});

describe('display range', () => {
  it('counts back from the newest exam', () => {
    const newest = Date.parse('2024-06-26T14:54:13Z');
    const last30 = recordsInRange(RECORDS, '30d');
    expect(last30.length).toBeGreaterThan(0);
    expect(last30.length).toBeLessThan(RECORDS.length);
    for (const r of last30) expect(newest - Date.parse(r.examDate)).toBeLessThanOrEqual(30 * 86_400_000);
    expect(recordsInRange(RECORDS, 'all')).toHaveLength(RECORDS.length);
    expect(chartUnit('30d', 'month')).toBe('week');
    expect(chartUnit('all', 'month')).toBe('month');
  });

  it('changes what is shown, never the verdict, the table or the alarms', () => {
    const drift = monitorDrift(RECORDS);
    const views = INPUT_RANGES.map((r) => inputsView(RECORDS, drift, { range: r.id, unit: 'month' }));
    for (const v of views.slice(1)) {
      expect(v.verdict).toEqual(views[0]!.verdict);
      expect(v.alarms).toEqual(views[0]!.alarms);
      expect(v.fields).toEqual(views[0]!.fields);
    }
    const periods = views.map((v) => v.shares.find((s) => s.field === 'softwareVersion')!.periods.length);
    expect(new Set(periods).size).toBeGreaterThan(1);
  });

  it('is remembered per profile', () => {
    const m = new Map<string, string>();
    const store: KVStore = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
    expect(readInputRange('a', store)).toBe('all');
    writeInputRange('a', '90d', store);
    expect(readInputRange('a', store)).toBe('90d');
    expect(readInputRange('b', store)).toBe('all');
    expect([...m.keys()].every((k) => k.endsWith('__u_a'))).toBe(true);
  });

  it('writes dates out in words', () => {
    expect(longDate('2024-04-05T10:00:00Z')).toBe('5 April 2024');
  });
});

describe('image check: expected time before the run', () => {
  it('grows with the images to embed and the permutations', () => {
    const base = { toEmbed: 56, nReference: 24, nCurrent: 32, permutations: 500 };
    const t = expectedRunSeconds(base);
    expect(expectedRunSeconds({ ...base, toEmbed: 0 })).toBeLessThan(t);
    expect(expectedRunSeconds({ ...base, secondsPerImage: 2 })).toBeGreaterThan(t);
    expect(expectedRunSeconds({ toEmbed: 0, nReference: 1000, nCurrent: 1000, permutations: 500 })).toBeCloseTo(7, 6);
  });

  it('says it in words', () => {
    expect(durationText(4)).toBe('a few seconds');
    expect(durationText(29)).toBe('about 30 seconds');
    expect(durationText(200)).toBe('about 3 minutes');
    expect(durationText(5400)).toBe('about 1.5 hours');
  });
});

describe('review of #102', () => {
  it('handles 200,000 records without overflowing the call stack', () => {
    const many = Array.from({ length: 200_000 }, (_, i) => mk(i % 300, 'CT-1'));
    expect(() => recordsInRange(many, '30d')).not.toThrow();
    expect(recordsInRange(many, '30d').length).toBeGreaterThan(0);
    expect(minMax(many.map((r, i) => i))).toEqual({ min: 0, max: 199_999 });
    expect(minMax([])).toBeNull();
    const view = inputsView(many, null, { range: '90d', unit: 'month' });
    expect(view.verdict.tone).toBe('too-few');
  });

  it('numeric fields are never tagged "New": only categorical fields test for new values', () => {
    const recs = [
      ...Array.from({ length: 40 }, (_, i) => ({ ...mk(i, 'CT-1'), kvp: 120 })),
      ...Array.from({ length: 40 }, (_, i) => ({ ...mk(40 + i, 'CT-1'), kvp: i < 35 ? 120 : 140 })),
    ];
    const d = monitorDrift(recs, { windows: { baseline: { to: '2024-02-10' } } });
    const kvp = fieldMixes(recs, d).find((f) => f.field === 'kvp')!;
    expect(kvp.rows.find((r) => r.value === '140')!.isNew).toBe(false);
    const station = fieldMixes(series(() => 'CT-1', (i) => (i >= 30 ? 'CT-9' : 'CT-1')), monitorDrift(series(() => 'CT-1', (i) => (i >= 30 ? 'CT-9' : 'CT-1')), { windows: { baseline: { to: '2024-02-10' } } })).find((f) => f.field === 'stationName')!;
    expect(station.rows.find((r) => r.value === 'CT-9')!.isNew).toBe(true);
  });

  it('fields that could not be tested get their own line, apart from unchanged ones', () => {
    const fields = fieldMixes(RECORDS, monitorDrift(RECORDS));
    const tooFew = fields.map((f, i) => (i === fields.length - 1 ? { ...f, status: 'too-few' as const } : f));
    const split = splitFields(tooFew);
    expect(split.untested).toHaveLength(1);
    expect(split.unchanged.every((f) => f.status === 'none')).toBe(true);
    expect(split.changed.every((f) => f.status === 'alarm' || f.status === 'warning')).toBe(true);
  });

  it('with two new values on different dates, the verdict names the first', () => {
    const recs = [
      ...Array.from({ length: 40 }, (_, i) => ({ ...mk(i, 'CT-1'), convolutionKernel: 'K1' })),
      ...Array.from({ length: 40 }, (_, i) => ({ ...mk(40 + i, i >= 30 ? 'CT-9' : 'CT-1'), convolutionKernel: i >= 10 ? 'K9' : 'K1' })),
    ];
    const v = inputVerdict(monitorDrift(recs, { windows: { baseline: { to: '2024-02-10' } } }));
    // K9 first appears on day 50 (20 February); CT-9 on day 70.
    expect(v.text).toBe('Scanner and protocol mix changed from 20 February 2024: 2 new values');
  });

  it('"too few" uses the limits passed in', () => {
    expect(inputVerdict(null, { minSamples: 50 }).text).toBe('Too few exams to compare with a reference period yet: 50 needed in each');
  });

  it('the range note fits in 120 characters', () => {
    const note = rangeNote(13_400, 200_000);
    expect(note.length).toBeLessThanOrEqual(120);
    expect(note).toContain('charts only');
    expect(note).toContain('Agreement › Options');
  });

  it('keeps each value on the same line colour whatever the range', () => {
    const drift = monitorDrift(RECORDS);
    const all = inputsView(RECORDS, drift, { range: 'all', unit: 'month' }).shares;
    const last30 = inputsView(RECORDS, drift, { range: '30d', unit: 'month' }).shares;
    for (const s of all) expect(last30.find((x) => x.field === s.field)!.values).toEqual(s.values);
  });

  it("repeats only the bundled toy demo patches, never a person's own images", () => {
    const toy = ['lung', 'bone', 'colon'].flatMap((p) => Array.from({ length: 8 }, (_, i) => new File(['x'], `${p}_0${i}.png`)));
    const sets = toyExampleSets(toy);
    expect(sets.reference).toHaveLength(24);
    expect(sets.current).toHaveLength(32);
    expect(() => toyExampleSets([...toy, new File(['x'], 'IMG_0001.png')])).toThrow();
    expect(() => toyExampleSets(toy.slice(1))).toThrow();
  });
});

/** A short span of days (#119): Monitor's Inputs chart and Overview read it on one line. */
describe('dateSpan', () => {
  it('names the year once when both days are in it', () => {
    expect(dateSpan('2024-05-28T00:00:00Z', '2024-06-26T23:00:00Z')).toBe('28 May to 26 Jun 2024');
    expect(dateSpan('2024-01-02', '2024-02-22')).toBe('2 Jan to 22 Feb 2024');
  });
  it('names both years across a new year', () => {
    expect(dateSpan('2023-12-20', '2024-01-18')).toBe('20 Dec 2023 to 18 Jan 2024');
  });
});
