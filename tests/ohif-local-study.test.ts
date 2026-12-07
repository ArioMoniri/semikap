import { describe, expect, it } from 'vitest';
import { derivedOnlyMessage, derivedOnlySelection, prepareLocalStudy } from '../src/lib/ohif/local-study';
import { segDatasetToPart10 } from '../src/lib/ohif/dicom-seg';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';

let n = 0;
const uid = () => `2.25.${++n}`;

/** Minimal little-endian NIfTI-1 (int16, pixdim-only affine). */
function tinyNifti(): Uint8Array {
  const dims = [2, 2, 3];
  const off = 352;
  const buf = new Uint8Array(off + 12 * 2);
  const v = new DataView(buf.buffer);
  v.setInt32(0, 348, true);
  v.setInt16(40, 3, true);
  dims.forEach((d, i) => v.setInt16(42 + 2 * i, d, true));
  v.setInt16(70, 4, true);
  v.setInt16(72, 16, true);
  v.setFloat32(76, 1, true);
  [1, 1, 2].forEach((p, i) => v.setFloat32(80 + 4 * i, p, true));
  v.setFloat32(108, off, true);
  v.setFloat32(112, 1, true);
  buf.set([0x6e, 0x2b, 0x31, 0], 344);
  for (let i = 0; i < 12; i++) v.setInt16(off + 2 * i, i * 10 - 1000, true);
  return buf;
}

function tinyVolume() {
  return {
    voxels: new Int16Array([0, 1, 2, 3, 4, 5, 6, 7]),
    dims: [2, 2, 2] as [number, number, number],
    affineRas: [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ],
  };
}

/** A minimal DICOM-SEG Part-10 file labelling `seriesUID`. */
function segFile(seriesUID: string): Uint8Array {
  return segDatasetToPart10({
    _vrMap: { PixelData: 'OB' },
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
    SOPInstanceUID: uid(),
    StudyInstanceUID: uid(),
    SeriesInstanceUID: uid(),
    Modality: 'SEG',
    SeriesNumber: 2,
    Rows: 2,
    Columns: 2,
    NumberOfFrames: 1,
    ReferencedSeriesSequence: [{ SeriesInstanceUID: seriesUID, ReferencedInstanceSequence: [] }],
    PixelData: new Uint8Array([0b1111]).buffer,
  });
}

function urlFactory() {
  const made: Uint8Array[] = [];
  return {
    made,
    createUrl: (b: Uint8Array) => {
      made.push(b);
      return `blob:http://app.test/${made.length}`;
    },
  };
}

