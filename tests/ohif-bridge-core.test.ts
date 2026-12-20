import { describe, expect, it } from 'vitest';
import {
  annotationSeriesLabel,
  annotationsToPrompts,
  assembleVolume,
  buildViewerPath,
  copyLabelSlice,
  dicomSeriesLabel,
  gatherLabelSlices,
  hexToRgba,
  manifestUrlFor,
  presentLabels,
  resampleLabelsToGeometry,
  segmentSpecsFromManifest,
  studyTextOf,
  tidyMeasurementLine,
  volumeMetaFromGeometry,
  worldToVoxel,
} from '../src/lib/ohif/bridge-core';
import type { ImagePlane, VolumeGeometry } from '../src/lib/ohif/geometry';

const plane = (z: number): ImagePlane => ({
  imagePositionPatient: [10, 20, z],
  rowCosines: [1, 0, 0],
  columnCosines: [0, 1, 0],
  rowPixelSpacing: 2,
  columnPixelSpacing: 0.5,
  rows: 2,
  columns: 3,
});

describe('buildViewerPath', () => {
  it('dicomjson with manifest URL', () => {
    const p = buildViewerPath({
      mode: 'segmentation',
      dataSource: 'dicomjson',
      studyInstanceUIDs: ['1.2'],
      manifestUrl: 'http://h/ohif/__tamias__/a.json',
    });
    expect(p.startsWith('/ohif/segmentation/dicomjson?')).toBe(true);
    const q = new URLSearchParams(p.split('?')[1]);
    expect(q.get('url')).toBe('http://h/ohif/__tamias__/a.json');
    expect(q.get('StudyInstanceUIDs')).toBe('1.2');
  });
  it('IDC with a series filter', () => {
    const p = buildViewerPath({ mode: 'viewer', dataSource: 'idc', studyInstanceUIDs: ['S'], seriesInstanceUIDs: ['A'] });
    const q = new URLSearchParams(p.split('?')[1]);
    expect(p.startsWith('/ohif/viewer/idc?')).toBe(true);
    expect(q.get('SeriesInstanceUIDs')).toBe('A');
    expect(q.get('initialSeriesInstanceUID')).toBe('A');
  });
});

describe('manifestUrlFor', () => {
  it('uses the page origin when it is http(s)', () => {
    expect(manifestUrlFor('http://127.0.0.1:26427', 'study-1')).toBe('http://127.0.0.1:26427/ohif/__tamias__/study-1.json');
    expect(manifestUrlFor('https://tamias.example', 'x')).toBe('https://tamias.example/ohif/__tamias__/x.json');
  });
  it('falls back to an http placeholder OHIF accepts on any other scheme', () => {
    // OHIF: "Only HTTP(S) URLs are allowed for dynamic datasource configuration".
    for (const origin of ['tauri://localhost', 'null', '']) {
      const url = new URL(manifestUrlFor(origin, 'study-2'));
      expect(url.protocol).toBe('http:');
      expect(url.hostname.endsWith('.invalid')).toBe(true);
      expect(url.pathname).toBe('/ohif/__tamias__/study-2.json');
    }
  });
});

describe('assembleVolume', () => {
  it('stacks slices, applies rescale when not prescaled, derives geometry', () => {
    const v = assembleVolume([
      { plane: plane(5), pixels: [1, 2, 3, 4, 5, 6], prescaled: false, slope: 2, intercept: -1 },
      { plane: plane(8), pixels: [7, 8, 9, 10, 11, 12], prescaled: true, slope: 2, intercept: -1 },
    ]);
    expect(v.dims).toEqual([3, 2, 2]);
    expect(v.spacing).toEqual([0.5, 2, 3]);
    expect(Array.from(v.voxels)).toEqual([1, 3, 5, 7, 9, 11, 7, 8, 9, 10, 11, 12]);
  });
  it('rejects short slices', () => {
    expect(() =>
      assembleVolume([{ plane: plane(0), pixels: [1], prescaled: true, slope: 1, intercept: 0 }])
    ).toThrow(/pixels/);
  });
});

describe('label slices', () => {
  it('copyLabelSlice writes one slice and counts foreground', () => {
    const target = new Uint8Array(4);
    const n = copyLabelSlice(new Uint8Array([0, 0, 0, 0, 1, 0, 2, 2]), [2, 2, 2], 1, target);
    expect(Array.from(target)).toEqual([1, 0, 2, 2]);
    expect(n).toBe(3);
  });
  it('gatherLabelSlices respects the slice mapping and widens for >255 labels', () => {
    const out = gatherLabelSlices([new Uint8Array([1, 1]), new Uint8Array([2, 0])], [1, 0], [2, 1, 2]);
    expect(Array.from(out)).toEqual([2, 0, 1, 1]);
    expect(out).toBeInstanceOf(Uint8Array);
    const wide = gatherLabelSlices([new Uint16Array([300, 0])], [0], [2, 1, 1]);
    expect(wide).toBeInstanceOf(Uint16Array);
  });
  it('presentLabels lists distinct foreground values', () => {
    expect(presentLabels(new Uint8Array([0, 3, 1, 3, 0]))).toEqual([1, 3]);
  });
});

