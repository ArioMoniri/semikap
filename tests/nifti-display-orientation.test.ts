import { describe, expect, it } from 'vitest';
import * as dcmjsNs from 'dcmjs';
import { displayAxisCode, displayReorders, displayVolume, volumeToDicomSeries } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { prepareLocalStudy } from '../src/lib/ohif/local-study';
import { contentUids } from '../src/lib/ohif/uids';
import type { Affine } from '../src/lib/ohif/geometry';

/**
 * Issue #150: which way up a NIfTI opens. OHIF's default (stack) viewport
 * draws a DICOM slice as stored, column index to the right and row index
 * down, and names the screen edges from ImageOrientationPatient: the right
 * edge is the row direction, the bottom edge the column direction. So the
 * orientation the viewer is given is the IOP of the converted series, and
 * the markers it shows follow from it (see `markers` below).
 *
 * The volumes here are made-up tiny arrays: each voxel holds its own file
 * index + 1, which is the hand-computed ground truth for the voxel-exact
 * check (allowed for unit tests by the real-images rule; the real CT is
 * covered by tests/export-source-grid.test.ts and e2e/nifti-orientation.spec.ts).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dcmjs = dcmjsNs as any;

function readBack(bytes: Uint8Array) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(dcmjs.data.DicomMessage.readFile(ab).dict);
}

/** Anatomical letter of an LPS direction (its largest component). */
function letter(d: number[]): string {
  const a = d.map(Math.abs);
  const m = a.indexOf(Math.max(...a));
  return [['R', 'L'], ['A', 'P'], ['I', 'S']][m]![d[m]! > 0 ? 1 : 0]!;
}

/** Top and left orientation markers of a stack viewport showing a slice with this IOP. */
function markers(iop: number[]): { top: string; left: string } {
  const row = iop.slice(0, 3);
  const col = iop.slice(3, 6);
  return { top: letter(col.map((v) => -v)), left: letter(row.map((v) => -v)) };
}

function inv3(m: number[][]): number[][] {
  const [a, b, c] = m[0]!;
  const [d, e, f] = m[1]!;
  const [g, h, i] = m[2]!;
  const A = e! * i! - f! * h!;
  const B = -(d! * i! - f! * g!);
  const C = d! * h! - e! * g!;
  const det = a! * A + b! * B + c! * C;
  return [
    [A / det, -(b! * i! - c! * h!) / det, (b! * f! - c! * e!) / det],
    [B / det, (a! * i! - c! * g!) / det, -(a! * f! - c! * d!) / det],
    [C / det, -(a! * h! - b! * g!) / det, (a! * e! - b! * d!) / det],
  ];
}

/** Affine from its three voxel-axis columns (RAS mm per voxel) and an origin. */
function affine(ci: number[], cj: number[], ck: number[], o: number[] = [-10, 20, -30]): Affine {
  return [0, 1, 2].map((r) => [ci[r]!, cj[r]!, ck[r]!, o[r]!]).concat([[0, 0, 0, 1]]);
}

const DIMS: [number, number, number] = [4, 3, 5];
function idsVolume(affineRas: Affine, dims = DIMS): ScalarVolume {
  const n = dims[0] * dims[1] * dims[2];
  return { voxels: Int16Array.from({ length: n }, (_, v) => v + 1), dims, affineRas };
}

let u = 0;
const uid = () => `2.25.${++u}`;

/**
 * Every stored pixel of every converted instance: its patient position from
 * the DICOM geometry, mapped back through the file affine, must land exactly
 * on a file voxel and the pixel must hold that voxel's value.
 */
