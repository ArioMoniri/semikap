import { describe, expect, it } from 'vitest';
import {
  count,
  ofCount,
  formatDate,
  formatDateTime,
  formatLocalDateTime,
  formatLocalMinute,
  formatP,
  fieldLabel,
  pClause,
  relativeTime,
} from '../src/lib/ui/format';

describe('count (plural copy)', () => {
  it('uses the singular for exactly one', () => {
    expect(count(1, 'record')).toBe('1 record');
    expect(count(1, 'image')).toBe('1 image');
  });

  it('adds -s otherwise, zero included', () => {
    expect(count(0, 'record')).toBe('0 records');
    expect(count(8, 'trace')).toBe('8 traces');
  });

  it('takes an irregular plural', () => {
    expect(count(2, 'case study', 'case studies')).toBe('2 case studies');
    expect(count(1, 'case study', 'case studies')).toBe('1 case study');
    expect(count(3, 'series', 'series')).toBe('3 series');
  });

  it('groups thousands', () => {
    expect(count(12345, 'row')).toBe('12,345 rows');
  });
});

describe('ofCount: "x of n <label>" with the label singular at n = 1 (UI test 2, finding 15)', () => {
  it('singularises the counted noun, wherever it is in the label', () => {
    expect(ofCount(1, 1, 'reference-positive slides')).toBe('1 of 1 reference-positive slide');
    expect(ofCount(0, 1, 'slides the product flags for fold')).toBe('0 of 1 slide the product flags for fold');
    expect(ofCount(1, 1, 'slides at 3+ by the reference')).toBe('1 of 1 slide at 3+ by the reference');
    expect(ofCount(1, 1, 'reference-positive patients')).toBe('1 of 1 reference-positive patient');
    expect(ofCount(1, 1, 'tiles the QC reference flags for blur')).toBe('1 of 1 tile the QC reference flags for blur');
  });
  it('keeps the plural for any other n, and a label with no counted noun as it is', () => {
    expect(ofCount(1, 3, 'slides at 30% or more by the reference')).toBe('1 of 3 slides at 30% or more by the reference');
    expect(ofCount(0, 0, 'reference-positive exams')).toBe('0 of 0 reference-positive exams');
    expect(ofCount(1, 1, 'mm² of tissue')).toBe('1 of 1 mm² of tissue');
  });
});

describe('dates are locale-neutral', () => {
  it('formats a date as ISO YYYY-MM-DD', () => {
    expect(formatDate('2026-12-07T15:04:05Z')).toBe('2026-12-07');
    expect(formatDate(new Date(Date.UTC(2026, 0, 3, 12)))).toBe('2026-01-03');
  });

  it('formats a timestamp as YYYY-MM-DD HH:MM (UTC)', () => {
    expect(formatDateTime('2026-12-07T15:04:05Z')).toBe('2026-12-07 15:04 UTC');
  });

  it('shows Unknown for a missing or bad date', () => {
    expect(formatDate(undefined)).toBe('Unknown');
    expect(formatDate('not a date')).toBe('Unknown');
  });
});

describe('fieldLabel', () => {
  it('turns record field names into readable labels', () => {
    expect(fieldLabel('bodyPart')).toBe('Body part');
    expect(fieldLabel('ageBand')).toBe('Age band');
    expect(fieldLabel('hd95Mm')).toBe('HD95 (mm)');
    expect(fieldLabel('inferMs')).toBe('Inference time (ms)');
    expect(fieldLabel('caseId')).toBe('Case ID');
    expect(fieldLabel('dice')).toBe('Dice');
  });

  it('labels the DICOM fields monitoring watches for drift', () => {
    expect(fieldLabel('softwareVersion')).toBe('Software version');
    expect(fieldLabel('convolutionKernel')).toBe('Convolution kernel');
    expect(fieldLabel('sliceThicknessMm')).toBe('Slice thickness (mm)');
    expect(fieldLabel('kvp')).toBe('kVp');
    expect(fieldLabel('stationName')).toBe('Station name');
  });

  it('splits an unknown camelCase or snake_case name into words', () => {
    expect(fieldLabel('scannerModel')).toBe('Scanner model');
    expect(fieldLabel('site_name')).toBe('Site name');
  });
});

