import { readFileSync } from 'node:fs';
import * as dcmjsNs from 'dcmjs';
import { describe, expect, it } from 'vitest';
import {
  LABELS_SIDECAR_SCHEMA,
  buildLabelsSidecar,
  labelDetails,
  labelsFileName,
  labelsSidecarJson,
  parseLabelsSidecar,
  type LabelsSidecar,
  type LabelsSidecarInput,
} from '../src/lib/export/labels-sidecar';
import { labelStats, type LabelGrid } from '../src/lib/export/stats';
import type { LabelList } from '../src/lib/labels/lists';
import type { LabelSchema } from '../src/lib/labels/schema';
import type { SegmentOrigin } from '../src/lib/ohif/seg-provenance';

// Made-up data on purpose: a 4 × 3 × 5 label map whose counts and volumes are
// worked out by hand below. The file from the real CT is checked in e2e/label-volumes.spec.ts.
const GRID: LabelGrid = { dims: [4, 3, 5], spacing: [0.5, 0.5, 2], direction: [1, 0, 0, 0, 1, 0, 0, 0, -1] };

/** Liver: 3 voxels on slices 0 and 1. Lesion: 2 voxels on slices 2 and 4. Label 3 was erased. */
function labels(): Uint8Array {
  const out = new Uint8Array(60);
  out[0] = 1;
  out[1] = 1;
  out[12] = 1;
  out[24] = 2;
  out[48] = 2;
  return out;
}

const SEGMENTS = [
  { index: 1, label: 'Liver' },
  { index: 2, label: 'Lesion' },
  { index: 3, label: 'Erased' },
];

const ORIGINS = new Map<number, SegmentOrigin>([
  [1, { type: 'AUTOMATIC', algorithm: { name: 'Liver model', version: '1.2' } }],
  [2, { type: 'SEMIAUTOMATIC', algorithm: { name: 'Liver model', version: '1.2' } }],
  [3, { type: 'MANUAL' }],
]);

const SCHEMA: LabelSchema = {
  schema: 'tamias.labelschema.v1',
  name: 'Liver study',
  labels: [
    {
      value: 1,
      name: 'Liver',
      color: '#22aa66',
      category: { scheme: 'SCT', value: '123037004', meaning: 'Anatomical Structure' },
      type: { scheme: 'SCT', value: '10200004', meaning: 'Liver' },
    },
    {
      value: 2,
      name: 'Lesion',
      color: '#cc3344',
      synonyms: ['tumour'],
      description: 'Include the rim.',
      type: { scheme: 'SCT', value: '4147007', meaning: 'Mass', check: true, note: 'not checked yet' },
      anatomicRegion: { scheme: 'SCT', value: '10200004', meaning: 'Liver' },
    },
  ],
};

function input(over: Partial<LabelsSidecarInput> = {}): LabelsSidecarInput {
  return {
    appVersion: '0.15.0',
    grid: GRID,
    stats: labelStats(labels(), GRID, SEGMENTS),
    origins: ORIGINS,
    details: labelDetails(SEGMENTS, { schema: SCHEMA }),
    ...over,
  };
}