function expectVoxelExact(vol: ScalarVolume) {
  const series = volumeToDicomSeries(vol, { name: 'x.nii', uid, modality: 'CT' });
  const lin = vol.affineRas.slice(0, 3).map((r) => r.slice(0, 3));
  const inv = inv3(lin);
  const seen = new Set<number>();
  for (const inst of series.instances) {
    const ds = readBack(inst.bytes);
    const iop = ds.ImageOrientationPatient as number[];
    const ps = ds.PixelSpacing as number[];
    const ipp = ds.ImagePositionPatient as number[];
    const px = new Int16Array(ds.PixelData[0]);
    for (let r = 0; r < ds.Rows; r++) {
      for (let c = 0; c < ds.Columns; c++) {
        const lps = [0, 1, 2].map((a) => ipp[a]! + c * ps[1]! * iop[a]! + r * ps[0]! * iop[3 + a]!);
        const ras = [-lps[0]!, -lps[1]!, lps[2]!].map((v, a) => v - vol.affineRas[a]![3]!);
        const ijk = inv.map((row) => row[0]! * ras[0]! + row[1]! * ras[1]! + row[2]! * ras[2]!);
        const near = ijk.map((x) => Math.round(x));
        ijk.forEach((x, a) => expect(Math.abs(x - near[a]!)).toBeLessThan(1e-3));
        const v = near[0]! + vol.dims[0] * (near[1]! + vol.dims[1] * near[2]!);
        expect(px[r * ds.Columns + c]).toBe(v + 1);
        seen.add(v);
      }
    }
  }
  // A bijection: every file voxel is shown exactly once.
  expect(seen.size).toBe(vol.voxels.length);
  return series;
}

const deg = Math.PI / 180;
const rotZ = (t: number) => [
  [Math.cos(t), -Math.sin(t), 0],
  [Math.sin(t), Math.cos(t), 0],
  [0, 0, 1],
];
const rotX = (t: number) => [
  [1, 0, 0],
  [0, Math.cos(t), -Math.sin(t)],
  [0, Math.sin(t), Math.cos(t)],
];
const mul = (a: number[][], b: number[][]) => a.map((row) => [0, 1, 2].map((c) => row.reduce((s, v, k) => s + v * b[k]![c]!, 0)));
const oblique = mul(mul(rotZ(12 * deg), rotX(8 * deg)), [
  [0.7, 0, 0],
  [0, 0.8, 0],
  [0, 0, 2],
]);

const AXIAL = { top: 'A', left: 'R' };
const CORONAL = { top: 'S', left: 'R' };
const SAGITTAL = { top: 'S', left: 'A' };

const CASES: { name: string; affineRas: Affine; code: string; plane: string; shown: { top: string; left: string } }[] = [
  { name: 'RAS (CT_AVM, most converters)', affineRas: affine([0.7, 0, 0], [0, 0.8, 0], [0, 0, 2]), code: 'RAS', plane: 'AXIAL', shown: AXIAL },
  { name: 'LAS (FSL radiological)', affineRas: affine([-0.7, 0, 0], [0, 0.8, 0], [0, 0, 2]), code: 'LAS', plane: 'AXIAL', shown: AXIAL },
  { name: 'LPS (DICOM order, chest CT)', affineRas: affine([-0.7, 0, 0], [0, -0.8, 0], [0, 0, 2]), code: 'LPS', plane: 'AXIAL', shown: AXIAL },
  { name: 'RPI', affineRas: affine([0.7, 0, 0], [0, -0.8, 0], [0, 0, -2]), code: 'RPI', plane: 'AXIAL', shown: AXIAL },
  { name: 'ARS (in-plane axes swapped)', affineRas: affine([0, 0.7, 0], [0.8, 0, 0], [0, 0, 2]), code: 'ARS', plane: 'AXIAL', shown: AXIAL },
  { name: 'RSA (coronal slices)', affineRas: affine([0.7, 0, 0], [0, 0, 0.8], [0, 2, 0]), code: 'RSA', plane: 'CORONAL', shown: CORONAL },
  { name: 'ASL (sagittal slices)', affineRas: affine([0, 0.7, 0], [0, 0, 0.8], [-2, 0, 0]), code: 'ASL', plane: 'SAGITTAL', shown: SAGITTAL },
  {
    name: 'oblique RAS (12° about z, 8° about x)',
    affineRas: affine(
      oblique.map((r) => r[0]!),
      oblique.map((r) => r[1]!),
      oblique.map((r) => r[2]!)
    ),
    code: 'RAS',
    plane: 'AXIAL',
    shown: AXIAL,
  },
];

