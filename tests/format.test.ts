import { describe, expect, it } from 'vitest';
import { count, formatDate, formatDateTime, formatP, fieldLabel, pClause } from '../src/lib/ui/format';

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
