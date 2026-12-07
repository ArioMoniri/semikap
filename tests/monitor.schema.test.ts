import { describe, expect, it } from 'vitest';
import {
  MONITOR_CSV_COLUMNS,
  MonitorParseError,
  ageBandFromYears,
  benchmarkToMonitorRecords,
  monitorFieldsFromDicomTags,
  monitorRecordsToCsv,
  monitorRecordsToNdjson,
  parseMonitorCsv,
  parseMonitorFile,
  parseMonitorNdjson,
  parseMonitorRecord,
  type MonitorRecord,
} from '../src/lib/monitor/schema';
import { parseCsvRows } from '../src/lib/monitor/csv';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

function valid(): Record<string, unknown> {
  return {
    schema: 'tamias.monitor.v1',
    examId: 'a1b2c3d4e5f6',
    examDateTime: '2024-03-05T10:15:00Z',
    site: 'site-a',
    modality: 'CT',
    bodyPart: 'HEAD',
    manufacturer: 'GE',
    scannerModel: 'Revolution',
    softwareVersion: 'rev-2.0',
    kvp: 120,
    sliceThicknessMm: 5,
    convolutionKernel: 'STANDARD',
    ageBand: '40-64',
    sex: 'F',
    ai: { modelId: 'ich-detect', modelVersion: '1.2.0', useCase: 'ICH', result: 'positive', score: 0.91, threshold: 0.5 },
    read: { result: 'negative', source: 'report-rules', extractorVersion: 'rules-0.1', labelDateTime: '2024-03-05T14:00:00Z' },
    aiShownToReader: true,
  };
}

