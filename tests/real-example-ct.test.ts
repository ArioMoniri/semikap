/**
 * The real example CT (issue #143): examples/real/chest_ct.nii.gz, a chest CT
 * derived from one CC BY 4.0 series of the public archive IDC by
 * scripts/build_real_example_ct.py. examples/real/SOURCES.json records the
 * series, the licence evidence, the derivation and the hashes.
 *
 * These tests read the committed file with the app's own NIfTI readers and
 * check: it is the recorded build, its grid and orientation follow from the
 * DICOM headers, the anatomy lies where the affine says, the values are
 * Hounsfield units, nothing in the file or the folder can name a person, and
 * the licence and attribution are written down. The last block runs the test
 * kit's threshold model on it through the app's inference code, so the numbers
 * to expect are on record.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readNiftiVolume } from '../src/lib/datasets/nifti-volume';
import { parseNiftiHeader } from '../src/lib/datasets/nifti-mask';
import { parseManifest } from '../src/lib/inference/manifest';
import { affineSpacing, axisCodes, modelInput } from '../src/lib/inference/orientation';
import { labelCounts, resampleNearest } from '../src/lib/inference/postprocess';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { slidingWindowInference } from '../src/lib/inference/sliding-window';
import { voxelToWorld } from '../src/lib/ohif/geometry';
import { guessModality } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti } from '../src/lib/ohif/volume-readers';

const DIR = 'examples/real';
const FILE = `${DIR}/chest_ct.nii.gz`;
const DESCRIP = 'CT chest, IDC Lung-PET-CT-Dx, CC BY 4.0, modified';

interface SourceImage {
  file: string;
  license: { short_name: string; url: string };
  attribution: { text: string; changes: string; dataset_citation: string };
  source: { collection_id: string; source_DOI: string; SeriesInstanceUID: string; crdc_series_uuid: string; instances: number };
  derived: {
    crop_rows: [number, number];
    crop_cols: [number, number];
    slab: [number, number];
    factor: number;
    dims: [number, number, number];
    spacing_mm: [number, number, number];
    affine_ras: number[][];
    bytes: number;
    sha256: string;
    sha256_nii: string;
  };
  source_dicom: {
    ImageOrientationPatient: number[];
    PixelSpacing: [number, number];
    Rows: number;
    Columns: number;
    slices: number;
    ImagePositionPatient_first: [number, number, number];
    ImagePositionPatient_last: [number, number, number];
    slice_spacing_mm: number;
    PatientIdentityRemoved: string;
  };
  idc: {
    series_index_row: Record<string, unknown>;
    series_licenses: Array<{ license_short_name: string; series: number }>;
    collection: { licenses: Array<{ license_short_name: string; series: number }>; series: number };
    retrieved: string;
    volume_geometry_index_row: { origin_patient: number[]; ImageOrientationPatient: number[]; slice_spacing_mm: number };
  };
  related: Array<{ license_short_name: string; shipped: boolean; SeriesInstanceUID: string }>;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const sourcesText = readFileSync(`${DIR}/SOURCES.json`, 'utf8');
const sources = JSON.parse(sourcesText) as { images: SourceImage[] };
const src = sources.images.find((i) => i.file === 'chest_ct.nii.gz')!;
const gz = new Uint8Array(readFileSync(FILE));
const nii = new Uint8Array(gunzipSync(gz));
const view = new DataView(nii.buffer, nii.byteOffset, nii.byteLength);
const [X, Y, Z] = src.derived.dims;
/** Hounsfield units, x fastest: voxel (i, j, k) is hu[i + X * (j + Y * k)]. */
const hu = new Int16Array(nii.buffer.slice(nii.byteOffset + 352, nii.byteOffset + 352 + X * Y * Z * 2));
const at = (i: number, j: number, k: number) => hu[i + X * (j + Y * k)]!;
const ascii = (from: number, length: number) =>
  new TextDecoder('latin1').decode(nii.subarray(from, from + length)).replace(/\0+$/, '');