describe('orientation the viewer is given for a NIfTI', () => {
  for (const c of CASES) {
    it(`${c.name}: opens ${c.shown.top} at the top and ${c.shown.left} on screen left, voxel-exact`, () => {
      const series = expectVoxelExact(idsVolume(c.affineRas));
      const md = series.instances[0]!.metadata;
      expect(markers(md.ImageOrientationPatient as number[])).toEqual(c.shown);
      // The file's slice axis is kept: an axial file opens axial, a coronal one coronal.
      expect((md.ImageType as string[])[2]).toBe(c.plane);
      // Reordered only when the file is not already in display order.
      expect(displayReorders(c.affineRas)).toBe(c.code !== displayAxisCode(c.affineRas));
    });
  }

  it('the display order keeps the slice axis and its direction', () => {
    expect(displayAxisCode(CASES[0]!.affineRas)).toBe('LPS');
    expect(displayAxisCode(CASES[3]!.affineRas)).toBe('LPI');
    expect(displayAxisCode(CASES[5]!.affineRas)).toBe('LIA');
    expect(displayAxisCode(CASES[6]!.affineRas)).toBe('PIL');
  });

  it('leaves a file already in display order untouched (same object, same voxels)', () => {
    const vol = idsVolume(CASES[2]!.affineRas);
    expect(displayVolume(vol)).toBe(vol);
    const ras = idsVolume(CASES[0]!.affineRas);
    const shown = displayVolume(ras);
    expect(shown.voxels).toBeInstanceOf(Int16Array);
    expect(shown.voxels).not.toBe(ras.voxels);
    expect(ras.voxels[0]).toBe(1); // the source is not modified
  });
});

/** NIfTI-1 bytes (int16) with only a qform or only an sform. */
function niftiBytes(dims: [number, number, number], header: { qform?: { b: number; c: number; d: number; qfac: number; offset: number[] }; sform?: Affine }, pixdim = [0.7, 0.8, 2]) {
  const n = dims[0] * dims[1] * dims[2];
  const buf = new ArrayBuffer(352 + 2 * n);
  const v = new DataView(buf);
  v.setInt32(0, 348, true);
  [3, ...dims, 1, 1, 1, 1].forEach((d, i) => v.setInt16(40 + 2 * i, d, true));
  v.setInt16(70, 4, true); // int16
  v.setInt16(72, 16, true);
  [header.qform?.qfac ?? 1, ...pixdim].forEach((p, i) => v.setFloat32(76 + 4 * i, p, true));
  v.setFloat32(108, 352, true);
  if (header.qform) {
    v.setInt16(252, 1, true);
    [header.qform.b, header.qform.c, header.qform.d, ...header.qform.offset].forEach((x, i) => v.setFloat32(256 + 4 * i, x, true));
  }
  if (header.sform) {
    v.setInt16(254, 1, true);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) v.setFloat32(280 + 16 * r + 4 * c, header.sform[r]![c]!, true);
  }
  v.setUint8(344, 0x6e); // "n+1"
  v.setUint8(345, 0x2b);
  v.setUint8(346, 0x31);
  for (let i = 0; i < n; i++) v.setInt16(352 + 2 * i, i + 1, true);
  return new Uint8Array(buf);
}

describe('qform-only and sform-only headers', () => {
  it('qform only (identity rotation, qfac -1: RAI) opens A top / R left, voxel-exact', async () => {
    const vol = await readNifti(niftiBytes(DIMS, { qform: { b: 0, c: 0, d: 0, qfac: -1, offset: [5, 6, 7] } }));
    expect(displayReorders(vol.affineRas)).toBe(true);
    const series = expectVoxelExact(vol);
    expect(markers(series.instances[0]!.metadata.ImageOrientationPatient as number[])).toEqual(AXIAL);
  });

  it('sform only (LAS) opens A top / R left, voxel-exact', async () => {
    const vol = await readNifti(niftiBytes(DIMS, { sform: affine([-0.7, 0, 0], [0, 0.8, 0], [0, 0, 2]) }));
    expect(vol.affineRas[0]![0]).toBeCloseTo(-0.7, 6);
    const series = expectVoxelExact(vol);
    expect(markers(series.instances[0]!.metadata.ImageOrientationPatient as number[])).toEqual(AXIAL);
  });
});

