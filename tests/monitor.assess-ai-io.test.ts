import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ASSESS_AI_RESULTS_COLUMNS,
  assessAiJson,
  assessAiResultsCsv,
  isAssessAiResultsCsv,
  parseAssessAiResultsCsv,
  parseMonitorImport,
} from '../src/lib/monitor/assess-ai-io';
import { parseMonitorNdjson, parseMonitorRecord, pseudonymiseIdColumns, type MonitorRecord } from '../src/lib/monitor/schema';

const HEADER =
  'Patient Identifier,Accession Number,Study Date,Result Indicator,AI Result,Manufacturer,Model,Software Version,Platform,Inference Date,Age,Sex,Race,Ethnicity,Exam Name,Modality,Body Part Examined,Contrast Indication';

function full(): MonitorRecord {
  return parseMonitorRecord({
    schema: 'tamias.monitor.v2',
    accessionNumber: 'a1b2c3d4e5f6a7b8',
    acrId: 'pt-0123456789abcdef',
    examDate: '2024-06-24T09:00:00Z',
    examName: 'CT HEAD WO',
    modality: 'CT',
    bodyPartExamined: 'HEAD',
    contrast: 'no',
    manufacturer: 'GE MEDICAL SYSTEMS',
    modelName: 'Revolution CT',
    stationName: 'CT-A2',
    softwareVersion: 'revo_ct_23',
    sliceThickness: 1.25,
    convolutionKernel: 'STANDARD',
    ageBand: '60-69',
    sex: 'F',
    race: 'White',
    ethnicity: 'Not Hispanic or Latino',
    aiResult: {
      model: 'ICH Triage',
      swVersion: '3.1.0',
      manufacturer: 'Company B',
      platform: 'PlatformXYZ',
      resultIndicator: 'ICH',
      result: 'positive',
      rawResult: 'Present',
      inferenceDate: '2024-06-24T09:04:00Z',
    },
    read: { result: 'negative', source: 'report-llm', physicianId: 'dr-0123456789abcdef' },
  });
}

function minimal(): MonitorRecord {
  return parseMonitorRecord({
    schema: 'tamias.monitor.v2',
    accessionNumber: 'b1b2c3d4e5f6a7b8',
    examDate: '2024-06-25',
    aiResult: { model: 'm', swVersion: '1', result: 'negative' },
  });
}

describe('Assess-AI AI Results CSV export', () => {
  it('writes the ingest specification columns in order, one row per record', () => {
    const out = assessAiResultsCsv([full()]);
    const [header, row] = out.text.split('\n');
    expect(header).toBe(HEADER);
    expect(ASSESS_AI_RESULTS_COLUMNS.join(',')).toBe(HEADER);
    expect(row).toBe(
      'pt-0123456789abcdef,a1b2c3d4e5f6a7b8,20240624,ICH,Present,Company B,ICH Triage,3.1.0,PlatformXYZ,20240624,,F,White,Not Hispanic or Latino,CT HEAD WO,CT,HEAD,no',
    );
    expect(out.rows).toBe(1);
    expect(out.gaps).toEqual([]);
  });

  it('falls back to the binarised result, leaves unknowns empty and counts missing required values', () => {
    const out = assessAiResultsCsv([full(), minimal()]);
    const row = out.text.split('\n')[2]!.split(',');
    expect(row[0]).toBe('');
    expect(row[2]).toBe('20240625');
    expect(row[4]).toBe('negative');
    expect(out.gaps).toEqual([
      { column: 'Patient Identifier', missing: 1 },
      { column: 'Result Indicator', missing: 1 },
      { column: 'Manufacturer', missing: 1 },
      { column: 'Inference Date', missing: 1 },
    ]);
  });

  it('never writes an exact age, a raw identifier or report text', () => {
    const text = assessAiResultsCsv([full()]).text;
    const age = text.split('\n')[1]!.split(',')[10];
    expect(age).toBe('');
    expect(text).not.toMatch(/dr-0123/);
  });
});

describe('Assess-AI JSON export (Appendix B objects)', () => {
  it('builds AI Result objects with the Appendix B keys and DICOM Index objects per exam', () => {
    const doc = assessAiJson([full(), minimal()]);
    const ai = doc.filter((o) => o.projectElement === 'AI Result');
    const dicom = doc.filter((o) => o.projectElement === 'DICOM Index');
    expect(ai).toHaveLength(2);
    expect(dicom).toHaveLength(1);
    expect(ai[0]).toEqual({
      projectName: 'Assess AI Data Registry',
      projectElement: 'AI Result',
      organization: { facilityId: null, corporateID: null, connectNodeID: null },
      patient: { acrId: 'pt-0123456789abcdef', datavantId: [], age: null, sex: 'F', ethnicity: 'Not Hispanic or Latino', race: 'White' },
      exam: { accessionNumber: 'a1b2c3d4e5f6a7b8', name: 'CT HEAD WO', date: '20240624', modalitiesInStudy: 'CT', bodyPartExamined: 'HEAD', contrast: 'no' },
      aiResult: {
        result: 'Present',
        platform: 'PlatformXYZ',
        manufacturer: 'Company B',
        model: 'ICH Triage',
        swVersion: '3.1.0',
        resultIndicator: 'ICH',
        inferenceDate: '20240624',
      },
    });
    expect(dicom[0]!.dicomSeriesIndex).toEqual([
      {
        modality: 'CT',
        stationName: 'CT-A2',
        softwareVersion: 'revo_ct_23',
        manufacturer: 'GE MEDICAL SYSTEMS',
        modelName: 'Revolution CT',
        sliceThickness: 1.25,
        convolutionKernel: 'STANDARD',
      },
    ]);
    expect(JSON.stringify(doc)).not.toMatch(/reportText|physicianId|deviceSerialNumber/);
  });
});

