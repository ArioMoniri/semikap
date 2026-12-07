import { describe, expect, it } from 'vitest';
import { buildDicomJsonManifest, parseDicomPart10, toJsonSafe } from '../src/lib/ohif/dicom-json';
import { volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';

let n = 0;
const uid = () => `2.25.${++n}`;

function inst(study: string, series: string, sop: string, num: number, extra: Record<string, unknown> = {}) {
  return {
    metadata: {
      StudyInstanceUID: study,
      SeriesInstanceUID: series,
      SOPInstanceUID: sop,
      InstanceNumber: num,
      Modality: 'CT',
      SeriesNumber: 3,
      SeriesDescription: 'Axial',
      StudyDescription: 'Head',
      PatientName: 'Doe^Jane',
      PatientID: 'P1',
      ...extra,
    },
    url: `blob:http://localhost/${sop}`,
  };
}

describe('buildDicomJsonManifest', () => {
  it('groups instances by study and series, sorted by InstanceNumber, with dicomweb: URLs', () => {
    const m = buildDicomJsonManifest([
      inst('S1', 'A', 'a2', 2),
      inst('S1', 'A', 'a1', 1),
      inst('S1', 'B', 'b1', 1, { Modality: 'SEG' }),
      inst('S2', 'C', 'c1', 1, { Modality: 'MR' }),
    ]);
    expect(m.studies).toHaveLength(2);
    const s1 = m.studies.find((s) => s.StudyInstanceUID === 'S1')!;
    expect(s1.NumInstances).toBe(3);
    expect(s1.Modalities).toBe('CT\\SEG');
    expect(s1.PatientName).toBe('Doe^Jane');
    expect(s1.series.map((s) => s.SeriesInstanceUID)).toEqual(['A', 'B']);
    const a = s1.series[0]!;
    expect(a.Modality).toBe('CT');
    expect(a.instances.map((i) => i.metadata.SOPInstanceUID)).toEqual(['a1', 'a2']);
    expect(a.instances[0]!.url).toBe('dicomweb:blob:http://localhost/a1');
  });

  it('does not double-prefix URLs that already carry a scheme', () => {
    const m = buildDicomJsonManifest([{ ...inst('S', 'A', 'x', 1), url: 'dicomweb:blob:http://h/x' }]);
    expect(m.studies[0]!.series[0]!.instances[0]!.url).toBe('dicomweb:blob:http://h/x');
  });
});

describe('toJsonSafe', () => {
  it('flattens person names, drops binary values, recurses into sequences', () => {
    const out = toJsonSafe({
      PatientName: [{ Alphabetic: 'Doe^John' }],
      PixelData: [new ArrayBuffer(4)],
      Foo: new Uint8Array(3),
      Rows: 2,
      ReferencedImageSequence: [{ ReferencedSOPInstanceUID: '1', Blob: new ArrayBuffer(1) }],
      _vrMap: { PixelData: 'OW' },
    });
    expect(out).toEqual({
      PatientName: 'Doe^John',
      Rows: 2,
      ReferencedImageSequence: [{ ReferencedSOPInstanceUID: '1' }],
    });
  });
});

describe('parseDicomPart10', () => {
  it('reads metadata from a Part-10 file without pixel data', () => {
    const series = volumeToDicomSeries(
      {
        voxels: new Int16Array([1, 2, 3, 4]),
        dims: [2, 2, 1],
        affineRas: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0, 0, 1, 0],
          [0, 0, 0, 1],
        ],
      },
      { name: 't.nii', modality: 'CT', uid, patientName: 'Roe^R' }
    );
    const md = parseDicomPart10(series.instances[0]!.bytes);
    expect(md.SOPInstanceUID).toBe(series.instances[0]!.metadata.SOPInstanceUID);
    expect(md.Rows).toBe(2);
    expect(md.PatientName).toBe('Roe^R');
    expect(md.PixelData).toBeUndefined();
    expect(JSON.parse(JSON.stringify(md))).toEqual(md);
  });

  it('rejects non-DICOM bytes', () => {
    expect(() => parseDicomPart10(new Uint8Array(200))).toThrow(/DICOM/);
  });
});
