import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  detectDelimiter,
  normalizeHeader,
  parseDelimited,
  parseNumberCell,
  readTableFile,
  TableImportError,
} from '../src/lib/stats/table-import';
import { readXlsxFirstSheet } from '../src/lib/stats/xlsx';
import { parseClsResultsCsv, parseSegResultsCsv, parseSegResultsFile, parseClsResultsFile } from '../src/lib/stats/results-import';
import { crc32 } from '../src/lib/export/zip';

const bytes = (p: string) => new Uint8Array(readFileSync(p));

/** A tiny deflate ZIP writer, to build an Excel-style workbook (shared strings) in the test. */
function zipDeflate(files: { name: string; text: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const raw = enc.encode(f.text);
    const comp = new Uint8Array(deflateRawSync(raw));
    const crc = crc32(raw);
    const lh = new Uint8Array(30 + name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, comp.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, comp.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    ch.set(name, 46);
    locals.push(lh, comp);
    centrals.push(ch);
    offset += lh.length + comp.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Excel writes text through xl/sharedStrings.xml, with rich-text runs and entities. */
const excelStyle = zipDeflate([
  {
    name: 'xl/workbook.xml',
    text: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Scores" sheetId="1" r:id="rId3"/></sheets></workbook>',
  },
  {
    name: 'xl/_rels/workbook.xml.rels',
    text: '<Relationships><Relationship Id="rId3" Type="worksheet" Target="worksheets/sheet7.xml"/></Relationships>',
  },
  {
    name: 'xl/sharedStrings.xml',
    text: '<sst count="5" uniqueCount="5"><si><t>CaseID</t></si><si><r><t>Mod</t></r><r><rPr><b/></rPr><t>el</t></r></si><si><t>Dice</t></si><si><t>c&amp;1</t></si><si><t xml:space="preserve">net A</t></si></sst>',
  },
  {
    name: 'xl/worksheets/sheet7.xml',
    text:
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
      '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3" t="s"><v>4</v></c><c r="C3"><v>0.91000000000000003</v></c></row>' +
      '<row r="4"><c r="A4" t="str"><v>c2</v></c><c r="B4" t="inlineStr"><is><t>net B</t></is></c><c r="C4" s="1"><v>7.5E-1</v></c></row>' +
      '</sheetData></worksheet>',
  },
]);

describe('header normalisation and delimiter detection', () => {
  it('treats Case ID, case_id, CaseID and caseId as the same header', () => {
    for (const h of ['Case ID', 'case_id', 'CaseID', 'caseId', '﻿caseId', '"caseId"', ' case-id ']) {
      expect(normalizeHeader(h)).toBe('caseid');
    }
    expect(normalizeHeader('HD95 (mm)')).toBe('hd95mm');
  });
  it('detects comma, semicolon and TAB from the header row', () => {
    expect(detectDelimiter('caseId,model,dice')).toBe(',');
    expect(detectDelimiter('caseId;model;dice')).toBe(';');
    expect(detectDelimiter('caseId\tmodel\tdice')).toBe('\t');
    expect(detectDelimiter('"a,b";c;d')).toBe(';');
  });
});

describe('numbers', () => {
  it('accepts decimal commas only when the delimiter allows it', () => {
    expect(parseNumberCell('0,91', true)).toBe(0.91);
    expect(parseNumberCell('0,91', false)).toBeNaN();
    expect(parseNumberCell(',5', true)).toBe(0.5);
    expect(parseNumberCell('1.5e-2', true)).toBe(0.015);
    expect(parseNumberCell(' NA ', true)).toBeUndefined();
    expect(parseNumberCell('', false)).toBeUndefined();
    expect(parseNumberCell('inf', false)).toBe(Infinity);
    expect(parseNumberCell('0x10', false)).toBeNaN();
    expect(parseNumberCell('1,234,5', true)).toBeNaN();
  });
});

describe('delimited text', () => {
  it('keeps quoted fields with delimiters and newlines, reports file row numbers', () => {
    const t = parseDelimited('﻿caseId,model,dice\n\n"c,1","net\nA",0.9\nc2,netB,0.8\n');
    expect(t.header).toEqual(['caseId', 'model', 'dice']);
    expect(t.rows).toEqual([
      ['c,1', 'net\nA', '0.9'],
      ['c2', 'netB', '0.8'],
    ]);
    expect(t.rowNumbers).toEqual([3, 5]);
  });

  it('parses a semicolon file with decimal commas (European Excel export)', () => {
    const rows = parseSegResultsCsv('case_id;Model;Dice;IoU;HD95 (mm)\nc1;A;0,91;0,83;3,4\nc1;B;0,74;0,6;7\n');
    expect(rows[0]).toEqual({ caseId: 'c1', model: 'A', dice: 0.91, iou: 0.83, hd95Mm: 3.4 });
    expect(rows[1]!.dice).toBe(0.74);
  });

  it('parses a TAB file with decimal commas (the tester case "0,91")', () => {
    const rows = parseSegResultsCsv('CaseID\tmodel\tdice\nc1\tA\t0,91\nc2\tA\t0.88\n');
    expect(rows.map((r) => r.dice)).toEqual([0.91, 0.88]);
  });

  it('explains why a decimal comma fails in a comma-separated file', () => {
    expect(() => parseSegResultsCsv('caseId,model,dice\nc1,A,"0,91"\n')).toThrow(
      /Row 2: Dice value "0,91" is not a number\. A decimal comma is only accepted when the file is separated by semicolons or TABs/,
    );
  });

  it('accepts case_id, CaseID and case as the case column, patient_id and PatientID as patient', () => {
    for (const h of ['case_id', 'CaseID', 'case', 'Case ID']) {
      expect(parseSegResultsCsv(`${h},model,dice\nx,A,0.5`)[0]!.caseId).toBe('x');
    }
    for (const h of ['patient_id', 'PatientID', 'Patient ID', 'subject']) {
      expect(parseSegResultsCsv(`caseId,${h},model,dice\nx,P9,A,0.5`)[0]!.patientId).toBe('P9');
    }
  });

  it('prefers caseId over a generic id column', () => {
    expect(parseSegResultsCsv('id,caseId,model,dice\n7,c7,A,0.5')[0]!.caseId).toBe('c7');
  });

  it('reports every missing column with the accepted names and the columns found', () => {
    let err: unknown;
    try {
      parseSegResultsCsv('foo,score\n1,0.9');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(TableImportError);
    const msg = (err as Error).message;
    expect(msg).toContain('Column "case ID" not found. Accepted names: caseId, case_id, CaseID, case, id, accession.');
    expect(msg).toContain('Column "model" not found.');
    expect(msg).toContain('Column "Dice" not found. Accepted names: dice, DSC, dice_score.');
    expect(msg).toContain('Columns in this file: foo, score.');
    expect(msg).not.toMatch(/parseSegResultsCsv|caseId' not found/);
  });

  it('reports an empty file and an empty required cell', () => {
    expect(() => parseSegResultsCsv('\n\n')).toThrow('The file is empty: no header row was found.');
    expect(() => parseSegResultsCsv('caseId,model,dice\nc1,,0.5')).toThrow('Row 2: the model name is empty.');
    // One row with no Dice: the required column has no value at all.
    expect(() => parseSegResultsCsv('caseId,model,dice\nc1,A,')).toThrow('The Dice column has no values (row 2).');
  });

  it('classification tables accept decimal commas and patient ids too', () => {
    const rows = parseClsResultsCsv('case_id;PatientID;label;scoreA;scoreB\nc1;P1;yes;0,8;0,6\n');
    expect(rows[0]).toEqual({ caseId: 'c1', patientId: 'P1', label: 1, scoreA: 0.8, scoreB: 0.6 });
  });
});

describe('.xlsx', () => {
  it('reads an Excel-style workbook: shared strings, rich text, entities, inline and formula strings, sparse rows', async () => {
    expect(await readXlsxFirstSheet(excelStyle)).toEqual([
      ['CaseID', 'Model', 'Dice'],
      [],
      ['c&1', 'net A', '0.91'],
      ['c2', 'net B', '0.75'],
    ]);
    const rows = await parseSegResultsFile('scores.xlsx', excelStyle);
    expect(rows).toEqual([
      { caseId: 'c&1', model: 'net A', dice: 0.91 },
      { caseId: 'c2', model: 'net B', dice: 0.75 },
    ]);
  });

  it('reads a workbook written by openpyxl (inline strings, numbers) from its first sheet only', async () => {
    const rows = await parseSegResultsFile('seg-results.xlsx', bytes('tests/fixtures/results/seg-results.xlsx'));
    expect(rows).toHaveLength(48);
    expect(rows[0]).toEqual({ caseId: 'case001', patientId: 'P001', model: 'nnUNet-3d', dice: 0.864, iou: 0.761, hd95Mm: 8.38, assd: 1 });
    // Same values as the CSV it was written from.
    const csv = parseSegResultsCsv(readFileSync('examples/results/segmentation-results.csv', 'utf8'));
    expect(rows).toEqual(csv);
  });

  it('detects an .xlsx by its bytes even under a .csv name, so it is never read as text', async () => {
    const rows = await parseSegResultsFile('results.csv', bytes('tests/fixtures/results/seg-results.xlsx'));
    expect(rows).toHaveLength(48);
  });

  it('gives a user-facing error for an .xlsx without a case column', async () => {
    await expect(parseSegResultsFile('no-case.xlsx', bytes('tests/fixtures/results/no-case-column.xlsx'))).rejects.toThrow(
      /Column "case ID" not found\. Accepted names: caseId, case_id, CaseID, case, id, accession\. Columns in this file: Model, Dice\./,
    );
  });

  it('declines legacy .xls / .ods with a save-as-CSV message, and rejects a corrupt .xlsx clearly', async () => {
    await expect(readTableFile('old.xls', new Uint8Array([0xd0, 0xcf]))).rejects.toThrow(/Save it as \.xlsx or as CSV/);
    await expect(readTableFile('sheet.ods', new Uint8Array([1]))).rejects.toThrow(/Save it as \.xlsx or as CSV/);
    await expect(readTableFile('broken.xlsx', new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(
      /broken\.xlsx: could not read this Excel file .* Save the sheet as CSV/,
    );
  });

  it('rejects a header-only file', async () => {
    await expect(parseClsResultsFile('h.csv', new TextEncoder().encode('caseId,label,scoreA,scoreB\n'))).rejects.toThrow(
      'h.csv: the header was read but there are no data rows.',
    );
  });
});
