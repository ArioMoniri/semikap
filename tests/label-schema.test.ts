import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import * as dcmjsNs from 'dcmjs';
import {
  addLabel,
  codesToCheck,
  describeMatches,
  findLabel,
  labelSchemaToJson,
  LabelSchemaError,
  nextLabelColor,
  nextLabelValue,
  normalizeLabelName,
  parseLabelSchema,
  parseLabelSchemaJson,
  retireLabel,
  SchemaAligner,
  schemaSegments,
  updateLabel,
  type LabelSchema,
} from '../src/lib/labels/schema';
import { EXAMPLE_LABEL_SCHEMAS } from '../src/lib/labels/examples';
import { addList, emptyLists, updateListLabel } from '../src/lib/labels/lists';
import { applySchemaToSegDataset, codeItem, hexToDicomLab } from '../src/lib/labels/dicom';
import { alignToLabelSchema } from '../src/lib/benchmark/label-names';
import { segDatasetToPart10 } from '../src/lib/ohif/dicom-seg';
import { parseDicomPart10 } from '../src/lib/ohif/dicom-json';

const sct = (value: string, meaning: string) => ({ scheme: 'SCT', value, meaning });

const organs: LabelSchema = parseLabelSchema({
  schema: 'tamias.labelschema.v1',
  name: 'Organs',
  labels: [
    { value: 1, name: 'Liver', color: '#D55E00', synonyms: ['hepar'], category: sct('91723000', 'Anatomical Structure'), type: sct('10200004', 'Liver') },
    { value: 3, name: 'Spleen', color: '#0072b2', description: 'Whole spleen.' },
    {
      value: 4,
      name: 'Left kidney',
      color: '#56b4e9',
      synonyms: ['kidney_left'],
      type: sct('64033007', 'Kidney'),
      typeModifier: sct('7771000', 'Left'),
      anatomicRegion: sct('818981001', 'Abdomen'),
    },
  ],
});