describe('buildLabelsSidecar', () => {
  it('writes what each value means, with its size, slices and origin', () => {
    expect(buildLabelsSidecar(input())).toEqual({
      schema: 'tamias.labels.v1',
      schemaVersion: 1,
      app: { name: 'TAMIAS', version: '0.15.0' },
      statement: 'Research use only; not for clinical decisions.',
      grid: {
        size: [4, 3, 5],
        spacingMm: [0.5, 0.5, 2],
        voxelVolumeMm3: 0.5,
        sliceDirection: [0, 0, -1],
      },
      labels: [
        {
          value: 1,
          name: 'Liver',
          color: '#22aa66',
          codes: {
            category: { scheme: 'SCT', value: '123037004', meaning: 'Anatomical Structure' },
            type: { scheme: 'SCT', value: '10200004', meaning: 'Liver' },
          },
          voxels: 3,
          // 3 voxels × 0.5 mm³ = 1.5 mm³.
          volumeMl: 0.0015,
          firstSlice: 1,
          lastSlice: 2,
          sliceCount: 2,
          origin: 'automatic',
          algorithm: { name: 'Liver model', version: '1.2' },
        },
        {
          value: 2,
          name: 'Lesion',
          color: '#cc3344',
          codes: {
            type: { scheme: 'SCT', value: '4147007', meaning: 'Mass' },
            anatomicRegion: { scheme: 'SCT', value: '10200004', meaning: 'Liver' },
          },
          voxels: 2,
          volumeMl: 0.001,
          firstSlice: 3,
          lastSlice: 5,
          sliceCount: 2,
          origin: 'semi-automatic',
          algorithm: { name: 'Liver model', version: '1.2' },
        },
        {
          value: 3,
          name: 'Erased',
          color: null,
          voxels: 0,
          volumeMl: 0,
          firstSlice: null,
          lastSlice: null,
          sliceCount: 0,
          origin: 'manual',
        },
      ],
    } satisfies LabelsSidecar);
  });

  it('has no volumes and no spacing when the spacing is not known', () => {
    const grid = { ...GRID, spacing: null };
    const file = buildLabelsSidecar(input({ grid, stats: labelStats(labels(), grid, SEGMENTS) }));
    expect(file.grid).toEqual({ size: [4, 3, 5], spacingMm: null, voxelVolumeMm3: null, sliceDirection: [0, 0, -1] });
    expect(file.labels.map((l) => l.volumeMl)).toEqual([null, null, null]);
    expect(file.labels.map((l) => l.voxels)).toEqual([3, 2, 0]);
  });

  it('counts labels nobody recorded an origin for as drawn by hand', () => {
    const file = buildLabelsSidecar(input({ origins: new Map(), details: new Map() }));
    expect(file.labels.map((l) => l.origin)).toEqual(['manual', 'manual', 'manual']);
    expect(file.labels.every((l) => !('algorithm' in l) && !('codes' in l) && l.color === null)).toBe(true);
  });

  it('is plain JSON that reads back the same', () => {
    const file = buildLabelsSidecar(input());
    const text = labelsSidecarJson(file);
    expect(text.endsWith('\n')).toBe(true);
    expect(JSON.parse(text)).toEqual(file);
    expect(parseLabelsSidecar(JSON.parse(text))).toEqual(file);
  });
});

describe('labelDetails', () => {
  it('finds a label by name or synonym in the active list', () => {
    const d = labelDetails([{ index: 7, label: 'Tumour' }, { index: 8, label: 'Kidney' }], { schema: SCHEMA });
    expect(d.get(7)?.color).toBe('#cc3344');
    expect(d.get(7)?.codes?.anatomicRegion?.meaning).toBe('Liver');
    expect(d.has(8)).toBe(false);
  });

  it('prefers the list and value a segment was made from, even after a rename', () => {
    const list: LabelList = {
      id: 'list-1',
      schema: { ...SCHEMA, labels: [{ value: 9, name: 'Renamed since', color: '#101010', type: { scheme: 'SCT', value: '1', meaning: 'One' } }] },
    } as LabelList;
    const d = labelDetails([{ index: 1, label: 'Liver' }], {
      schema: SCHEMA,
      lists: [list],
      refs: new Map([[1, { labelListId: 'list-1', labelValue: 9 }]]),
    });
    expect(d.get(1)).toEqual({ color: '#101010', codes: { type: { scheme: 'SCT', value: '1', meaning: 'One' } } });
  });

  it('falls back to the colours a model declares, and gives no codes without a list', () => {
    const d = labelDetails([{ index: 1, label: 'bright_voxels' }, { index: 2, label: 'other' }], { schema: null, colors: { 1: '#ff8800' } });
    expect(d.get(1)).toEqual({ color: '#ff8800' });
    expect(d.has(2)).toBe(false);
  });
});