const geom: VolumeGeometry = {
  dims: [10, 10, 5],
  spacing: [0.5, 0.5, 2],
  origin: [100, 50, 0],
  direction: [-1, 0, 0, 0, -1, 0, 0, 0, -1],
};

describe('worldToVoxel', () => {
  it('inverts a flipped LPS geometry', () => {
    expect(worldToVoxel(geom, [99, 49, -4])).toEqual([2, 2, 2]);
  });
});

describe('volumeMetaFromGeometry', () => {
  it('produces RAS srows (x/y negated) and RAS origin', () => {
    const m = volumeMetaFromGeometry(geom);
    expect(m.dims).toEqual([10, 10, 5]);
    expect(m.srowX).toEqual([0.5, 0, 0, -100]);
    expect(m.srowY).toEqual([0, 0.5, 0, -50]);
    expect(m.srowZ).toEqual([0, 0, -2, 0]);
    expect(m.origin).toEqual([-100, -50, 0]);
  });
});

describe('hexToRgba', () => {
  it('parses hex and falls back to a palette', () => {
    expect(hexToRgba('#ff8000')).toEqual([255, 128, 0, 255]);
    expect(hexToRgba(undefined, 1)).toEqual([60, 180, 75, 255]);
  });
});

describe('annotationsToPrompts', () => {
  it('maps Probe to a point and RectangleROI to a box on the right slice', () => {
    const prompts = annotationsToPrompts(
      [
        { annotationUID: 'p', metadata: { toolName: 'Probe' }, data: { handles: { points: [[99, 49, -4]] } } },
        {
          annotationUID: 'r',
          metadata: { toolName: 'RectangleROI' },
          data: {
            handles: {
              points: [
                [99.5, 49, -2],
                [98, 49, -2],
                [99.5, 47, -2],
                [98, 47, -2],
              ],
            },
          },
        },
        { annotationUID: 'l', metadata: { toolName: 'Length' }, data: { handles: { points: [[99, 49, -4], [98, 49, -4]] } } },
        { annotationUID: 'out', metadata: { toolName: 'Probe' }, data: { handles: { points: [[99, 49, -40]] } } },
      ],
      geom
    );
    expect(prompts).toEqual([
      { uid: 'p', toolName: 'Probe', kind: 'point', points: [[2, 2, 2]] },
      {
        uid: 'r',
        toolName: 'RectangleROI',
        kind: 'box',
        points: [
          [1, 2, 1],
          [4, 2, 1],
          [1, 6, 1],
          [4, 6, 1],
        ],
      },
    ]);
  });
});

describe('segmentSpecsFromManifest', () => {
  it('lists foreground labels with names and colours, adding unnamed labels that occur', () => {
    const specs = segmentSpecsFromManifest(
      { output: { type: 'segmentation', labels: { 0: 'background', 1: 'Vessel', 2: 'Nidus' }, colors: { 1: '#ff0000' } } },
      { 0: 100, 1: 5, 3: 2 }
    );
    expect(specs).toEqual([
      { index: 1, label: 'Vessel', color: '#ff0000' },
      { index: 2, label: 'Nidus' },
      { index: 3, label: 'Label 3' },
    ]);
  });
});

describe('resampleLabelsToGeometry', () => {
  it('maps a NIfTI-ordered mask onto a slice-reversed viewer grid', () => {
    // RAS affine diag(1, 1, 2): slices go inferior → superior.
    const labels = new Uint8Array([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3]);
    const affineRas = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 2, 0],
      [0, 0, 0, 1],
    ];
    // The same grid as OHIF orders it: top slice first.
    const target: VolumeGeometry = {
      dims: [2, 2, 3],
      spacing: [1, 1, 2],
      origin: [0, 0, 4],
      direction: [-1, 0, 0, 0, -1, 0, 0, 0, -1],
    };
    const out = resampleLabelsToGeometry({ labels, dims: [2, 2, 3], affineRas }, target);
    expect(Array.from(out)).toEqual([3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1]);
  });

  it('leaves target voxels outside the source empty', () => {
    const labels = new Uint8Array([5]);
    const affineRas = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    const target: VolumeGeometry = { dims: [2, 1, 1], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [-1, 0, 0, 0, -1, 0, 0, 0, 1] };
    expect(Array.from(resampleLabelsToGeometry({ labels, dims: [1, 1, 1], affineRas }, target))).toEqual([5, 0]);
  });
});