/**
 * Why a header text could name a person, or null. Deliberately strict: dates, long digit runs
 * (identifiers, UIDs), ages, DICOM person-name carets, the collection's subject pseudonyms and
 * words that introduce such a value.
 */
function patientLike(text: string): string | null {
  const rules: Array<[RegExp, string]> = [
    [/\d{6,}/, 'a long digit run (date or identifier)'],
    [/\b\d{4}[-/.]\d{2}[-/.]\d{2}\b/, 'a date'],
    [/\d+(\.\d+){4,}/, 'a DICOM UID'],
    [/\^/, 'a DICOM person name'],
    [/\b\d{2,3}Y\b/, 'an age'],
    [/Lung_Dx|\b[A-Z]\d{4}\b/, 'a subject pseudonym of the collection'],
    [/patient|name|birth|\bdob\b|\bmrn\b|accession|physician|hospital|institution/i, 'a word that introduces an identifier'],
  ];
  for (const [re, why] of rules) if (re.test(text)) return why;
  return null;
}

describe('examples/real: sources and licence', () => {
  it('lists every image in the folder, and nothing but NIfTI, the record and the README is there', () => {
    const files = readdirSync(DIR).sort();
    expect(files).toEqual(['README.md', 'SOURCES.json', ...sources.images.map((i) => i.file)].sort());
    for (const f of files) {
      const head = readFileSync(`${DIR}/${f}`).subarray(128, 132).toString('latin1');
      expect(head, `${f} is a DICOM file`).not.toBe('DICM');
    }
  });

  it('every image has a CC BY 3.0 or 4.0 licence, read from the archive record of its own series', () => {
    for (const image of sources.images) {
      expect(image.license.short_name).toMatch(/^CC BY [34]\.0$/);
      expect(image.license.url).toBe(`https://creativecommons.org/licenses/by/${image.license.short_name.slice(-3)}/`);
      const row = image.idc.series_index_row;
      expect(row.SeriesInstanceUID).toBe(image.source.SeriesInstanceUID);
      expect(row.license_short_name).toBe(image.license.short_name);
      expect(row.source_DOI).toBe(image.source.source_DOI);
      expect(image.idc.series_licenses).toEqual([expect.objectContaining({ license_short_name: image.license.short_name, series: 1 })]);
      // One licence for the whole collection: no series of it is non-commercial or restricted.
      expect(image.idc.collection.licenses).toEqual([
        expect.objectContaining({ license_short_name: image.license.short_name, series: image.idc.collection.series }),
      ]);
      for (const r of image.related) {
        expect(r.license_short_name).toMatch(/^CC BY [34]\.0$/);
        expect(r.shipped).toBe(false);
      }
    }
  });

  it('the attribution names the collection, its DOI, the licence and the changes made', () => {
    const { text, changes, dataset_citation } = src.attribution;
    expect(text).toContain('Lung-PET-CT-Dx');
    expect(text).toContain('https://doi.org/10.7937/TCIA.2020.NNC2-0461');
    expect(text).toContain('CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)');
    expect(text).toContain(changes);
    expect(changes).toMatch(/^Changes were made: /);
    expect(dataset_citation).toContain('A Large-Scale CT and PET/CT Dataset for Lung Cancer Diagnosis');
    // Markdown wraps lines and marks quoted ones; compare the words.
    const readme = readFileSync(`${DIR}/README.md`, 'utf8').replace(/^> ?/gm, '').replace(/\s+/g, ' ');
    for (const part of [text, dataset_citation, src.derived.sha256, src.source.SeriesInstanceUID, 'scripts/build_real_example_ct.py']) {
      expect(readme, part).toContain(part);
    }
  });

  it('the build script builds the series and the crop this record describes', () => {
    const script = readFileSync('scripts/build_real_example_ct.py', 'utf8');
    const d = src.derived;
    for (const line of [
      `COLLECTION_ID = "${src.source.collection_id}"`,
      `SERIES_INSTANCE_UID = "${src.source.SeriesInstanceUID}"`,
      `CRDC_SERIES_UUID = "${src.source.crdc_series_uuid}"`,
      `INSTANCE_COUNT = ${src.source.instances}`,
      `CROP_ROWS = (${d.crop_rows.join(', ')})`,
      `CROP_COLS = (${d.crop_cols.join(', ')})`,
      `SLAB = (${d.slab.join(', ')})`,
      `FACTOR = ${d.factor}`,
      `DESCRIP = "${DESCRIP}"`,
    ]) {
      expect(script, line).toContain(`\n${line}\n`);
    }
  });
});