describe('UIDs of reordered files', () => {
  const urls = () => {
    let i = 0;
    return (_: Uint8Array) => `blob:test/${++i}`;
  };

  it('a file that is reordered gets UIDs unlike those of the old file-order conversion', async () => {
    const bytes = niftiBytes(DIMS, { sform: affine([0.7, 0, 0], [0, 0.8, 0], [0, 0, 2]) });
    const s = await prepareLocalStudy([{ name: 'a.nii', bytes }], { createUrl: urls(), modality: 'CT' });
    const old = await contentUids(bytes, 3 + DIMS[2], 'CT');
    expect(s.studyInstanceUIDs[0]).not.toBe(old[0]);
    expect(s.seriesInstanceUIDs[0]).not.toBe(old[1]);
    // The source is kept in file order for models and exports.
    expect(s.sourceVolumes[s.seriesInstanceUIDs[0]!]!.voxels[0]).toBe(1);
  });

  it('a file already in display order keeps its UIDs (earlier DICOM-SEG exports still match)', async () => {
    const bytes = niftiBytes(DIMS, { sform: affine([-0.7, 0, 0], [0, -0.8, 0], [0, 0, 2]) });
    const s = await prepareLocalStudy([{ name: 'a.nii', bytes }], { createUrl: urls(), modality: 'CT' });
    const old = await contentUids(bytes, 3 + DIMS[2], 'CT');
    expect(s.studyInstanceUIDs[0]).toBe(old[0]);
    expect(s.seriesInstanceUIDs[0]).toBe(old[1]);
  });
});

/**
 * The real CT (examples/CT_AVM.nii.gz, RAS: i to the patient's right, j to
 * anterior), converted as the app converts it and read back the way OHIF and
 * the bridge read it: SAM point prompts, the slice the SAM encoder gets, a
 * mask written on that slice and its NIfTI export must all hit the same file
 * voxel. The voxel was chosen by reading the file: a vessel (value 448.35) at
 * file voxel (92, 22, 77) whose left-right, front-back and 180°-turned mirror
 * voxels are all 0.
 */