describe('dicomSeriesLabel', () => {
  it('names a series from its description, modality and number', () => {
    expect(dicomSeriesLabel({ SeriesDescription: 'Recon 2: LUNG', Modality: 'CT', SeriesNumber: 3 })).toBe('Recon 2: LUNG (CT, series 3)');
    expect(dicomSeriesLabel({ SeriesDescription: ' ', Modality: 'MR', SeriesNumber: '7' })).toBe('MR series 7');
    expect(dicomSeriesLabel({ Modality: 'CT' })).toBe('CT series');
    expect(dicomSeriesLabel({ SeriesDescription: 'T1 post' })).toBe('T1 post');
    expect(dicomSeriesLabel({})).toBe('DICOM series');
  });
});

describe('annotationSeriesLabel', () => {
  const seg = (extra: Record<string, unknown>) => ({ Modality: 'SEG', ...extra });
  it('keeps a real series description', () => {
    expect(annotationSeriesLabel(seg({ SeriesDescription: 'Segmentation of Nodule 1' }))).toBeNull();
  });
  it('replaces the generic "Research Derived series" with the algorithm that made it', () => {
    const segments = [
      { SegmentLabel: 'bright_voxels', SegmentAlgorithmName: 'Intensity-Threshold-Test 1.0', SegmentAlgorithmType: 'AUTOMATIC' },
    ];
    expect(annotationSeriesLabel(seg({ SeriesDescription: 'Research Derived series', SegmentSequence: segments }))).toBe(
      'Intensity-Threshold-Test 1.0'
    );
  });
  it('falls back to the segment names when the algorithm is only the brush', () => {
    const segments = [
      { SegmentLabel: 'bright_voxels', SegmentAlgorithmName: 'OHIF Brush' },
      { SegmentLabel: 'vessel', SegmentAlgorithmName: 'OHIF Brush' },
    ];
    expect(annotationSeriesLabel(seg({ SeriesDescription: '', SegmentSequence: segments }))).toBe('bright_voxels, vessel');
    expect(annotationSeriesLabel(seg({ SegmentSequence: { SegmentLabel: 'liver' } }))).toBe('liver');
    expect(annotationSeriesLabel(seg({}))).toBeNull();
    expect(annotationSeriesLabel({ Modality: 'CT', SeriesDescription: 'Research Derived series' })).toBeNull();
  });
});

describe('tidyMeasurementLine', () => {
  it('rounds the raw floating point the viewer prints while a mark is drawn', () => {
    expect(tidyMeasurementLine('Max: 0.000003000000106112566 HU')).toBe('Max: 0.000003 HU');
    expect(tidyMeasurementLine('Mean: 35.123456 HU, SD: -0.04567891 HU')).toBe('Mean: 35.12 HU, SD: -0.0457 HU');
    expect(tidyMeasurementLine('Area: 1.5e-9 mm²')).toBe('Area: 0 mm²');
    expect(tidyMeasurementLine('Min: 2.5e3 HU')).toBe('Min: 2500 HU');
  });

  it('leaves the numbers the viewer writes itself as they are', () => {
    for (const line of ['46.7 mm', '1104 mm²', 'S: 1 I: 114', 'Max: 236 HU', '-1024 HU', '0.125 mm']) expect(tidyMeasurementLine(line)).toBe(line);
  });

  it('drops a line that holds no number yet', () => {
    expect(tidyMeasurementLine('Mean: NaN HU')).toBeNull();
    expect(tidyMeasurementLine('Area: Infinity mm²')).toBeNull();
    expect(tidyMeasurementLine('Max: -Infinity HU')).toBeNull();
    // A word that only contains the letters is not a missing number.
    expect(tidyMeasurementLine('NaNa 3 mm')).toBe('NaNa 3 mm');
  });
});

describe('studyTextOf (#154)', () => {
  it('reads patient ID, study and series description of a DICOM series', () => {
    expect(
      studyTextOf({ SeriesDescription: 'Recon 2: LUNG', instance: { PatientID: 'LUNG1-001', StudyDescription: 'CT THORAX' } }, false)
    ).toEqual({ patientId: 'LUNG1-001', studyDescription: 'CT THORAX', seriesDescription: 'Recon 2: LUNG' });
  });
  it('says "not in the file" for what the series does not record', () => {
    expect(studyTextOf({ instance: { PatientID: ' ' } }, false)).toEqual({
      patientId: 'not in the file',
      studyDescription: 'not in the file',
      seriesDescription: 'not in the file',
    });
  });
  it('a converted NIfTI / NRRD has none of them, whatever the converter wrote', () => {
    expect(studyTextOf({ SeriesDescription: 'ct.nii.gz', instance: { PatientID: 'TAMIAS-LOCAL', StudyDescription: 'ct.nii.gz' } }, true)).toEqual({
      patientId: 'not in the file',
      studyDescription: 'not in the file',
      seriesDescription: 'not in the file',
    });
  });
  it('is null without a series', () => {
    expect(studyTextOf(null, false)).toBeNull();
  });
});