describe('parseLabelsSidecar (the schema)', () => {
  const good = () => JSON.parse(labelsSidecarJson(buildLabelsSidecar(input()))) as Record<string, unknown>;

  it('accepts what buildLabelsSidecar writes, for every origin and for unknown spacing', () => {
    expect(() => parseLabelsSidecar(good())).not.toThrow();
    const grid = { ...GRID, spacing: null };
    const unknown = buildLabelsSidecar(input({ grid, stats: labelStats(labels(), grid, SEGMENTS) }));
    expect(parseLabelsSidecar(JSON.parse(labelsSidecarJson(unknown)))).toEqual(unknown);
  });

  it('names the schema and its version', () => {
    expect(LABELS_SIDECAR_SCHEMA).toBe('tamias.labels.v1');
    expect(() => parseLabelsSidecar({ ...good(), schema: 'tamias.labels.v2' })).toThrow(/schema/);
    expect(() => parseLabelsSidecar({ ...good(), schemaVersion: 2 })).toThrow(/schemaVersion/);
  });

  it('rejects keys the schema does not define, at every level', () => {
    expect(() => parseLabelsSidecar({ ...good(), series: 'x' })).toThrow(/series/);
    const withGridKey = good();
    (withGridKey.grid as Record<string, unknown>).origin = [0, 0, 0];
    expect(() => parseLabelsSidecar(withGridKey)).toThrow(/origin/);
    const withLabelKey = good();
    (withLabelKey.labels as Record<string, unknown>[])[0]!.comment = 'x';
    expect(() => parseLabelsSidecar(withLabelKey)).toThrow(/comment/);
    const withCodeKey = good();
    ((withCodeKey.labels as { codes: Record<string, Record<string, unknown>> }[])[0]!.codes.type as Record<string, unknown>).note = 'x';
    expect(() => parseLabelsSidecar(withCodeKey)).toThrow(/note/);
  });

  it('rejects wrong types and impossible values', () => {
    const bad = (edit: (f: { grid: Record<string, unknown>; labels: Record<string, unknown>[] }) => void) => {
      const f = good() as { grid: Record<string, unknown>; labels: Record<string, unknown>[] };
      edit(f);
      return () => parseLabelsSidecar(f);
    };
    expect(bad((f) => (f.labels[0]!.value = 0))).toThrow(/value/);
    expect(bad((f) => (f.labels[0]!.voxels = -1))).toThrow(/voxels/);
    expect(bad((f) => (f.labels[0]!.volumeMl = '1.5'))).toThrow(/volumeMl/);
    expect(bad((f) => (f.labels[0]!.origin = 'hand'))).toThrow(/origin/);
    expect(bad((f) => (f.labels[0]!.color = 'green'))).toThrow(/color/);
    expect(bad((f) => (f.labels[0]!.firstSlice = 0))).toThrow(/firstSlice/);
    expect(bad((f) => (f.labels[0]!.lastSlice = 9))).toThrow(/lastSlice/);
    expect(bad((f) => (f.labels[1]!.value = 1))).toThrow(/twice/);
    expect(bad((f) => (f.grid.size = [4, 3]))).toThrow(/size/);
    expect(bad((f) => (f.grid.spacingMm = [0.5, 0, 2]))).toThrow(/spacingMm/);
    expect(() => parseLabelsSidecar(null)).toThrow();
    expect(() => parseLabelsSidecar([])).toThrow();
  });
});

describe('the documented example', () => {
  it('docs/EVALUATION.md shows a file the reader accepts, with a volume that follows from its voxels', () => {
    const md = readFileSync('docs/EVALUATION.md', 'utf8');
    const section = md.slice(md.indexOf('### Labels file'));
    const json = /```json\n([\s\S]*?)```/.exec(section)?.[1];
    expect(json).toBeTruthy();
    const file = parseLabelsSidecar(JSON.parse(json!));
    const [liver] = file.labels;
    expect(liver!.volumeMl).toBeCloseTo((liver!.voxels * file.grid.voxelVolumeMm3!) / 1000, 6);
    expect(file.grid.voxelVolumeMm3).toBeCloseTo(file.grid.spacingMm![0] * file.grid.spacingMm![1] * file.grid.spacingMm![2], 6);
    // Every field of the table under the example is a key the builder writes.
    for (const key of ['spacingMm', 'voxelVolumeMm3', 'sliceDirection', 'firstSlice', 'lastSlice', 'sliceCount', 'origin', 'algorithm', 'codes']) {
      expect(section).toContain(key);
    }
  });
});

describe('labelsFileName', () => {
  it('sits next to the NIfTI mask and sorts with it', () => {
    expect(labelsFileName('CT_AVM_Reader_1_seg.nii.gz')).toBe('CT_AVM_Reader_1_seg.labels.json');
    expect(labelsFileName('liver_seg.nii')).toBe('liver_seg.labels.json');
  });
});

/* ------------------------------- privacy ------------------------------- */

const dcmjs = dcmjsNs as unknown as { data: { DicomMetaDictionary: { nameMap: Record<string, { tag: string; name: string }> } } };

/**
 * Attribute names that say who the patient is or which study this is: the
 * whole DICOM Patient group (0010,xxxx), and the identifying attributes of
 * the study, series, instance, visit and people around it.
 */
