import { describe, expect, it } from 'vitest';
import { prepareLocalStudy } from '../src/lib/ohif/local-study';
import { segDatasetToPart10 } from '../src/lib/ohif/dicom-seg';
import { contentUids } from '../src/lib/ohif/uids';
import { segReferenceProblem } from '../src/lib/datasets/seg-reference';
import { embeddingSet, orientationNote, type EmbeddingSet } from '../src/lib/monitor/embedding-sets';
import { localSeriesVoxels } from '../src/lib/ohif/use-current-series';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti } from '../src/lib/ohif/volume-readers';
import * as dcmjsNs from 'dcmjs';

/**
 * Work saved before issue #150 (NIfTI slices stored in display order): old
 * DICOM-SEGs, Evaluate references and embedding baselines. Tiny made-up
 * volumes with hand-computed ground truth (unit tests only, see the real
 * images rule); the browser checks run on the real CT in
 * e2e/nifti-orientation.spec.ts.
 */

let n = 0;
const uid = () => `2.25.9${++n}`;

/** NIfTI-1 int16, 4 × 3 × 2, with an sform and/or a qform. */
function nifti(opts: { sform?: number[][]; qform?: { b: number; c: number; d: number; qfac: number; offset: number[] } }): Uint8Array {
  const dims = [4, 3, 2];
  const count = 24;
  const buf = new ArrayBuffer(352 + 2 * count);
  const v = new DataView(buf);
  v.setInt32(0, 348, true);
  [3, ...dims, 1, 1, 1, 1].forEach((d, i) => v.setInt16(40 + 2 * i, d, true));
  v.setInt16(70, 4, true);
  v.setInt16(72, 16, true);
  [opts.qform?.qfac ?? 1, 1, 1, 2].forEach((p, i) => v.setFloat32(76 + 4 * i, p, true));
  v.setFloat32(108, 352, true);
  if (opts.qform) {
    v.setInt16(252, 1, true);
    [opts.qform.b, opts.qform.c, opts.qform.d, ...opts.qform.offset].forEach((x, i) => v.setFloat32(256 + 4 * i, x, true));
  }
  if (opts.sform) {
    v.setInt16(254, 1, true);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) v.setFloat32(280 + 16 * r + 4 * c, opts.sform[r]![c]!, true);
  }
  [0x6e, 0x2b, 0x31].forEach((b, i) => v.setUint8(344 + i, b));
  for (let i = 0; i < count; i++) v.setInt16(352 + 2 * i, i + 1, true);
  return new Uint8Array(buf);
}

const RAS = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 2, 0],
];
const LPS = [
  [-1, 0, 0, 0],
  [0, -1, 0, 0],
  [0, 0, 2, 0],
];

function seg(referencedSeriesUID: string, frameOfReferenceUID?: string): Uint8Array {
  return segDatasetToPart10({
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    SOPInstanceUID: uid(),
    StudyInstanceUID: uid(),
    SeriesInstanceUID: uid(),
    ...(frameOfReferenceUID ? { FrameOfReferenceUID: frameOfReferenceUID } : {}),
    Modality: 'SEG',
    SeriesNumber: 2,
    Rows: 3,
    Columns: 4,
    NumberOfFrames: 1,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: referencedSeriesUID, ReferencedInstanceSequence: [] }],
    PixelData: new Uint8Array(2).buffer,
  });
}

const urls = () => {
  let i = 0;
  return (_: Uint8Array) => `blob:test/${++i}`;
};

describe('M1: a DICOM-SEG saved for a file before it was stored in display order', () => {
  it('opens the image without it and says why, naming the files on screen', async () => {
    const image = nifti({ sform: RAS });
    const oldSeries = (await contentUids(image, 2, 'CT'))[1]!;
    const s = await prepareLocalStudy(
      [
        { name: 'CT_AVM.nii.gz', bytes: image },
        { name: 'old_seg.dcm', bytes: seg(oldSeries) },
      ],
      { createUrl: urls(), modality: 'CT' }
    );
    // Only the image series is handed to the viewer.
    expect(s.manifest.studies.flatMap((st) => st.series).map((x) => x.Modality)).toEqual(['CT']);
    expect(s.kind).toBe('volume');
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/^old_seg\.dcm: saved by an earlier version of TAMIAS for CT_AVM\.nii\.gz, when that file was shown turned round\./);
    expect(s.warnings[0]).toMatch(/Converted DICOM series/);
  });

  it('a SEG for a series that is not in the drop: the image opens, the SEG is named as belonging to another series', async () => {
    const s = await prepareLocalStudy(
      [
        { name: 'a.nii', bytes: nifti({ sform: RAS }) },
        { name: 'other_seg.dcm', bytes: seg('2.25.123456789') },
      ],
      { createUrl: urls(), modality: 'CT' }
    );
    expect(s.manifest.studies.flatMap((st) => st.series).map((x) => x.Modality)).toEqual(['CT']);
    expect(s.warnings).toEqual([expect.stringMatching(/^other_seg\.dcm: this segmentation belongs to another series, which is not among the files opened\./)]);
  });

  it('a SEG for the series as it is converted now is kept, with no warning', async () => {
    const image = nifti({ sform: RAS });
    const now = (await contentUids(image, 2, 'CT:display-order'))[1]!;
    const s = await prepareLocalStudy(
      [
        { name: 'a.nii', bytes: image },
        { name: 'seg.dcm', bytes: seg(now) },
      ],
      { createUrl: urls(), modality: 'CT' }
    );
    expect(s.warnings).toEqual([]);
    expect(s.manifest.studies.flatMap((st) => st.series).map((x) => x.Modality).sort()).toEqual(['CT', 'SEG']);
  });

  it('a file already in display order keeps its UIDs, so its older SEG still opens', async () => {
    const image = nifti({ sform: LPS });
    const old = (await contentUids(image, 2, 'CT'))[1]!;
    const s = await prepareLocalStudy(
      [
        { name: 'a.nii', bytes: image },
        { name: 'seg.dcm', bytes: seg(old) },
      ],
      { createUrl: urls(), modality: 'CT' }
    );
    expect(s.warnings).toEqual([]);
    expect(s.seriesInstanceUIDs).toContain(old);
  });
});