describe('label schema parser', () => {
  it('accepts a schema, normalises colours and sorts labels by value', () => {
    expect(organs.labels.map((l) => l.value)).toEqual([1, 3, 4]);
    expect(organs.labels[0]!.color).toBe('#d55e00');
    expect(parseLabelSchemaJson(labelSchemaToJson(organs))).toEqual(organs);
  });

  it('refuses what it cannot trust', () => {
    const base = { schema: 'tamias.labelschema.v1', name: 'x' };
    const bad: Array<[unknown, RegExp]> = [
      [{ ...base, schema: 'other' }, /tamias\.labelschema\.v1/],
      [{ ...base, labels: [{ value: 0, name: 'Background', color: '#000000' }] }, /1 to 255/],
      [{ ...base, labels: [{ value: 1.5, name: 'A', color: '#000000' }] }, /whole number/],
      [{ ...base, labels: [{ value: 1, name: 'A', color: 'red' }] }, /colour/],
      [{ ...base, labels: [{ value: 1, name: 'A', color: '#000000', colour: '#fff' }] }, /unknown field "colour"/],
      [{ ...base, labels: [{ value: 1, name: 'A', color: '#000000', type: { scheme: 'SCT', value: '' , meaning: 'x' } }] }, /type\.value/],
      [
        { ...base, labels: [{ value: 1, name: 'A', color: '#000000' }, { value: 1, name: 'B', color: '#000000', retired: true }] },
        /value 1 is used by both/,
      ],
      [
        { ...base, labels: [{ value: 1, name: 'Liver', color: '#000000' }, { value: 2, name: 'Hepar', color: '#000000', synonyms: ['LIVER'] }] },
        /"LIVER" names both/,
      ],
    ];
    for (const [raw, msg] of bad) expect(() => parseLabelSchema(raw), JSON.stringify(raw)).toThrow(msg);
    expect(() => parseLabelSchemaJson('{')).toThrow(LabelSchemaError);
  });

  it('never gives a retired value to a new label', () => {
    const retired = retireLabel(organs, 4);
    expect(nextLabelValue(retired)).toBe(5);
    expect(nextLabelColor(retired)).toMatch(/^#[0-9a-f]{6}$/);
    expect(nextLabelColor(retired)).not.toBe(nextLabelColor(addLabel(retired, { name: 'X', color: '#000000' })));
    const added = addLabel(retired, { name: 'Pancreas', color: '#e69f00' });
    expect(added.labels.map((l) => [l.value, l.name, !!l.retired])).toEqual([
      [1, 'Liver', false],
      [3, 'Spleen', false],
      [4, 'Left kidney', true],
      [5, 'Pancreas', false],
    ]);
    // A retired label no longer matches, so its name can go to a new label.
    expect(findLabel(retired, 'kidney_left')).toBeNull();
    expect(addLabel(retired, { name: 'Left kidney', color: '#000000' }).labels.at(-1)!.value).toBe(5);
    expect(updateLabel(organs, 3, { name: 'Spleen (whole)' }).labels[1]!.name).toBe('Spleen (whole)');
  });

  it('lists codes marked for checking', () => {
    const flagged = updateLabel(organs, 1, { type: { ...sct('10200004', 'Liver'), check: true, note: 'confirm' } });
    expect(codesToCheck(flagged).map((c) => [c.label.name, c.field, c.code.note])).toEqual([['Liver', 'type', 'confirm']]);
  });
});

describe('matching labels to the schema', () => {
  it('matches by name, then synonym, ignoring case and separators', () => {
    expect(normalizeLabelName('  Kidney__Left-é ')).toBe('kidney left e');
    expect(findLabel(organs, 'LIVER')).toMatchObject({ how: 'name', label: { value: 1 } });
    expect(findLabel(organs, 'kidney left')).toMatchObject({ how: 'synonym', label: { value: 4 } });
    expect(findLabel(organs, 'pancreas')).toBeNull();
  });

  it('maps prediction and reference onto schema values and pairs unknown labels by name', () => {
    // The model calls the liver 2 and the spleen 1; the reference uses 7 and 9.
    const pred = { mask: new Uint8Array([0, 1, 2, 5, 6]), names: { 1: 'spleen', 2: 'hepar', 5: 'tumour', 6: '' } };
    const ref = { mask: new Uint8Array([0, 9, 7, 8, 3]), names: { 7: 'Liver', 9: 'Spleen', 8: 'Tumour' } };
    const [p, r] = alignToLabelSchema([pred, ref], organs);
    expect([...p!.mask]).toEqual([0, 3, 1, 5, 6]);
    expect([...r!.mask]).toEqual([0, 3, 1, 5, 3]);
    expect(p!.names).toEqual({ 1: 'Liver', 3: 'Spleen', 5: 'tumour', 6: 'Label 6' });
    expect(r!.names).toEqual({ 1: 'Liver', 3: 'Spleen', 5: 'Tumour' });
    expect(describeMatches(p!.matches, 'Organs')).toBe(
      '2 of 4 labels matched "Organs"; hepar as Liver by synonym. Not in the schema: tumour, Label 6. Add them, or a synonym, to match them.'
    );
    // An unnamed label keeps its value when the schema has a label there.
    expect(r!.matches.find((m) => m.from === 3)).toMatchObject({ to: 3, how: 'value', name: 'Spleen' });
  });

  it('is idempotent on a mask already in schema values', () => {
    const once = new SchemaAligner(organs).align(new Uint8Array([1, 3, 4]), { 1: 'Liver', 3: 'Spleen', 4: 'Left kidney' });
    const twice = new SchemaAligner(organs).align(once.mask, once.names);
    expect([...twice.mask]).toEqual([1, 3, 4]);
  });

  it('gives the viewer schema names and colours', () => {
    const out = schemaSegments(new Uint16Array([0, 1, 2, 2]), { 1: 'hepar', 2: 'vessels' }, organs, { 2: '#123456' });
    expect([...out.labels]).toEqual([0, 1, 5, 5]);
    expect(out.segments).toEqual([
      { index: 1, label: 'Liver', color: '#d55e00' },
      { index: 5, label: 'vessels', color: '#123456' },
    ]);
  });
});

describe('schema codes in DICOM-SEG', () => {
  const dcmjs = dcmjsNs as unknown as { data: { Colors: { rgb2DICOMLAB(rgb: number[]): number[] } } };

  it('writes codes longer than 16 characters as LongCodeValue, and survives a Part-10 round trip', () => {
    // SNOMED CT ids can be up to 18 digits; CodeValue (SH) holds 16.
    const long = { scheme: 'SCT', value: '1255074006000103', meaning: 'Sixteen digits' };
    const longer = { scheme: 'SCT', value: '12345678901234567', meaning: 'Seventeen digits' };
    expect(codeItem(long)).toEqual({ CodeValue: '1255074006000103', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Sixteen digits' });
    expect(codeItem(longer)).toEqual({ LongCodeValue: '12345678901234567', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Seventeen digits' });
    const schema = parseLabelSchema({
      schema: 'tamias.labelschema.v1',
      name: 'Long',
      labels: [{ value: 1, name: 'Thing', color: '#0072b2', type: longer }],
    });
    const dataset: Record<string, unknown> = {
      _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: '2.25.2',
      Modality: 'SEG',
      SegmentSequence: [{ SegmentNumber: '1', SegmentLabel: 'Thing', SegmentAlgorithmType: 'MANUAL' }],
    };
    applySchemaToSegDataset(dataset, schema);
    const md = parseDicomPart10(segDatasetToPart10(dataset));
    const type = (md.SegmentSequence as Array<Record<string, unknown>>)[0]!.SegmentedPropertyTypeCodeSequence as Array<Record<string, unknown>>;
    expect(type[0]).toMatchObject({ LongCodeValue: '12345678901234567', CodingSchemeDesignator: 'SCT' });
    expect(type[0]!.CodeValue).toBeUndefined();
  });

  it('converts colours as OHIF does', () => {
    expect(hexToDicomLab('#ff0000')).toEqual(dcmjs.data.Colors.rgb2DICOMLAB([1, 0, 0]).map(Math.round));
    // White is L* 100, a* = b* = 0: about 65535, 32896, 32896 in DICOM's
    // scaling (dcmjs's white point is a few units off, as in OHIF).
    hexToDicomLab('#ffffff').forEach((v, i) => expect(Math.abs(v - [65535, 32896, 32896][i]!)).toBeLessThan(8));
  });

  it('writes category, type, modifier, region and colour and survives a Part-10 round trip', () => {
    const tissue = { CodeValue: 'T-D0050', CodingSchemeDesignator: 'SRT', CodeMeaning: 'Tissue' };
    const seg = (n: number, label: string) => ({
      SegmentNumber: String(n),
      SegmentLabel: label,
      SegmentAlgorithmType: 'MANUAL',
      SegmentedPropertyCategoryCodeSequence: { ...tissue },
      SegmentedPropertyTypeCodeSequence: { ...tissue },
    });
    const dataset: Record<string, unknown> = {
      _meta: { TransferSyntaxUID: { Value: ['1.2.840.10008.1.2.1'] } },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: '2.25.1',
      Modality: 'SEG',
      SegmentSequence: [seg(1, 'kidney_left'), seg(2, 'Something else')],
    };
    expect(applySchemaToSegDataset(dataset, organs)).toEqual({ matched: ['Left kidney'], unmatched: ['Something else'] });
    const md = parseDicomPart10(segDatasetToPart10(dataset));
    const [a, b] = md.SegmentSequence as Array<Record<string, unknown>>;
    expect(a).toMatchObject({
      SegmentLabel: 'Left kidney',
      RecommendedDisplayCIELabValue: hexToDicomLab('#56b4e9'),
      SegmentedPropertyCategoryCodeSequence: [{ CodeValue: '85756007', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Tissue' }],
      SegmentedPropertyTypeCodeSequence: [
        {
          CodeValue: '64033007',
          CodingSchemeDesignator: 'SCT',
          CodeMeaning: 'Kidney',
          SegmentedPropertyTypeModifierCodeSequence: [{ CodeValue: '7771000', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Left' }],
        },
      ],
      AnatomicRegionSequence: [{ CodeValue: '818981001', CodingSchemeDesignator: 'SCT' }],
    });
    // Unknown to the schema: OHIF's retired SNOMED RT tissue code becomes SNOMED CT.
    expect(b).toMatchObject({
      SegmentLabel: 'Something else',
      SegmentedPropertyCategoryCodeSequence: [{ CodeValue: '85756007', CodingSchemeDesignator: 'SCT' }],
      SegmentedPropertyTypeCodeSequence: [{ CodeValue: '85756007', CodingSchemeDesignator: 'SCT' }],
    });
  });

  it('exports an old "Liver" segment with its codes after the label is renamed "Hepatic"', () => {
    let rec = addList(emptyLists(), organs, { id: 'list-1', at: '2026-12-01T10:00:00.000Z' });
    rec = updateListLabel(rec, 'list-1', 1, { name: 'Hepatic' }, '2026-12-01T10:01:00.000Z');
    const renamed = rec.lists[0]!.schema;
    const dataset = (label: string) => ({ SegmentSequence: [{ SegmentNumber: '1', SegmentLabel: label, SegmentAlgorithmType: 'MANUAL' }] });
    const liverCodes = {
      SegmentLabel: 'Hepatic',
      SegmentedPropertyCategoryCodeSequence: [{ CodeValue: '91723000', CodingSchemeDesignator: 'SCT' }],
      SegmentedPropertyTypeCodeSequence: [{ CodeValue: '10200004', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Liver' }],
      RecommendedDisplayCIELabValue: hexToDicomLab('#d55e00'),
    };

    // By the list and value the segment was made with.
    const byRef = dataset('Liver');
    const refs = new Map([[1, { labelListId: 'list-1', labelValue: 1 }]]);
    expect(applySchemaToSegDataset(byRef, null, { refs, lists: rec.lists })).toEqual({ matched: ['Hepatic'], unmatched: [] });
    expect(byRef.SegmentSequence[0]).toMatchObject(liverCodes);

    // The list and value win over the name.
    const misnamed = dataset('Spleen');
    applySchemaToSegDataset(misnamed, renamed, { refs, lists: rec.lists });
    expect(misnamed.SegmentSequence[0]).toMatchObject(liverCodes);

    // Without them (an older segment, or a list since deleted), by name: the old name is now a synonym.
    const byName = dataset('Liver');
    expect(applySchemaToSegDataset(byName, renamed, { refs, lists: [] })).toEqual({ matched: ['Hepatic'], unmatched: [] });
    expect(byName.SegmentSequence[0]).toMatchObject(liverCodes);
    const plain = dataset('Liver');
    applySchemaToSegDataset(plain, renamed);
    expect(plain.SegmentSequence[0]).toMatchObject(liverCodes);
  });
});

describe('example schemas', () => {
  it('parse, and match the JSON files in examples/label-schemas', () => {
    const files = readdirSync('examples/label-schemas').filter((f) => f.endsWith('.json')).sort();
    const fromFiles = files.map((f) => parseLabelSchemaJson(readFileSync(`examples/label-schemas/${f}`, 'utf8')));
    const fromCode = EXAMPLE_LABEL_SCHEMAS.map((s) => parseLabelSchema(s));
    expect(fromFiles.map((s) => s.name).sort()).toEqual(fromCode.map((s) => s.name).sort());
    for (const s of fromCode) expect(fromFiles.find((f) => f.name === s.name)).toEqual(s);
  });

  it('match the example models and mark the one uncertain code', () => {
    const avm = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name.startsWith('Brain AVM'))!;
    const abdomen = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name.startsWith('Abdominal'))!;
    expect(findLabel(avm, 'vessel_bandpass')?.label.name).toBe('Vessels');
    expect(findLabel(abdomen, 'liver_vessels')?.label.name).toBe('Hepatic vessels');
    expect(findLabel(abdomen, 'kidney_right')?.label.name).toBe('Right kidney');
    expect(EXAMPLE_LABEL_SCHEMAS.flatMap((s) => codesToCheck(s).map((c) => `${s.name}: ${c.label.name}`))).toEqual([
      'Brain AVM (CT angiography): AVM nidus',
    ]);
  });
});
