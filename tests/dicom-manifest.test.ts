import * as dcmjsNs from 'dcmjs';
import { describe, expect, it } from 'vitest';
import {
  buildDicomManifest,
  caseMetaFromDicom,
  clearDicomDataset,
  loadDicomDataset,
  saveDicomDataset,
  toStoredDicomDataset,
  dicomManifestToCsv,
  exportDeidentificationMethod,
  exportStudyDate,
  readDicomHeader,
  summarizeDicomManifest,
  type DicomHeaderFile,
} from '../src/lib/datasets/dicom-manifest';
import { parseDatasetManifest } from '../src/lib/datasets/manifest';

const STUDY = '1.2.826.0.1.3680043.8.498.1';
const CT = '1.2.826.0.1.3680043.8.498.1.1';
const MR = '1.2.826.0.1.3680043.8.498.1.2';
const FOR = '1.2.826.0.1.3680043.8.498.1.9';
const SALT = 'a'.repeat(64);

function ct(i: number): Record<string, unknown> {
  return {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    StudyInstanceUID: STUDY,
    SeriesInstanceUID: CT,
    FrameOfReferenceUID: FOR,
    Modality: 'CT',
    BodyPartExamined: 'CHEST',
    StudyDate: '20240311',
    Manufacturer: 'Siemens Healthineers',
    ManufacturerModelName: 'SOMATOM Force',
    SliceThickness: '1.5',
    Rows: 512,
    Columns: 512,
    ContrastBolusAgent: 'Omnipaque 350',
    PatientIdentityRemoved: 'YES',
    DeidentificationMethod: 'DICOM PS3.15 Basic Profile',
    PatientSex: 'F',
    PatientAge: '064Y',
    InstanceNumber: i,
  };
}

const mr: Record<string, unknown> = {
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.4.1',
  StudyInstanceUID: STUDY,
  SeriesInstanceUID: MR,
  Modality: 'MR',
  BodyPartExamined: 'BRAIN',
  StudyDate: '20240312',
  Manufacturer: 'GE MEDICAL SYSTEMS',
  Rows: 256,
  Columns: 240,
  NumberOfFrames: 176,
  PatientName: 'Doe^Jane',
  PatientBirthDate: '19600101',
  PatientID: 'MRN123456',
};

const seg: Record<string, unknown> = {
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
  StudyInstanceUID: STUDY,
  SeriesInstanceUID: '1.2.826.0.1.3680043.8.498.1.3',
  Modality: 'SEG',
  ReferencedSeriesSequence: [{ SeriesInstanceUID: CT }],
};

const files: DicomHeaderFile[] = [
  { name: 'ct/1.dcm', meta: ct(1) },
  { name: 'ct/2.dcm', meta: ct(2) },
  { name: 'ct/3.dcm', meta: ct(3) },
  { name: 'mr/1.dcm', meta: mr },
  { name: 'seg.dcm', meta: seg },
  { name: 'notes.txt', error: 'Not a readable DICOM Part-10 file' },
];