describe('M2: Evaluate refuses a DICOM-SEG reference made for another series', () => {
  const open = { seriesInstanceUID: '2.25.1', frameOfReferenceUID: '2.25.2' };

  it('accepts a SEG of the open series (and one that names neither)', () => {
    expect(segReferenceProblem(seg('2.25.1', '2.25.2'), open)).toBeNull();
    expect(segReferenceProblem(seg('2.25.1'), { seriesInstanceUID: '2.25.1' })).toBeNull();
  });

  it('refuses a SEG that references another series', () => {
    expect(segReferenceProblem(seg('2.25.77', '2.25.2'), open)).toMatch(/^This DICOM-SEG was made for another series/);
  });

  it('refuses a SEG in another frame of reference', () => {
    expect(segReferenceProblem(seg('2.25.1', '2.25.99'), open)).toMatch(/another frame of reference/);
  });

  it('refuses a SEG saved for a NIfTI before #150 (the old, unsalted series UID)', async () => {
    const image = nifti({ sform: RAS });
    const [, oldSeries] = await contentUids(image, 2, 'CT');
    const [, nowSeries] = await contentUids(image, 2, 'CT:display-order');
    expect(segReferenceProblem(seg(oldSeries!), { seriesInstanceUID: nowSeries! })).not.toBeNull();
  });
});

describe('M3: embedding baselines computed before #150', () => {
  const model = { label: 'enc 1 (fp32)', name: 'enc', version: '1' };
  const set = (o: Partial<EmbeddingSet>) => embeddingSet({ name: 'x', source: 'series', model, n: 1, d: 2, data: new Float32Array(2), ...o });

  it('new sets record the slice order they were made from', () => {
    expect(set({}).sliceOrder).toBe('display');
  });

  it('notes an old series baseline compared with a reordered local file', () => {
    const old = { ...set({}), sliceOrder: undefined };
    const now = set({});
    const note = orientationNote(old, now, true);
    expect(note).toMatch(/before NIfTI slices were shown A at the top/);
    expect(note!.length).toBeLessThanOrEqual(120);
    expect(orientationNote(now, old, true)).toBe(note);
  });

  it('no note for DICOM series, files already in display order, folder sets or two new sets', () => {
    const old = { ...set({}), sliceOrder: undefined };
    expect(orientationNote(old, set({}), false)).toBeNull();
    expect(orientationNote({ ...old, source: 'folder' }, set({}), true)).toBeNull();
    expect(orientationNote(set({}), set({}), true)).toBeNull();
  });
});

describe('S1: header choice and the slices foundation models get', () => {
  it('sform wins over a disagreeing qform (as nibabel): sform LPS, qform RAS + 5 mm', async () => {
    const vol = await readNifti(nifti({ sform: LPS, qform: { b: 0, c: 0, d: 0, qfac: 1, offset: [5, 5, 5] } }));
    expect(vol.affineRas.slice(0, 3)).toEqual(LPS);
  });

  it('the series source of a RAS file hands out slices exactly as the converted DICOM stores them', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dcmjs = dcmjsNs as any;
    const vol = await readNifti(nifti({ sform: RAS }));
    const shown = localSeriesVoxels(vol);
    const series = volumeToDicomSeries(vol, { name: 'a.nii', uid, modality: 'CT' });
    series.instances.forEach((inst, k) => {
      const ab = inst.bytes.buffer.slice(inst.bytes.byteOffset, inst.bytes.byteOffset + inst.bytes.byteLength);
      const ds = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(ab).dict);
      const px = Array.from(new Int16Array(ds.PixelData[0]));
      expect(Array.from(shown.voxels.subarray(k * 12, (k + 1) * 12))).toEqual(px);
    });
    // File voxel (0, 0, 0) (value 1) is at the patient's far right and back: the last pixel of slice 0.
    expect(shown.voxels[11]).toBe(1);
  });
});