const PATIENT_FIELDS = [
  ...Object.values(dcmjs.data.DicomMetaDictionary.nameMap)
    .filter((e) => /^\(0010,/.test(e.tag))
    .map((e) => e.name),
  'StudyInstanceUID',
  'SeriesInstanceUID',
  'SOPInstanceUID',
  'FrameOfReferenceUID',
  'AccessionNumber',
  'StudyID',
  'StudyDate',
  'StudyTime',
  'SeriesDate',
  'SeriesTime',
  'AcquisitionDate',
  'ContentDate',
  'StudyDescription',
  'SeriesDescription',
  'InstitutionName',
  'InstitutionAddress',
  'StationName',
  'ReferringPhysicianName',
  'PerformingPhysicianName',
  'OperatorsName',
  'DeviceSerialNumber',
  'ImagePositionPatient',
  'ImageOrientationPatient',
];

/** DICOM attribute names found in `text`, written as DICOM does, in snake_case or with spaces, in any letter case. */
function patientFieldsIn(text: string): string[] {
  const squeezed = text.toLowerCase().replace(/[\s_-]+/g, '');
  return PATIENT_FIELDS.filter((name) => squeezed.includes(name.toLowerCase()));
}

/** Every object key in a JSON value, at any depth. */
function keysOf(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysOf(x, out);
    }
  }
  return out;
}

describe('the labels file holds nothing about the patient', () => {
  it('the check itself finds DICOM patient fields, however they are written', () => {
    expect(PATIENT_FIELDS.length).toBeGreaterThan(90);
    expect(patientFieldsIn('{"PatientName":"DOE^JANE"}')).toContain('PatientName');
    expect(patientFieldsIn('{"patient_id":"123"}')).toContain('PatientID');
    expect(patientFieldsIn('{"Study Instance UID":"1.2.3"}')).toContain('StudyInstanceUID');
    expect(patientFieldsIn('{"patientBirthDate":"19700101"}')).toContain('PatientBirthDate');
    expect(patientFieldsIn('{"accessionNumber":"A1"}')).toContain('AccessionNumber');
    expect(patientFieldsIn('{"labels":[]}')).toEqual([]);
  });

  it('no DICOM patient field name appears in the output', () => {
    const text = labelsSidecarJson(buildLabelsSidecar(input()));
    expect(patientFieldsIn(text)).toEqual([]);
  });

  it('nothing but the listed keys is written, even when the caller holds more', () => {
    // What a careless caller might pass along: a whole read segmentation with its series, and DICOM attributes.
    const leaky = {
      ...input(),
      seriesInstanceUID: '1.2.840.99999.1',
      displaySetInstanceUID: 'ds-1',
      PatientName: 'DOE^JANE',
      PatientID: 'MRN-0042',
      name: 'DOE_JANE_CT.nii.gz',
      grid: { ...GRID, origin: [-120.5, -98.2, 55], seriesInstanceUID: '1.2.840.99999.1', PatientID: 'MRN-0042' },
      stats: labelStats(labels(), GRID, SEGMENTS).map((s) => ({ ...s, PatientBirthDate: '19700101', StudyDate: '20240102' })),
    } as unknown as LabelsSidecarInput;
    const file = buildLabelsSidecar(leaky);
    const text = labelsSidecarJson(file);
    expect(patientFieldsIn(text)).toEqual([]);
    for (const secret of ['DOE', 'MRN-0042', '1.2.840.99999.1', 'ds-1', '19700101', '20240102', '-120.5']) expect(text).not.toContain(secret);
    expect([...keysOf(file)].sort()).toEqual(
      [
        'algorithm',
        'anatomicRegion',
        'app',
        'category',
        'codes',
        'color',
        'firstSlice',
        'grid',
        'labels',
        'lastSlice',
        'meaning',
        'name',
        'origin',
        'schema',
        'schemaVersion',
        'scheme',
        'size',
        'sliceCount',
        'sliceDirection',
        'spacingMm',
        'statement',
        'type',
        'value',
        'version',
        'volumeMl',
        'voxelVolumeMm3',
        'voxels',
      ].sort()
    );
  });

  it('has no date, time, file name or identifier of the series', () => {
    const file = buildLabelsSidecar(input());
    const text = labelsSidecarJson(file);
    // No ISO date or time, and no DICOM UID (dotted digits).
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}/);
    expect(text).not.toMatch(/\b\d+(\.\d+){4,}\b/);
    expect(text).not.toMatch(/\.nii|\.dcm|\.nrrd/);
  });
});