describe('buildDicomManifest', () => {
  it('makes one case per image series, with the plan fields, and no identifying values', async () => {
    const r = await buildDicomManifest(files, 'chest-and-brain', SALT);
    expect(r.manifest.schema).toBe('tamias.dataset.v1');
    expect(r.manifest.task).toBe('segmentation');
    expect(r.manifest.cases).toHaveLength(2);
    const [c, m] = r.manifest.cases;
    expect(c).toMatchObject({
      modality: 'CT',
      bodyPart: 'CHEST',
      studyDate: '20240311',
      contrast: true,
      manufacturer: 'Siemens Healthineers',
      modelName: 'SOMATOM Force',
      sliceThicknessMm: 1.5,
      dims: [512, 512, 3],
      instanceCount: 3,
      groundTruthAvailable: true,
      sex: 'F',
      ageYears: 64,
      deidentification: { status: 'de-identified', method: 'present', identifyingFields: [] },
    });
    expect(c!.caseId).toMatch(/^s-[0-9a-f]{12}$/);
    expect(c!.referenceLabelName).toBe(`${c!.caseId}-SEG`);
    expect(m).toMatchObject({
      modality: 'MR',
      dims: [240, 256, 176],
      groundTruthAvailable: false,
      deidentification: { status: 'identifiable', identifyingFields: ['PatientName', 'PatientID', 'PatientBirthDate'] },
    });
    expect(m!.contrast).toBeUndefined();
    // Nothing identifying is copied into the manifest.
    const text = JSON.stringify(r.manifest);
    for (const phi of ['Doe', 'MRN123456', '19600101', CT, MR, STUDY]) expect(text).not.toContain(phi);
    expect(r.skipped).toEqual([{ name: 'notes.txt', reason: 'Not a readable DICOM Part-10 file' }]);
    expect(r.derivedObjects).toBe(1);
  });

  it('is stable: the same series gives the same case id', async () => {
    const a = await buildDicomManifest(files, 'x', SALT);
    const b = await buildDicomManifest([...files].reverse(), 'x', SALT);
    expect(b.manifest.cases.map((c) => c.caseId)).toEqual(a.manifest.cases.map((c) => c.caseId));
  });

  it('keys case ids by the profile salt (HMAC-SHA-256), so another profile gets other ids', async () => {
    const { createHash, createHmac } = await import('node:crypto');
    const a = await buildDicomManifest(files, 'x', SALT);
    const b = await buildDicomManifest(files, 'x', 'b'.repeat(64));
    const ids = (r: typeof a) => r.manifest.cases.map((c) => c.caseId).sort();
    expect(ids(b)).not.toEqual(ids(a));
    expect(ids(a)).toContain(`s-${createHmac('sha256', SALT).update(`series\u0000${CT}`).digest('hex').slice(0, 12)}`);
    // Not the unsalted hash, which anyone holding the series UID could recompute.
    expect(ids(a)).not.toContain(`s-${createHash('sha256').update(CT).digest('hex').slice(0, 12)}`);
    await expect(buildDicomManifest(files, 'x', '')).rejects.toThrow(/salt/);
  });

  it('keeps only coded CID 7050 de-identification methods, never the free text', async () => {
    const coded = {
      ...ct(1),
      DeidentificationMethod: 'Anonymised by Dr Smith with in-house script v2 at St Elsewhere',
      DeidentificationMethodCodeSequence: [
        { CodeValue: '113101', CodingSchemeDesignator: 'DCM', CodeMeaning: 'free text here' },
        { CodeValue: '113100', CodingSchemeDesignator: 'DCM', CodeMeaning: 'Basic' },
        { CodeValue: '999999', CodingSchemeDesignator: '99LOCAL', CodeMeaning: 'Local' },
      ],
    };
    const r = await buildDicomManifest([{ name: 'a.dcm', meta: coded }], 'x', SALT);
    expect(r.manifest.cases[0]!.deidentification!.method).toBe(
      '113100 Basic Application Confidentiality Profile; 113101 Clean Pixel Data Option'
    );
    expect(JSON.stringify(r.manifest)).not.toMatch(/Smith|Elsewhere|in-house|free text|999999/);
    const none = await buildDicomManifest([{ name: 'm.dcm', meta: mr }], 'x', SALT);
    expect(none.manifest.cases[0]!.deidentification!.method).toBe('absent');
  });

  it('round-trips through the dataset-manifest parser', async () => {
    const r = await buildDicomManifest(files, 'x', SALT);
    expect(parseDatasetManifest(JSON.parse(JSON.stringify(r.manifest)))).toEqual(r.manifest);
  });

  it('marks ground truth from an RTSTRUCT that references the series', async () => {
    const rt = {
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.481.3',
      StudyInstanceUID: STUDY,
      SeriesInstanceUID: '1.2.3.4',
      Modality: 'RTSTRUCT',
      ReferencedFrameOfReferenceSequence: [
        { RTReferencedStudySequence: [{ RTReferencedSeriesSequence: [{ SeriesInstanceUID: MR }] }] },
      ],
    };
    const r = await buildDicomManifest([{ name: 'mr.dcm', meta: mr }, { name: 'rt.dcm', meta: rt }], 'x', SALT);
    expect(r.manifest.cases[0]!.groundTruthAvailable).toBe(true);
    expect(r.manifest.cases[0]!.referenceLabelName).toMatch(/-RTSTRUCT$/);
  });

  it('refuses a folder with no image series', async () => {
    await expect(buildDicomManifest([{ name: 'seg.dcm', meta: seg }], 'x', SALT)).rejects.toThrow(/no image series/i);
  });
});

describe('caseMetaFromDicom', () => {
  it('reads the Assess-AI fields through extractCaseMeta and nothing identifying', () => {
    const meta = caseMetaFromDicom({
      ...ct(1),
      ...mr,
      Modality: 'CT',
      PatientAge: '094Y',
      StationName: 'CT-ROOM-3-STJAMES',
      InstitutionName: 'St James',
      SoftwareVersions: ['VA40', 'syngo'],
    });
    expect(meta).toEqual({
      modality: 'CT',
      bodyPart: 'BRAIN',
      manufacturer: 'GE MEDICAL SYSTEMS',
      modelName: 'SOMATOM Force',
      softwareVersion: 'VA40\\syngo',
      sliceThicknessMm: 1.5,
      studyDate: '20240312',
      sex: 'F',
      ageYears: 90,
      contrast: true,
    });
    const text = JSON.stringify(meta);
    for (const phi of ['Doe', 'MRN123456', '19600101', 'STJAMES', 'St James']) expect(text).not.toContain(phi);
  });

  it('says "no contrast" only when the header says so', () => {
    expect(caseMetaFromDicom({ ContrastBolusAgent: 'NO' }).contrast).toBe(false);
    expect(caseMetaFromDicom({ ContrastBolusAgentSequence: [{ CodeValue: 'C-B0300' }] }).contrast).toBe(true);
    expect(caseMetaFromDicom({}).contrast).toBeUndefined();
  });
});