describe('prepareLocalStudy', () => {
  it('converts a NIfTI volume into a one-series DICOM-JSON study', async () => {
    const f = urlFactory();
    const s = await prepareLocalStudy([{ name: 'head.nii', bytes: tinyNifti() }], { createUrl: f.createUrl, uid });
    expect(s.kind).toBe('volume');
    expect(s.manifest.studies).toHaveLength(1);
    const series = s.manifest.studies[0]!.series[0]!;
    expect(series.instances).toHaveLength(3);
    expect(series.instances[0]!.url).toBe('dicomweb:blob:http://app.test/1');
    expect(f.made).toHaveLength(3);
    expect(s.studyInstanceUIDs).toEqual([s.manifest.studies[0]!.StudyInstanceUID]);
    expect(s.seriesInstanceUIDs).toEqual([series.SeriesInstanceUID]);
    expect(s.urls).toHaveLength(3);
    expect(s.name).toBe('head.nii');
    // The parsed source volume is kept (file voxel order) for models that
    // expect native orientation.
    const src = s.sourceVolumes[series.SeriesInstanceUID]!;
    expect(src.dims).toEqual([2, 2, 3]);
    expect(Array.from(src.voxels.slice(0, 3))).toEqual([-1000, -990, -980]);
    expect(src.affineRas[2]![2]).toBe(2);
  });

  it('passes DICOM files through unchanged and skips unreadable files with a warning', async () => {
    const vol = {
      voxels: new Int16Array([0, 1, 2, 3, 4, 5, 6, 7]),
      dims: [2, 2, 2] as [number, number, number],
      affineRas: [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
    };
    const series = volumeToDicomSeries(vol, { name: 'x', uid, modality: 'CT' });
    const f = urlFactory();
    const s = await prepareLocalStudy(
      [
        { name: 'IM0002', bytes: series.instances[1]!.bytes },
        { name: 'IM0001.dcm', bytes: series.instances[0]!.bytes },
        { name: 'notes.txt', bytes: new TextEncoder().encode('hello') },
      ],
      { createUrl: f.createUrl, uid }
    );
    expect(s.kind).toBe('dicom');
    expect(s.sourceVolumes).toEqual({});
    expect(f.made[0]).toBe(series.instances[1]!.bytes);
    expect(s.studyInstanceUIDs).toEqual([series.studyInstanceUID]);
    expect(s.manifest.studies[0]!.series[0]!.instances).toHaveLength(2);
    expect(s.warnings).toEqual(['notes.txt: not a DICOM, NIfTI or NRRD file']);
    // Named after the series metadata, not the first file name.
    expect(s.name).toBe('x (CT, series 1)');
  });

  it('names a multi-series DICOM selection after its largest image series', async () => {
    const a = volumeToDicomSeries(tinyVolume(), { name: 'axial', uid, modality: 'CT' });
    const b = volumeToDicomSeries({ ...tinyVolume(), dims: [2, 2, 1], voxels: new Int16Array(4) }, { name: 'scout', uid, modality: 'CT' });
    const files = [...b.instances, ...a.instances].map((inst, i) => ({ name: `IM${i}.dcm`, bytes: inst.bytes }));
    const s = await prepareLocalStudy(files, { createUrl: urlFactory().createUrl });
    expect(s.name).toBe('axial (CT, series 1) +1 more series');
  });

  it('recognises a selection of DICOM-SEG files only, and refuses to open it on its own', async () => {
    const image = volumeToDicomSeries(tinyVolume(), { name: 'x', uid, modality: 'CT' });
    const seg = segFile(image.seriesInstanceUID);
    expect(derivedOnlySelection([{ name: 'mask_seg.dcm', bytes: seg }])).toEqual([
      { name: 'mask_seg.dcm', modality: 'SEG', referencedSeriesUIDs: [image.seriesInstanceUID] },
    ]);
    const withImage = [{ name: 'IM1.dcm', bytes: image.instances[0]!.bytes }, { name: 'mask_seg.dcm', bytes: seg }];
    expect(derivedOnlySelection(withImage)).toBeNull();
    expect(derivedOnlySelection([{ name: 'head.nii', bytes: tinyNifti() }])).toBeNull();
    const msg = derivedOnlyMessage([{ name: 'mask_seg.dcm', modality: 'SEG', referencedSeriesUIDs: [] }]);
    expect(msg).toMatch(/^mask_seg\.dcm is a DICOM-SEG and the image series it labels is not loaded\./);
    await expect(prepareLocalStudy([{ name: 'mask_seg.dcm', bytes: seg }], { createUrl: urlFactory().createUrl })).rejects.toThrow(
      msg
    );
    // With its series it opens: two series, named after the image series.
    const s = await prepareLocalStudy(withImage, { createUrl: urlFactory().createUrl });
    expect(s.seriesInstanceUIDs).toHaveLength(2);
    expect(s.name).toBe('x (CT, series 1) +1 more series');
  });

  it('names a SEG without a description after the model that made it', async () => {
    const image = volumeToDicomSeries(tinyVolume(), { name: 'x', uid, modality: 'CT' });
    const seg = segDatasetToPart10({
      _vrMap: { PixelData: 'OB' },
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      SOPInstanceUID: uid(),
      StudyInstanceUID: image.studyInstanceUID,
      SeriesInstanceUID: uid(),
      Modality: 'SEG',
      SeriesNumber: 99,
      SeriesDescription: 'Research Derived series',
      SegmentSequence: [{ SegmentNumber: 1, SegmentLabel: 'bright_voxels', SegmentAlgorithmType: 'AUTOMATIC', SegmentAlgorithmName: 'Threshold 1.0' }],
      Rows: 2,
      Columns: 2,
      NumberOfFrames: 1,
      ReferencedSeriesSequence: [{ SeriesInstanceUID: image.seriesInstanceUID, ReferencedInstanceSequence: [] }],
      PixelData: new Uint8Array([0b1111]).buffer,
    });
    const s = await prepareLocalStudy(
      [{ name: 'IM1.dcm', bytes: image.instances[0]!.bytes }, { name: 'out_seg.dcm', bytes: seg }],
      { createUrl: urlFactory().createUrl }
    );
    const segSeries = s.manifest.studies[0]!.series.find((x) => x.Modality === 'SEG')!;
    expect(segSeries.SeriesDescription).toBe('Threshold 1.0');
    expect(segSeries.instances[0]!.metadata.SeriesDescription).toBe('Threshold 1.0');
    // The image series keeps its own description.
    expect(s.manifest.studies[0]!.series.find((x) => x.Modality === 'CT')!.SeriesDescription).toBe('x');
  });

  it('fails when nothing is readable', async () => {
    await expect(
      prepareLocalStudy([{ name: 'a.txt', bytes: new Uint8Array([1, 2, 3]) }], { createUrl: () => 'blob:x' })
    ).rejects.toThrow(/No readable image/);
  });

  it('derives DICOM UIDs from the file contents, so reopening a file gives the same series', async () => {
    const uidsOf = async (bytes: Uint8Array) => {
      const s = await prepareLocalStudy([{ name: 'head.nii', bytes }], { createUrl: urlFactory().createUrl });
      const st = s.manifest.studies[0]!;
      const se = st.series[0]!;
      return [st.StudyInstanceUID, se.SeriesInstanceUID, ...se.instances.map((i) => i.metadata.SOPInstanceUID as string)];
    };
    const a = await uidsOf(tinyNifti());
    expect(await uidsOf(tinyNifti())).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
    for (const u of a) {
      expect(u).toMatch(/^2\.25\.[1-9]\d*$/);
      expect(u.length).toBeLessThanOrEqual(64);
    }
    const changed = tinyNifti();
    changed[changed.length - 1] ^= 1;
    const b = await uidsOf(changed);
    expect(b.some((u) => a.includes(u))).toBe(false);
  });

  it('converts as the modality the user chose, with UIDs distinct per modality', async () => {
    const open = async (modality?: 'CT' | 'MR') => {
      const s = await prepareLocalStudy([{ name: 'head.nii', bytes: tinyNifti() }], {
        createUrl: urlFactory().createUrl,
        ...(modality ? { modality } : {}),
      });
      const se = s.manifest.studies[0]!.series[0]!;
      return { modality: se.instances[0]!.metadata.Modality, uid: se.SeriesInstanceUID };
    };
    const guessed = await open();
    const ct = await open('CT');
    const mr = await open('MR');
    expect(ct.modality).toBe('CT');
    expect(mr.modality).toBe('MR');
    // Same file as another modality is another series (OHIF caches by UID).
    expect(ct.uid).not.toBe(mr.uid);
    expect([ct.uid, mr.uid]).toContain(guessed.uid);
  });

  it('keeps the blob URLs of each converted series (for exporting it as DICOM)', async () => {
    const f = urlFactory();
    const s = await prepareLocalStudy([{ name: 'head.nii', bytes: tinyNifti() }], { createUrl: f.createUrl, uid });
    const se = s.seriesInstanceUIDs[0]!;
    expect(s.convertedSeries[se]).toEqual({ name: 'head.nii', urls: s.urls });
  });
});
