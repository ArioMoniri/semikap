import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CASE_COLUMNS,
  accrualReport,
  accrualToCsv,
  casesToCsv,
  concordanceCases,
  concordanceDashboard,
} from '../src/lib/monitor/registry-reports';
import { parseMonitorNdjson, parseMonitorRecord, type MonitorRecord } from '../src/lib/monitor/schema';

let seq = 0;
function rec(over: Record<string, unknown> = {}, ai: Record<string, unknown> = {}, read?: Record<string, unknown>): MonitorRecord {
  seq++;
  return parseMonitorRecord({
    schema: 'tamias.monitor.v2',
    accessionNumber: `e${String(seq).padStart(15, '0')}a`,
    examDate: '2024-01-10',
    ...over,
    aiResult: { model: 'Triage', swVersion: '1', manufacturer: 'Vendor', resultIndicator: 'ICH', result: 'positive', ...ai },
    ...(read ? { read } : {}),
  });
}

describe('accrual and completeness', () => {
  it('marks each accession complete only when the AI result, the read and DICOM metadata are all present', () => {
    const recs = [
      rec({ accessionNumber: 'aaaaaaaaaaaaaaaa', manufacturer: 'GE', examDate: '2024-01-10' }, { inferenceDate: '2024-01-10T08:00:00Z' }, { result: 'positive', source: 'manual', labelDateTime: '2024-01-11T09:00:00Z' }),
      rec({ accessionNumber: 'bbbbbbbbbbbbbbbb', modality: 'CT', examDate: '2024-01-10' }, {}, undefined),
      rec({ accessionNumber: 'cccccccccccccccc', examDate: '2024-01-12' }, { inferenceDate: '2024-01-12' }, undefined),
      rec({ accessionNumber: 'dddddddddddddddd', examDate: '2024-01-12' }, {}, { result: 'negative', source: 'manual' }),
    ];
    const a = accrualReport(recs);
    expect(a.totals).toEqual({ accessions: 4, aiResults: 4, reports: 2, dicom: 2, complete: 1, partial: 3, aiOnly: 1 });
    expect(a.rows.map((r) => [r.accessionNumber, r.complete, r.aiOnly])).toEqual([
      ['aaaaaaaaaaaaaaaa', true, false],
      ['bbbbbbbbbbbbbbbb', false, false],
      ['cccccccccccccccc', false, true],
      ['dddddddddddddddd', false, false],
    ]);
    expect(a.rows[0]).toMatchObject({ aiResult: { date: '2024-01-10' }, report: { date: '2024-01-11' }, dicom: { date: '2024-01-10' } });
    expect(a.rows[1]!.report).toBeNull();
    expect(a.rows[3]!.report).toEqual({ date: null });
    expect(a.daily).toEqual([
      { date: '2024-01-10', aiResults: 1, reports: 0, dicom: 2 },
      { date: '2024-01-11', aiResults: 0, reports: 1, dicom: 0 },
      { date: '2024-01-12', aiResults: 1, reports: 0, dicom: 0 },
    ]);
  });

  it('counts an accession once when a model reports several result indicators', () => {
    const recs = [rec({ accessionNumber: 'eeeeeeeeeeeeeeee' }, { resultIndicator: 'ICH' }), rec({ accessionNumber: 'eeeeeeeeeeeeeeee' }, { resultIndicator: 'MLS' })];
    const a = accrualReport(recs);
    expect(a.totals.accessions).toBe(1);
    expect(a.totals.aiResults).toBe(2);
  });

  it('downloads the per-accession table with the DART column names', () => {
    const csv = accrualToCsv(accrualReport([rec({ accessionNumber: 'ffffffffffffffff', acrId: 'pt-0123456789abcdef' })]));
    const [head, row] = csv.split('\n');
    expect(head).toBe('Accession Number,Patient Id,Data Received,Radiology Report Received,DICOM Study Received,AI Result Received');
    expect(row).toBe('ffffffffffffffff,pt-0123456789abcdef,Partial,Not Received,Not Received,Received');
  });
});