describe('summary and CSV', () => {
  it('counts modalities, vendors, ground truth and de-identification', async () => {
    const r = await buildDicomManifest(files, 'x', SALT);
    expect(summarizeDicomManifest(r.manifest)).toEqual({
      cases: 2,
      withGroundTruth: 1,
      byModality: { CT: 1, MR: 1 },
      byManufacturer: { 'GE MEDICAL SYSTEMS': 1, 'Siemens Healthineers': 1 },
      deidentification: { 'de-identified': 1, identifiable: 1, unknown: 0 },
    });
  });

  it('writes one CSV row per case', async () => {
    const r = await buildDicomManifest(files, 'x', SALT);
    const lines = dicomManifestToCsv(r.manifest).trim().split('\n');
    expect(lines[0]).toBe(
      'caseId,modality,bodyPart,studyDate,manufacturer,modelName,dims,sliceThicknessMm,contrast,groundTruthAvailable,deidentification,identifyingFields'
    );
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('512x512x3');
  });

  it('exports the study year and month unless full dates are asked for', async () => {
    const r = await buildDicomManifest(files, 'x', SALT);
    const csv = dicomManifestToCsv(r.manifest);
    expect(csv).toContain(',2024-03,');
    expect(csv).not.toContain('20240311');
    expect(dicomManifestToCsv(r.manifest, { fullStudyDates: true })).toContain(',20240311,');
  });

  it('cleans methods stored before the free text was dropped', () => {
    expect(exportDeidentificationMethod('Removed by Dr Smith (113100) and 113109')).toBe(
      '113100 Basic Application Confidentiality Profile; 113109 Retain Device Identity Option'
    );
    expect(exportDeidentificationMethod('DICOM PS3.15 Basic Profile')).toBe('present');
    expect(exportDeidentificationMethod(undefined)).toBe('absent');
    expect(exportStudyDate('20240311')).toBe('2024-03');
    expect(exportStudyDate('2024-03')).toBe('2024-03');
    expect(exportStudyDate('20240311', true)).toBe('20240311');
    expect(exportStudyDate('garbage')).toBeUndefined();
  });
});

describe('stored dataset', () => {
  it('keeps the manifest and skip counts per profile, never file names', async () => {
    const mem = new Map<string, string>();
    const store = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    };
    const r = await buildDicomManifest(files, 'x', SALT);
    const stored = toStoredDicomDataset(r, '2026-01-01T00:00:00.000Z');
    saveDicomDataset('p', stored, store);
    expect([...mem.keys()]).toEqual(['tamias.dicomdataset.v1__u_p']);
    expect(mem.get('tamias.dicomdataset.v1__u_p')).not.toContain('notes.txt');
    expect(loadDicomDataset('p', store)).toEqual(stored);
    expect(stored.skipped).toEqual({ 'Not a readable DICOM Part-10 file': 1 });
    expect(loadDicomDataset('q', store)).toBeNull();
    clearDicomDataset('p', store);
    expect(loadDicomDataset('p', store)).toBeNull();
  });
});

describe('readDicomHeader', () => {
  interface Dcmjs {
    data: {
      DicomMetaDictionary: { denaturalizeDataset(ds: Record<string, unknown>): Record<string, unknown> };
      DicomDict: new (meta: Record<string, unknown>) => { dict: Record<string, unknown>; write(): ArrayBuffer };
    };
  }
  const dcmjs = dcmjsNs as unknown as Dcmjs;

  function part10(attrs: Record<string, unknown>, pixelBytes: number): Uint8Array {
    const meta = {
      FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
      MediaStorageSOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
      MediaStorageSOPInstanceUID: '1.2.3.4.5',
      TransferSyntaxUID: '1.2.840.10008.1.2.1',
      ImplementationClassUID: '1.2.3',
    };
    const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
    dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
      ...attrs,
      PixelData: [new Uint16Array(pixelBytes / 2).buffer],
      _vrMap: { PixelData: 'OW' },
    });
    return new Uint8Array(dict.write());
  }

  it('reads the header of a large file from its first bytes only', async () => {
    const bytes = part10({ Modality: 'CT', SeriesInstanceUID: CT, StudyInstanceUID: STUDY, Rows: 512, Columns: 512 }, 2_000_000);
    const read = await readDicomHeader({ name: 'big.dcm', size: bytes.length, slice: (a, b) => new Blob([bytes.slice(a, b)]) });
    expect(read.meta?.Modality).toBe('CT');
    expect(read.meta?.Rows).toBe(512);
    expect(read.error).toBeUndefined();
  });

  it('reports a non-DICOM file instead of throwing', async () => {
    const bytes = new TextEncoder().encode('hello');
    const read = await readDicomHeader({ name: 'a.txt', size: bytes.length, slice: (a, b) => new Blob([bytes.slice(a, b)]) });
    expect(read.meta).toBeUndefined();
    expect(read.error).toMatch(/DICOM/);
  });
});