describe('Assess-AI AI Results CSV import', () => {
  const csv = [
    HEADER + ',Patient Name',
    'pt-0123456789abcdef,a1b2c3d4e5f6a7b8,20240624,ICH,Present,Company B,ICH Triage,3.1.0,PlatformXYZ,20240624,67,F,2106-3,N,CT HEAD WO,CT,HEAD,no,DOE^JANE',
    'pt-0123456789abcdef,a1b2c3d4e5f6a7b8,20240624,MidlineShift,6.2mm,Company B,ICH Triage,3.1.0,,20240624,,,,,,,,,',
  ].join('\n');

  it('recognises the layout by its header', () => {
    expect(isAssessAiResultsCsv(csv)).toBe(true);
    expect(isAssessAiResultsCsv('accession_number,exam_date\n')).toBe(false);
  });

  it('maps rows to v2 records, banding the age and ignoring extra columns', () => {
    const res = parseAssessAiResultsCsv(csv);
    expect(res.errors).toEqual([]);
    expect(res.records).toHaveLength(2);
    const [a, b] = res.records;
    expect(a).toMatchObject({
      accessionNumber: 'a1b2c3d4e5f6a7b8',
      acrId: 'pt-0123456789abcdef',
      examDate: '2024-06-24',
      ageBand: '60-69',
      sex: 'F',
      race: 'White',
      ethnicity: 'Not Hispanic or Latino',
      examName: 'CT HEAD WO',
      modalitiesInStudy: 'CT',
      modality: 'CT',
      bodyPartExamined: 'HEAD',
      contrast: 'no',
      aiResult: {
        model: 'ICH Triage',
        swVersion: '3.1.0',
        manufacturer: 'Company B',
        platform: 'PlatformXYZ',
        resultIndicator: 'ICH',
        result: 'positive',
        rawResult: 'Present',
        inferenceDate: '2024-06-24',
      },
    });
    expect(JSON.stringify(a)).not.toMatch(/DOE|JANE|"age"/);
    expect(b!.aiResult).toMatchObject({ resultIndicator: 'MidlineShift', result: 'indeterminate', rawResult: '6.2mm' });
  });

  it('refuses raw identifiers unless they are pseudonymised first', async () => {
    const raw = [HEADER, 'PID-123-ABC,AN123456,20240624,presence,RDE421.0,Company B,Pneumothorax Triage,44.1.2.3,PlatformXYZ,20240624'].join('\n');
    const bad = parseAssessAiResultsCsv(raw);
    expect(bad.records).toHaveLength(0);
    expect(bad.errors[0]!.message).toMatch(/Accession Number: must be a pseudonymised hash/);
    const hashed = await pseudonymiseIdColumns('x.csv', raw, 'abcdefghijklmnop');
    const ok = parseAssessAiResultsCsv(hashed.text);
    expect(ok.errors).toEqual([]);
    expect(ok.records[0]!.aiResult).toMatchObject({ resultIndicator: 'presence', rawResult: 'RDE421.0', result: 'indeterminate' });
  });

  it('names missing required columns and bad values by their Assess-AI names', () => {
    const res = parseAssessAiResultsCsv('Patient Identifier,Accession Number,Study Date,Result Indicator\nx,y,z,w');
    expect(res.errors[0]!.message).toBe('missing required columns: AI Result, Manufacturer, Model, Software Version, Inference Date');
    const bad = parseAssessAiResultsCsv([HEADER, 'pt-0123456789abcdef,a1b2c3d4e5f6a7b8,2024-13-45,ICH,1,B,M,1,,20240624,,X'].join('\n'));
    expect(bad.errors.map((e) => e.message)).toEqual([expect.stringMatching(/^Study Date: /)]);
  });

  it('round-trips through the export', () => {
    const back = parseAssessAiResultsCsv(assessAiResultsCsv([full()]).text);
    expect(back.errors).toEqual([]);
    expect(back.records[0]).toMatchObject({ accessionNumber: full().accessionNumber, aiResult: { rawResult: 'Present', result: 'positive' } });
  });

  it('dispatches files: Assess-AI CSV, TAMIAS CSV and NDJSON', () => {
    expect(parseMonitorImport('a.csv', csv).records).toHaveLength(2);
    const sample = readFileSync('examples/monitoring/sample.ndjson', 'utf8');
    expect(parseMonitorImport('s.ndjson', sample).records).toHaveLength(parseMonitorNdjson(sample).records.length);
  });
});