describe('CT_AVM: prompts, slices, masks and export after the display reorder', { timeout: 60_000 }, () => {
  const target: [number, number, number] = [92, 22, 77];

  async function displayed() {
    const { readFileSync } = await import('node:fs');
    const { assembleVolume } = await import('../src/lib/ohif/bridge-core');
    const { cross: crossV, dot: dotV } = await import('../src/lib/ohif/geometry');
    const vol = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
    const series = volumeToDicomSeries(vol, { name: 'CT_AVM.nii.gz', uid, modality: 'CT' });
    const slices = series.instances.map((inst) => {
      const ds = readBack(inst.bytes);
      const iop = ds.ImageOrientationPatient as number[];
      return {
        plane: {
          imagePositionPatient: ds.ImagePositionPatient,
          rowCosines: iop.slice(0, 3),
          columnCosines: iop.slice(3, 6),
          rowPixelSpacing: ds.PixelSpacing[0],
          columnPixelSpacing: ds.PixelSpacing[1],
          rows: ds.Rows,
          columns: ds.Columns,
        },
        pixels: ds.PixelRepresentation ? new Int16Array(ds.PixelData[0]) : new Uint16Array(ds.PixelData[0]),
        prescaled: false,
        slope: Number(ds.RescaleSlope),
        intercept: Number(ds.RescaleIntercept),
      };
    });
    // OHIF's order: descending along the slice normal (head first for an axial CT).
    const n = crossV(slices[0]!.plane.rowCosines, slices[0]!.plane.columnCosines);
    slices.sort((a, b) => dotV(b.plane.imagePositionPatient, n) - dotV(a.plane.imagePositionPatient, n));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { vol, display: assembleVolume(slices as any) };
  }

  it('a point prompt on the vessel reaches the SAM encoder on the vessel, and its mask exports onto the same file voxel', async () => {
    const { annotationsToPrompts } = await import('../src/lib/ohif/bridge-core');
    const { planeFromCamera, extractPlane, samPromptsForPlane, insertPlane } = await import('../src/lib/ohif/planes');
    const { maskForExport } = await import('../src/lib/export/mask-grid');
    const { voxelToWorld, affineRasToLps } = await import('../src/lib/ohif/geometry');
    const { vol, display } = await displayed();
    const at = (ijk: number[]) => vol.voxels[ijk[0]! + vol.dims[0] * (ijk[1]! + vol.dims[1] * ijk[2]!)]!;
    expect(Math.round(at(target))).toBe(448);
    const world = voxelToWorld(affineRasToLps(vol.affineRas), target);

    // A Probe on the vessel, in patient coordinates, as OHIF stores it.
    const prompts = annotationsToPrompts([{ annotationUID: 'p', metadata: { toolName: 'Probe' }, data: { handles: { points: [world] } } }], display);
    expect(prompts).toHaveLength(1);
    // The axial view (camera normal -z in LPS, as OHIF's axial viewports).
    const plane = planeFromCamera(display, [0, 0, -1], world)!;
    expect(plane.orientation).toBe('axial');
    const image = extractPlane(display, plane);
    const sam = samPromptsForPlane(prompts, plane);
    expect(sam).toHaveLength(1);
    const xy = (sam[0] as { xy: [number, number] }).xy;
    // The encoder input holds the vessel at the prompt's pixel.
    expect(image.pixels[xy[0] + image.width * xy[1]]!).toBeCloseTo(at(target), 1);

    // A one-pixel SAM mask there, written into the viewer's labelmap and exported.
    const labels = new Uint8Array(display.voxels.length);
    const mask = new Uint8Array(image.width * image.height);
    mask[xy[0] + image.width * xy[1]] = 1;
    insertPlane(labels, display.dims, plane, mask);
    const out = maskForExport({ labels, ...display }, vol);
    expect(out.affineRas).toEqual(vol.affineRas);
    const hits: number[] = [];
    out.labels.forEach((v, i) => v && hits.push(i));
    expect(hits).toEqual([target[0] + vol.dims[0] * (target[1] + vol.dims[1] * target[2])]);
  });

  it('a length measured on the displayed slice equals the distance in the file, in mm', async () => {
    const { voxelToWorld, geometryToAffine } = await import('../src/lib/ohif/geometry');
    const { vol, display } = await displayed();
    // Two pixel centres 100 columns and 50 rows apart on one displayed slice.
    const lps = geometryToAffine(display);
    const a = voxelToWorld(lps, [20, 30, 70]);
    const b = voxelToWorld(lps, [120, 80, 70]);
    const mm = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    // File spacing: |i| = 0.719943 mm, |j| = 0.720914 mm (sform columns).
    const si = Math.hypot(...[0, 1, 2].map((r) => vol.affineRas[r]![0]!));
    const sj = Math.hypot(...[0, 1, 2].map((r) => vol.affineRas[r]![1]!));
    expect(mm).toBeCloseTo(Math.hypot(100 * si, 50 * sj), 3);
  });

  it('the shown slice number counts the file slices from the head (slice 78 of 154 is file k = 76)', async () => {
    const { worldToVoxel } = await import('../src/lib/ohif/bridge-core');
    const { voxelToWorld, affineRasToLps } = await import('../src/lib/ohif/geometry');
    const { vol, display } = await displayed();
    // The display keeps the file's slices; OHIF lists them head first, so
    // display index d is file slice 153 - d, exactly as before the reorder.
    for (const k of [0, 76, 77, 153]) {
      const d = worldToVoxel(display, voxelToWorld(affineRasToLps(vol.affineRas), [10, 10, k]))[2];
      expect(Math.round(d * 1e6) / 1e6 + 0).toBe(153 - k);
    }
  });
});