describe('concordance dashboard', () => {
  const recs = [
    // January: 3 concordant, 1 discordant (AI+ report-)
    rec({ examDate: '2024-01-03' }, { result: 'positive' }, { result: 'positive', source: 'report-llm' }),
    rec({ examDate: '2024-01-04' }, { result: 'negative' }, { result: 'negative', source: 'report-llm' }),
    rec({ examDate: '2024-01-05' }, { result: 'negative' }, { result: 'negative', source: 'report-llm' }),
    rec({ examDate: '2024-01-06', manufacturer: 'GE', stationName: 'CT-A2', softwareVersion: 'v23', ageBand: '60-69', sex: 'F' }, { result: 'positive' }, { result: 'negative', source: 'report-llm', physicianId: 'dr-0123456789abcdef' }),
    // February: 1 discordant (AI- report+), 1 excluded (uncertain read), 1 missing read
    rec({ examDate: '2024-02-01' }, { result: 'negative' }, { result: 'positive', source: 'report-llm' }),
    rec({ examDate: '2024-02-02' }, { result: 'positive' }, { result: 'uncertain', source: 'report-llm' }),
    rec({ examDate: '2024-02-03' }, { result: 'positive' }),
    // Another use case
    rec({ examDate: '2024-01-07' }, { resultIndicator: 'PE', model: 'PE Finder' }, { result: 'positive', source: 'manual' }),
  ];

  it('groups by use case and algorithm, month by month, with Wilson 95% intervals', () => {
    const d = concordanceDashboard(recs);
    expect(d.map((g) => g.key)).toEqual(['ICH | Vendor Triage', 'PE | Vendor PE Finder']);
    const ich = d[0]!;
    expect(ich.overall).toMatchObject({ n: 5, concordant: 3, discordant: 2 });
    expect(ich.overall.rate).toBeCloseTo(0.6, 10);
    // Wilson interval for 3/5
    expect(ich.overall.low).toBeCloseTo(0.2307, 3);
    expect(ich.overall.high).toBeCloseTo(0.8824, 3);
    expect(ich.months.map((m) => [m.month, m.n, m.concordant, m.discordant])).toEqual([
      ['2024-01', 4, 3, 1],
      ['2024-02', 1, 0, 1],
    ]);
    expect(ich.months[0]).toMatchObject({ aiPositive: 2, reportPositive: 1 });
    expect(ich.excluded).toMatchObject({ referenceUncertain: 1, referenceMissing: 1 });
  });

  it('lists discordant cases with the DART columns and filters them', () => {
    const all = concordanceCases(recs, { group: 'ICH | Vendor Triage' });
    expect(all).toHaveLength(5);
    const disc = concordanceCases(recs, { group: 'ICH | Vendor Triage', flag: 'discordant' });
    expect(disc.map((c) => c.detail)).toEqual(['AI positive, report negative', 'AI negative, report positive']);
    expect(disc[0]).toMatchObject({
      physicianId: 'dr-0123456789abcdef',
      studyDate: '2024-01-06',
      scannerManufacturer: 'GE',
      scannerStationName: 'CT-A2',
      scannerSoftwareVersion: 'v23',
      ageBand: '60-69',
      sex: 'F',
      concordance: 'Discordant',
    });
    expect(concordanceCases(recs, { group: 'ICH | Vendor Triage', month: '2024-02' })).toHaveLength(1);
    const csv = casesToCsv(disc);
    expect(csv.split('\n')[0]).toBe(CASE_COLUMNS.join(','));
    expect(CASE_COLUMNS.slice(0, 10)).toEqual([
      'Accession #',
      'Patient Id',
      'Physician Id',
      'Study Date',
      'Scanner Manufacturer',
      'Scanner Station Name',
      'Scanner Software Version',
      'Age Group',
      'Sex',
      'Concordance Flag',
    ]);
  });

  it('runs on the shipped sample', () => {
    const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records;
    const d = concordanceDashboard(sample);
    expect(d).toHaveLength(1);
    expect(d[0]!.months.length).toBeGreaterThan(1);
    const n = d[0]!.months.reduce((s, m) => s + m.n, 0);
    expect(n).toBe(d[0]!.overall.n);
  });
});