describe('formatP', () => {
  it('never prints p 0.0000', () => {
    expect(formatP(0)).toBe('< 0.001');
    expect(formatP(0.00004)).toBe('< 0.001');
    expect(formatP(0.001)).toBe('0.001');
    expect(formatP(0.0072)).toBe('0.007');
    expect(formatP(1)).toBe('1.000');
    expect(formatP(NaN)).toBe('—');
    expect(formatP(null)).toBe('—');
  });
});

describe('formatP digits and pClause', () => {
  it('takes more digits when asked, with the floor moving with them', () => {
    expect(formatP(0.00004, { digits: 4 })).toBe('< 0.0001');
    expect(formatP(0.00012, { digits: 4 })).toBe('0.0001');
    expect(formatP(0.0372, { digits: 4 })).toBe('0.0372');
  });
  it('reads "p < 0.001" and "p = 0.007", never "p = < 0.001"', () => {
    expect(pClause(0.00001)).toBe('p < 0.001');
    expect(pClause(0.0072)).toBe('p = 0.007');
    expect(pClause(null)).toBe('p = —');
    expect(pClause(0.00004, { digits: 4 })).toBe('p < 0.0001');
  });
});

describe('relative time (recent files on Home)', () => {
  // Local wall-clock times: "yesterday" means the user's yesterday.
  const now = new Date(2026, 11, 8, 14, 30).getTime();
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

  it('counts minutes and hours today', () => {
    expect(relativeTime(new Date(now - 20_000).toISOString(), now)).toBe('just now');
    expect(relativeTime(at(8, 14, 25), now)).toBe('5 min ago');
    expect(relativeTime(at(8, 12, 20), now)).toBe('2 h ago');
    expect(relativeTime(at(8, 0, 5), now)).toBe('14 h ago');
  });

  it('names yesterday and counts days in the last week', () => {
    expect(relativeTime(at(7, 9), now)).toBe('yesterday');
    expect(relativeTime(at(7, 23, 50), now)).toBe('yesterday');
    expect(relativeTime(at(5, 9), now)).toBe('3 days ago');
  });

  it('says minutes, not "yesterday", for something a few minutes before midnight', () => {
    const justAfter = new Date(2026, 11, 8, 0, 3).getTime();
    expect(relativeTime(at(7, 23, 58), justAfter)).toBe('5 min ago');
    expect(relativeTime(at(7, 23, 4), justAfter)).toBe('59 min ago');
    // An hour or more: the calendar day says it better than "1 h ago" across midnight.
    expect(relativeTime(at(7, 23, 3), justAfter)).toBe('yesterday');
  });

  it('shows the local date past a week, and nothing odd for the future or bad input', () => {
    expect(relativeTime(at(1, 9), now)).toBe('2026-12-01');
    expect(relativeTime(new Date(now + 60_000).toISOString(), now)).toBe('just now');
    expect(relativeTime('nope', now)).toBe('Unknown');
  });

  it('spells out the full local date and time for the tooltip and screen readers', () => {
    const full = formatLocalDateTime(at(8, 12, 20));
    expect(full).toMatch(/2026/);
    expect(full).not.toMatch(/UTC/);
    expect(formatLocalDateTime('nope')).toBe('Unknown');
  });
});

describe('formatLocalMinute', () => {
  it('reads the time in the local time zone, to the minute', () => {
    const iso = '2024-03-01T22:05:00Z';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    expect(formatLocalMinute(iso)).toBe(want);
    expect(formatLocalMinute(undefined)).toBe('Unknown');
  });
});