describe('examples/real: nothing that could name a person', () => {
  it('the check itself flags names, dates, ages, identifiers and UIDs, and passes plain descriptions', () => {
    // Made-up values in the shapes DICOM uses.
    for (const bad of ['DOE^JANE', '19630402', '1963-04-02', '067Y', 'Lung_Dx-X0000', 'X0000', 'Patient 7', '1.3.6.1.4.1.14519.5.2.1.6655']) {
      expect(patientLike(bad), bad).not.toBeNull();
    }
    for (const fine of ['', DESCRIP, 'CT abdomen, CC BY 4.0']) expect(patientLike(fine), fine).toBeNull();
  });

  it('the NIfTI free-text fields are empty, except a generic description', () => {
    const fields = { data_type: ascii(4, 10), db_name: ascii(14, 18), descrip: ascii(148, 80), aux_file: ascii(228, 24), intent_name: ascii(328, 16) };
    expect(fields).toEqual({ data_type: '', db_name: '', descrip: DESCRIP, aux_file: '', intent_name: '' });
    for (const [name, text] of Object.entries(fields)) expect(patientLike(text), name).toBeNull();
    // The unused bytes of those fields are zero too, not leftovers.
    for (const [from, length] of [[4, 10], [14, 18], [148 + DESCRIP.length, 80 - DESCRIP.length], [228, 24], [328, 16]] as const) {
      expect(nii.subarray(from, from + length).every((b) => b === 0)).toBe(true);
    }
  });

  it('the header has no other text and no extension block (where converters put DICOM tags)', () => {
    expect(view.getFloat32(108, true)).toBe(352); // voxels start right after the header
    expect([...nii.subarray(348, 352)]).toEqual([0, 0, 0, 0]); // "no extensions"
    expect(nii.length).toBe(352 + X * Y * Z * 2); // and nothing after the voxels
    const text = new TextDecoder('latin1').decode(nii.subarray(0, 352));
    expect(text.match(/[\x20-\x7e]{5,}/g)).toEqual([DESCRIP]);
  });

  it('the gzip container carries no file name, comment or time', () => {
    expect([gz[0], gz[1], gz[2]]).toEqual([0x1f, 0x8b, 8]);
    expect(gz[3]).toBe(0); // flags: no FNAME, FCOMMENT or FEXTRA
    expect([gz[4], gz[5], gz[6], gz[7]]).toEqual([0, 0, 0, 0]); // mtime
  });

  it('the record and the README hold public citation identifiers only', () => {
    const readme = readFileSync(`${DIR}/README.md`, 'utf8');
    for (const text of [sourcesText, readme]) {
      expect(text).not.toMatch(/Lung_Dx/);
      expect(text).not.toMatch(/"Patient(ID|Name|BirthDate)"\s*:/);
    }
    expect(Object.keys(src.idc.series_index_row)).not.toContain('PatientID');
    // The archive's own statement that the source headers were de-identified.
    expect(src.source_dicom.PatientIdentityRemoved).toBe('YES');
  });

  it('no key of the record is about the person or the day of the examination', () => {
    const PERSONAL = /age|sex|birth|date|time|weight|size$|ethnic|institution|station|operator|physician|referring|accession/i;
    // Keys that match by spelling only: the list of images, DICOM geometry and image type, a package note.
    const ALLOWED = new Set([
      'images',
      'ImageOrientationPatient',
      'ImagePositionPatient_first',
      'ImagePositionPatient_last',
      'consistent_image_dimensions',
      'ImageType',
      'index_package',
    ]);
    const keys: string[] = [];
    const values: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${path}[${i}]`));
      else if (node !== null && typeof node === 'object') {
        for (const [k, v] of Object.entries(node)) {
          keys.push(k);
          if (PERSONAL.test(k) && !ALLOWED.has(k)) throw new Error(`SOURCES.json: "${path}.${k}" looks like a field about a person`);
          walk(v, `${path}.${k}`);
        }
      } else if (typeof node === 'string') values.push(node);
    };
    walk(sources, '');
    // The walk reached the archive rows, and every allowed key is still in use.
    expect(keys).toContain('license_short_name');
    for (const k of ALLOWED) expect(keys, k).toContain(k);
    for (const k of ['PatientID', 'PatientAge', 'PatientSex', 'StudyDate', 'SeriesDate']) expect(keys).not.toContain(k);
    // The same test catches each kind of field it is meant to catch.
    for (const k of ['PatientAge', 'PatientSex', 'PatientBirthDate', 'StudyDate', 'AcquisitionTime', 'PatientWeight', 'PatientSize', 'EthnicGroup', 'InstitutionName', 'StationName', 'OperatorsName', 'ReferringPhysicianName', 'AccessionNumber']) {
      expect(PERSONAL.test(k), k).toBe(true);
    }
    // No value is a DICOM age, and the only calendar date is the day the record was read.
    expect(values.filter((v) => /^\d{3}[DWMY]$/.test(v))).toEqual([]);
    expect(values.filter((v) => /^\d{4}-?\d{2}-?\d{2}$/.test(v))).toEqual([src.idc.retrieved]);
  });

  it('the README says no more about the person than "an adult"', () => {
    const readme = readFileSync(`${DIR}/README.md`, 'utf8');
    expect(readme).toMatch(/\ban adult\b/);
    // The day the archive was read is the one date in it.
    const text = readme.replace(`read on ${src.idc.retrieved}`, '');
    expect(text).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b|\b(19|20)\d{6}\b/); // a date
    expect(text).not.toMatch(/\b\d{1,3}[- ]?(y|yo|yrs?|years?)\b|\b0\d{2}Y\b|year[- ]old|\baged?\b/i); // an age
    expect(text).not.toMatch(/\b(fe)?male\b|\bwom[ae]n\b|\bm[ae]n\b|\b(she|he|her|his)\b|\bsex\b|\bgender\b/i); // sex
    expect(text).not.toMatch(/\b(kg|lbs?)\b|\bweigh|ethnic|\bphysician\b|\boperator\b/i); // weight, ethnicity, staff
  });
});

describe('examples/real/chest_ct.nii.gz', () => {
  it('is the recorded build and small enough to ship with the app', () => {
    expect(sha256(gz)).toBe(src.derived.sha256);
    expect(sha256(gz)).toBe('c128ef26a830ae19bd38961d3aaca094cca5976f37fb0ee0d14f397e4bf8d6e2');
    expect(sha256(nii)).toBe(src.derived.sha256_nii);
    expect(statSync(FILE).size).toBe(src.derived.bytes);
    expect(statSync(FILE).size).toBeLessThanOrEqual(2.5 * 1024 * 1024);
  });

  it('is a NIfTI-1 volume of int16 Hounsfield units with no intensity scaling', () => {
    const h = parseNiftiHeader(nii);
    expect(h.dims).toEqual([256, 196, 41]);
    expect(h.dims).toEqual(src.derived.dims);
    expect(h.datatype).toBe(4); // int16
    expect(view.getInt16(72, true)).toBe(16);
    expect(view.getFloat32(112, true)).toBe(1); // scl_slope
    expect(view.getFloat32(116, true)).toBe(0); // scl_inter
    expect(nii[123]).toBe(2); // millimetres
    expect(ascii(344, 4)).toBe('n+1');
  });

  it('opens with the app readers as a CT on a 1.32 × 1.32 × 5 mm grid, axes left, posterior, superior', async () => {
    const vol = await readNifti(gz);
    expect(vol.dims).toEqual([256, 196, 41]);
    expect(vol.voxels).toBeInstanceOf(Int16Array);
    expect(sha256(new Uint8Array(vol.voxels.buffer, vol.voxels.byteOffset, vol.voxels.byteLength))).toBe(sha256(new Uint8Array(hu.buffer)));
    expect(guessModality(vol.voxels, 'chest_ct.nii.gz')).toBe('CT');
    // As converted from axial DICOM: i to the patient's left, j to posterior, k to the head.
    expect(axisCodes(vol.affineRas)).toBe('LPS');
    const spacing = affineSpacing(vol.affineRas);
    [1.316406, 1.316406, 5].forEach((mm, a) => expect(spacing[a]).toBeCloseTo(mm, 5));

    const batch = await readNiftiVolume(gz);
    expect(batch.dims).toEqual([256, 196, 41]);
    expect(batch.voxels).toBeInstanceOf(Int16Array);
    [1.316406, 1.316406, 5].forEach((mm, a) => expect(batch.spacing[a]).toBeCloseTo(mm, 5));
  });

  it('has the grid the DICOM headers give for the stated crop, slab and 2 × 2 averaging', async () => {
    const dcm = src.source_dicom;
    const { crop_rows, crop_cols, slab, factor } = src.derived;
    // The archive's own geometry record agrees with the headers the build read.
    expect(dcm.ImageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
    expect(src.idc.volume_geometry_index_row.ImageOrientationPatient).toEqual(dcm.ImageOrientationPatient);
    expect(src.idc.volume_geometry_index_row.origin_patient).toEqual(dcm.ImagePositionPatient_first);
    expect(src.idc.volume_geometry_index_row.slice_spacing_mm).toBe(dcm.slice_spacing_mm);
    expect(dcm.ImagePositionPatient_last[2] - dcm.ImagePositionPatient_first[2]).toBeCloseTo((dcm.slices - 1) * dcm.slice_spacing_mm, 6);

    expect([X, Y, Z]).toEqual([(crop_cols[1] - crop_cols[0]) / factor, (crop_rows[1] - crop_rows[0]) / factor, slab[1] - slab[0]]);
    expect(crop_rows[1]).toBeLessThanOrEqual(dcm.Rows);
    expect(crop_cols[1]).toBeLessThanOrEqual(dcm.Columns);
    expect(slab[1]).toBeLessThanOrEqual(dcm.slices);

    // DICOM patient coordinates are LPS: x to the left, y to posterior, z to the head. PixelSpacing is
    // (between rows, between columns). The first output voxel is the middle of its 2 × 2 block.
    const [rowMm, colMm] = dcm.PixelSpacing;
    const [x0, y0, z0] = dcm.ImagePositionPatient_first;
    const firstLps = [
      x0 + (crop_cols[0] + (factor - 1) / 2) * colMm,
      y0 + (crop_rows[0] + (factor - 1) / 2) * rowMm,
      z0 + slab[0] * dcm.slice_spacing_mm,
    ];
    const want = [
      [-factor * colMm, 0, 0, -firstLps[0]!],
      [0, -factor * rowMm, 0, -firstLps[1]!],
      [0, 0, dcm.slice_spacing_mm, firstLps[2]!],
      [0, 0, 0, 1],
    ];
    const vol = await readNifti(gz);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        expect(vol.affineRas[r]![c], `sform [${r}][${c}]`).toBeCloseTo(want[r]![c]!, 4);
        expect(src.derived.affine_ras[r]![c], `record [${r}][${c}]`).toBeCloseTo(want[r]![c]!, 6);
      }
    }
    // The last voxel lands on the last kept DICOM slice, half a source pixel inside the crop.
    const last = voxelToWorld(vol.affineRas, [X - 1, Y - 1, Z - 1]);
    expect(-last[0]).toBeCloseTo(x0 + (crop_cols[1] - 1 - 0.5) * colMm, 3);
    expect(-last[1]).toBeCloseTo(y0 + (crop_rows[1] - 1 - 0.5) * rowMm, 3);
    expect(last[2]).toBeCloseTo(z0 + (slab[1] - 1) * dcm.slice_spacing_mm, 4);

    // qform says the same as sform: a half turn about z (x = -i, y = -j, z = +k), qfac +1.
    expect([76, 80, 84, 88].map((o) => view.getFloat32(o, true))).toEqual([1, ...[colMm * factor, rowMm * factor, 5].map(Math.fround)]);
    expect([252, 254].map((o) => view.getInt16(o, true))).toEqual([1, 1]);
    expect([256, 260, 264].map((o) => view.getFloat32(o, true))).toEqual([0, 0, 1]);
    [268, 272, 276].forEach((o, a) => expect(view.getFloat32(o, true)).toBeCloseTo(want[a]![3]!, 4));
  });

  it('shows the anatomy where the affine says: spine at the back, heart on the left, lungs above the liver', async () => {
    const { affineRas } = await readNifti(gz);
    /** RAS centroid (mm) of the voxels of slice k inside a box that satisfy `keep`, with their count. */
    const centroid = (k: number, box: [number, number, number, number], keep: (v: number) => boolean) => {
      const [i0, i1, j0, j1] = box;
      let n = 0;
      const sum = [0, 0, 0];
      for (let j = j0; j < j1; j++) {
        for (let i = i0; i < i1; i++) {
          if (!keep(at(i, j, k))) continue;
          const w = voxelToWorld(affineRas, [i, j, k]);
          sum[0]! += w[0];
          sum[1]! += w[1];
          sum[2]! += w[2];
          n++;
        }
      }
      return { n, ras: sum.map((s) => s / n) };
    };
    // Landmarks of this image, found by looking at it (scratch previews of the build script).
    const thorax: [number, number, number, number] = [60, 196, 40, 150];
    const centre = voxelToWorld(affineRas, [127.5, 97.5, 20]);

    // Spine: in the mid slice, bone near the midline is mostly vertebra, behind the centre (RAS y is anterior).
    const bone = centroid(20, [108, 148, 0, Y], (v) => v > 300);
    expect(bone.n).toBeGreaterThan(100);
    expect(bone.ras[1]!).toBeLessThan(centre[1] - 30);

    // Heart: at its level the soft tissue of the chest lies to the patient's left (RAS x is right).
    const heart = centroid(12, thorax, (v) => v >= 0 && v < 400);
    expect(heart.n).toBeGreaterThan(5000);
    expect(heart.ras[0]!).toBeLessThan(centre[0] - 15);

    // Lungs above the liver: the lowest slices are filled by the liver and stomach, higher ones by lung.
    const airShare = (k: number) => centroid(k, thorax, (v) => v < -500).n / ((196 - 60) * (150 - 40));
    expect(airShare(2)).toBeLessThan(0.05);
    expect(airShare(25)).toBeGreaterThan(0.3);
    expect(voxelToWorld(affineRas, [0, 0, 25])[2]).toBeGreaterThan(voxelToWorld(affineRas, [0, 0, 2])[2]);
  });

  it('has plausible Hounsfield values: air, lung, fat, soft tissue, contrast and bone', () => {
    let min = Infinity;
    let max = -Infinity;
    for (const v of hu) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    expect(min).toBe(-1024); // padding and the air around the body
    expect(max).toBeGreaterThan(1500); // dense bone and undiluted contrast
    expect(max).toBeLessThanOrEqual(3071);
    const share = (lo: number, hi: number) => hu.filter((v) => v >= lo && v < hi).length / hu.length;
    expect(share(-1024, -900)).toBeGreaterThan(0.2); // air: below -900 HU
    expect(share(-950, -700)).toBeGreaterThan(0.05); // aerated lung
    expect(share(-130, -70)).toBeGreaterThan(0.05); // fat
    expect(share(0, 100)).toBeGreaterThan(0.15); // muscle, liver, unenhanced blood
    expect(share(150, 300)).toBeGreaterThan(0.02); // enhanced vessels and heart chambers, spongy bone
    expect(share(300, 4000)).toBeGreaterThan(0.005); // bone: above 300 HU
    expect(share(300, 4000)).toBeLessThan(0.03);
    // Liver in the lowest slice, patient's right: enhanced soft tissue, not air or bone.
    const liver = [];
    for (let j = 80; j < 110; j++) for (let i = 40; i < 80; i++) liver.push(at(i, j, 0));
    const mean = liver.reduce((a, b) => a + b, 0) / liver.length;
    expect(mean).toBeGreaterThan(60);
    expect(mean).toBeLessThan(160);
  });
});

/**
 * The test kit's threshold graph (examples/threshold_seg.onnx: label 1 where the normalised
 * input exceeds 0.5) on the real CT, through the same steps as the inference worker:
 * orient, resample and normalise per the manifest, sliding window, back to the image grid,
 * count. Expected numbers for whoever makes this the app's shipped example.
 */
describe('threshold test model on the real CT', () => {
  const read = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;

  async function run(rawManifest: Record<string, unknown>) {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    // In Node the runtime cannot fetch its binary; hand it over (the app serves the same file).
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    const onnx = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));
    const manifest = parseManifest({ ...rawManifest, sha256: sha256(onnx) });
    if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
    const session = await ort.InferenceSession.create(onnx, { executionProviders: ['wasm'] });
    const vol = await readNifti(gz);
    const input = modelInput(vol, manifest.orientation ?? 'native');
    const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
    const sw = await slidingWindowInference(session, pre.data, pre.dims, { patch: manifest.inference.patch, overlap: manifest.inference.overlap });
    const counts = labelCounts(resampleNearest(sw.mask, sw.dims, input.dims));
    const voxelMl = input.spacing[0] * input.spacing[1] * input.spacing[2] / 1000;
    const marked = counts[1] ?? 0;
    return { grid: pre.dims, marked, mL: marked * voxelMl, share: marked / hu.length };
  }

  it('with its own manifest (1 mm grid, min-max 0 to 255) marks bone and contrast: 108,414 voxels, 939.4 mL', async () => {
    // The manifest maps 127.5 HU to 0.5, so the model marks what is denser than that after
    // resampling to 1 mm: bone, the contrast-filled heart chambers and vessels. Not empty, not everything.
    const r = await run(read('examples/threshold_seg.json'));
    expect(r.grid).toEqual([337, 258, 205]);
    expect(r.marked).toBe(108_414);
    expect(r.mL).toBeCloseTo(939.4, 1);
    expect(r.share).toBeCloseTo(0.0527, 4);
  }, 120_000);

  it('on its own grid with a 150 HU window marks exactly the voxels over 150 HU: 89,644 voxels, 776.7 mL', async () => {
    // What a manifest for this image as the shipped example would say: its own spacing (no
    // resampling), the window of examples/offline/threshold_demo.json, and a 32-slice patch.
    // A 64-slice patch, taller than the 41 slices, gives the same voxels since #148
    // (tests/sliding-window-real-images.test.ts).
    const demo = read('examples/offline/threshold_demo.json');
    const r = await run({ ...demo, spacing: src.derived.spacing_mm, inference: { type: 'sliding_window', patch: [64, 64, 32], overlap: 0.25 } });
    expect(r.grid).toEqual([256, 196, 41]);
    expect(r.marked).toBe(hu.filter((v) => v > 150).length);
    expect(r.marked).toBe(89_644);
    expect(r.mL).toBeCloseTo(776.7, 1);
    expect(r.share).toBeCloseTo(0.0436, 4);
  }, 120_000);
});