function expectError(raw: unknown, pattern: RegExp): void {
  let err: unknown;
  try {
    parseMonitorRecord(raw);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(MonitorParseError);
  expect((err as Error).message).toMatch(pattern);
}

describe('parseMonitorRecord', () => {
  it('accepts a complete record and keeps its fields', () => {
    const r = parseMonitorRecord(valid());
    expect(r.examId).toBe('a1b2c3d4e5f6');
    expect(r.ai.result).toBe('positive');
    expect(r.read?.source).toBe('report-rules');
    expect(r.kvp).toBe(120);
    expect(r.aiShownToReader).toBe(true);
  });

  it('accepts a minimal record (AI output only, read pending)', () => {
    const r = parseMonitorRecord({
      schema: 'tamias.monitor.v1',
      examId: 'exam-000001',
      examDateTime: '2024-01-02',
      ai: { modelId: 'm', modelVersion: '1', result: 'negative' },
    });
    expect(r.read).toBeUndefined();
    expect(r.aiShownToReader).toBeUndefined();
  });

  it('rejects a wrong schema tag', () => {
    expectError({ ...valid(), schema: 'tamias.benchmark.v1' }, /schema: expected "tamias\.monitor\.v1"/);
  });

  it('rejects direct identifiers by name, with a pointer to examId', () => {
    expectError({ ...valid(), patientName: 'DOE^JANE' }, /patientName.*direct identifier/);
    expectError({ ...valid(), accessionNumber: 'A123' }, /accessionNumber.*direct identifier/);
    expectError({ ...valid(), ageYears: 47 }, /ageYears.*direct identifier.*ageBand/);
  });

  it('rejects unknown fields precisely, including nested ones', () => {
    expectError({ ...valid(), scanner: 'x' }, /^scanner: unknown field/);
    expectError({ ...valid(), ai: { ...(valid().ai as object), confidence: 1 } }, /^ai\.confidence: unknown field/);
  });

  it('rejects an exam id that is a raw DICOM UID or has spaces', () => {
    expectError({ ...valid(), examId: '1.2.840.113619.2.55.3' }, /examId: looks like a DICOM UID/);
    expectError({ ...valid(), examId: 'exam 1' }, /examId: must be 6-128 characters/);
  });

  it('rejects bad enumerations and types with the offending value', () => {
    expectError({ ...valid(), ai: { modelId: 'm', modelVersion: '1', result: 'pos' } }, /ai\.result: must be one of positive, negative, indeterminate, failed \(got "pos"\)/);
    expectError({ ...valid(), kvp: '120' }, /kvp: must be a finite number/);
    expectError({ ...valid(), aiShownToReader: 'yes' }, /aiShownToReader: must be true or false/);
    expectError({ ...valid(), sex: 'female' }, /sex: must be one of M, F, O, U/);
    expectError({ ...valid(), ai: { modelId: 'm', modelVersion: '1', result: 'positive', score: Number.NaN } }, /ai\.score: must be a finite number/);
  });

  it('rejects malformed dates and exact ages disguised as bands', () => {
    expectError({ ...valid(), examDateTime: '05/03/2024' }, /examDateTime: must be an ISO 8601 date/);
    expectError({ ...valid(), ageBand: '47' }, /ageBand: must be a band/);
    expectError({ ...valid(), ageBand: '47-48' }, /ageBand: band must span at least 5 years/);
  });

  it('requires the read source when a read is present', () => {
    expectError({ ...valid(), read: { result: 'positive' } }, /read\.source: required/);
  });
});

describe('ageBandFromYears', () => {
  it('maps years to the default bands', () => {
    expect(ageBandFromYears(5)).toBe('0-17');
    expect(ageBandFromYears(18)).toBe('18-39');
    expect(ageBandFromYears(64)).toBe('40-64');
    expect(ageBandFromYears(79)).toBe('65-79');
    expect(ageBandFromYears(93)).toBe('80+');
    expect(ageBandFromYears(undefined)).toBe('unknown');
  });
});

describe('NDJSON import/export', () => {
  it('round-trips and reports bad lines by line number', () => {
    const a = parseMonitorRecord(valid());
    const b: MonitorRecord = { ...a, examId: 'exam-000002' };
    const text = monitorRecordsToNdjson([a, b]) + '\n\n{"schema":"tamias.monitor.v1"}\nnot json\n';
    const res = parseMonitorNdjson(text);
    expect(res.records).toHaveLength(2);
    expect(res.records[1]!.examId).toBe('exam-000002');
    expect(res.errors.map((e) => e.line)).toEqual([4, 5]);
    expect(res.errors[0]!.message).toMatch(/examId: required/);
    expect(res.errors[1]!.message).toMatch(/not valid JSON/);
  });

  it('flags duplicate exam/model rows', () => {
    const a = parseMonitorRecord(valid());
    const res = parseMonitorNdjson(monitorRecordsToNdjson([a, a]));
    expect(res.records).toHaveLength(1);
    expect(res.errors[0]!.message).toMatch(/duplicate examId "a1b2c3d4e5f6" for model ich-detect@1\.2\.0 \(first seen on line 1\)/);
  });
});

describe('CSV import/export', () => {
  it('parses quoted cells, embedded commas and doubled quotes', () => {
    expect(parseCsvRows('a,b\n"x, y","he said ""hi"""\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'he said "hi"'],
    ]);
  });

  it('round-trips records through CSV with every documented column', () => {
    const a = parseMonitorRecord(valid());
    const b = parseMonitorRecord({
      schema: 'tamias.monitor.v1',
      examId: 'exam-000002',
      examDateTime: '2024-01-02',
      ai: { modelId: 'm', modelVersion: '1', result: 'negative' },
      truth: { result: 'negative', source: 'adjudication' },
    });
    const csv = monitorRecordsToCsv([a, b]);
    expect(csv.split('\n')[0]).toBe(MONITOR_CSV_COLUMNS.join(','));
    const res = parseMonitorCsv(csv);
    expect(res.errors).toEqual([]);
    expect(res.records).toEqual([a, b]);
  });

  it('accepts synonyms for binary results and shown-to-reader', () => {
    const csv = [
      'exam_id,exam_datetime,ai_model_id,ai_model_version,ai_result,read_result,read_source,ai_shown_to_reader',
      'exam-000010,2024-02-01,m,1,1,0,manual,yes',
      'exam-000011,2024-02-01,m,1,Negative,Positive,report-llm,',
    ].join('\n');
    const res = parseMonitorCsv(csv);
    expect(res.errors).toEqual([]);
    expect(res.records[0]!.ai.result).toBe('positive');
    expect(res.records[0]!.read?.result).toBe('negative');
    expect(res.records[0]!.aiShownToReader).toBe(true);
    expect(res.records[1]!.aiShownToReader).toBeUndefined();
  });

  it('rejects unknown and identifier columns in the header', () => {
    const res = parseMonitorCsv('exam_id,patient_name,exam_datetime\nx,y,z');
    expect(res.records).toEqual([]);
    expect(res.errors[0]!).toEqual({ line: 1, message: expect.stringMatching(/patient_name.*direct identifier/) });
    const res2 = parseMonitorCsv('exam_id,exam_datetime,ai_model_id,ai_model_version,ai_result,colour\nx,y,z,1,1,2');
    expect(res2.errors[0]!.message).toMatch(/column "colour" is not part of tamias\.monitor\.v1/);
  });

  it('reports the CSV row and column for a bad cell', () => {
    const csv = [
      'exam_id,exam_datetime,ai_model_id,ai_model_version,ai_result,kvp',
      'exam-000010,2024-02-01,m,1,positive,120',
      'exam-000011,2024-02-01,m,1,positive,high',
    ].join('\n');
    const res = parseMonitorCsv(csv);
    expect(res.records).toHaveLength(1);
    expect(res.errors).toEqual([{ line: 3, message: 'kvp: must be a finite number (got "high")' }]);
  });

  it('dispatches by file extension', () => {
    const a = parseMonitorRecord(valid());
    expect(parseMonitorFile('x.ndjson', monitorRecordsToNdjson([a])).records).toHaveLength(1);
    expect(parseMonitorFile('x.csv', monitorRecordsToCsv([a])).records).toHaveLength(1);
    expect(parseMonitorFile('x.xlsx', '').errors[0]!.message).toMatch(/\.csv, \.tsv, \.ndjson, \.jsonl/);
  });
});

describe('DICOM and benchmark mappers', () => {
  it('extracts scanner and acquisition fields including kVp and kernel, never age in years', () => {
    const f = monitorFieldsFromDicomTags({
      '00080060': 'CT',
      '00180015': 'HEAD',
      '00080070': 'GE MEDICAL SYSTEMS',
      '00081090': 'Revolution',
      '00181020': 'rev-2.0',
      '00180060': '120',
      '00180050': '0.625',
      '00181210': ['BONEPLUS', 'STANDARD'],
      '00100040': 'F',
      '00101010': '047Y',
      '00080020': '20240305',
      '00100010': 'DOE^JANE',
    });
    expect(f).toEqual({
      modality: 'CT',
      bodyPart: 'HEAD',
      manufacturer: 'GE MEDICAL SYSTEMS',
      scannerModel: 'Revolution',
      softwareVersion: 'rev-2.0',
      kvp: 120,
      sliceThicknessMm: 0.625,
      convolutionKernel: 'BONEPLUS\\STANDARD',
      sex: 'F',
      ageBand: '40-64',
    });
  });

  it('maps benchmark records with AI and reference results, hashing the case id', async () => {
    const rec: BenchmarkRecord = {
      schema: 'tamias.benchmark.v1',
      id: 'r1',
      profileId: 'p',
      datasetName: 'ds',
      task: 'classification',
      model: { name: 'ich', version: '2', sha256: 'abc' },
      case: {
        caseId: 'case-17',
        imageName: 'case-17.nii.gz',
        resultIndicator: 'ICH',
        aiResult: 'yes',
        referenceResult: '0',
        meta: { modality: 'CT', manufacturer: 'Canon', modelName: 'Aquilion', studyDate: '20240115', sex: 'M', ageYears: 71 },
      },
      runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
      createdAt: '2024-06-01T00:00:00.000Z',
      appVersion: '0.15.0',
    };
    const noResult: BenchmarkRecord = { ...rec, id: 'r2', case: { caseId: 'c2', imageName: 'c2' } };
    const { records, skipped } = await benchmarkToMonitorRecords([rec, noResult]);
    expect(skipped).toEqual([{ id: 'r2', reason: 'no AI result on the record' }]);
    expect(records).toHaveLength(1);
    const m = records[0]!;
    // sha256("case-17"), truncated to 24 hex characters.
    expect(m.examId).toBe('4dd04807110c8c25a5f1179e');
    expect(m.examDateTime).toBe('2024-01-15');
    expect(m.ai).toEqual({ modelId: 'ich', modelVersion: '2', useCase: 'ICH', result: 'positive' });
    expect(m.read).toEqual({ result: 'negative', source: 'unknown' });
    expect(m.ageBand).toBe('65-79');
    expect(m.scannerModel).toBe('Aquilion');
    expect(() => parseMonitorRecord(m)).not.toThrow();
  });
});
