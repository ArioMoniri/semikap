#!/usr/bin/env node
/**
 * Generate examples/offline/synthetic_ct.nii.gz: a small synthetic CT-like
 * phantom of the upper abdomen that ships with the app, so the first-run
 * example opens with no network.
 *
 * It is drawn from ellipsoids and cylinders with plausible Hounsfield values
 * (air, fat, soft tissue, liver, spleen, kidneys, contrast-filled aorta,
 * vertebra, ribs, lung bases, bowel gas) plus a little seeded noise inside the
 * body. Nothing comes from a patient or a scanner. Deterministic: the same
 * script always gives the same voxels (tests/example-phantom.test.ts).
 *
 * Run: node scripts/make-example-phantom.mjs           (writes the file)
 *      node scripts/make-example-phantom.mjs --check   (fails if it differs)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * Grid and spacing (mm). As in a NIfTI converted from axial DICOM: i runs to the
 * patient's left, j to posterior, k to superior, so viewers show anterior up.
 */
export const PHANTOM = {
  dims: /** @type {[number, number, number]} */ ([112, 112, 56]),
  spacing: /** @type {[number, number, number]} */ ([3.5, 3.5, 4.5]),
  seed: 20261208,
  description: 'TAMIAS synthetic CT phantom, not patient data',
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const inEllipsoid = (x, y, z, c, r) =>
  ((x - c[0]) / r[0]) ** 2 + ((y - c[1]) / r[1]) ** 2 + ((z - c[2]) / r[2]) ** 2 <= 1;
const inEllipse = (x, y, c, r) => ((x - c[0]) / r[0]) ** 2 + ((y - c[1]) / r[1]) ** 2 <= 1;

/** Hounsfield value at a point (mm, RAS, origin at the volume centre). */
function hu(x, y, z) {
  // Body: an elliptic cylinder, 330 x 230 mm, with a 15 mm fat layer.
  if (!inEllipse(x, y, [0, 0], [165, 115])) return -1000;
  if (!inEllipse(x, y, [0, 0], [150, 100])) return -100;

  // Spine (posterior midline): vertebral body with a cortical rim, canal, spinous process.
  const vb = ((x - 0) / 22) ** 2 + ((y + 62) / 18) ** 2;
  if (vb <= 1) return vb > 0.7 ? 700 : 250;
  if (inEllipse(x, y, [0, -90], [8, 8])) return 15;
  if (inEllipse(x, y, [0, -88], [18, 14])) return 600;

  // Ribs: small bone sections around the inner body wall, upper half only.
  if (z > -20) {
    // Ten sections on an arc from the right flank, over the front, to the left flank.
    for (let r = 0; r < 10; r++) {
      const a = ((-30 + r * 24) * Math.PI) / 180 + z / 600;
      if (inEllipse(x, y, [140 * Math.cos(a), 90 * Math.sin(a)], [6, 5])) return 650;
    }
  }

  // Lung bases: above z = 70 mm, domes over the liver and spleen.
  if (inEllipsoid(x, y, z, [75, -5, 150], [60, 70, 90])) return -820;
  if (inEllipsoid(x, y, z, [-75, -5, 150], [60, 70, 95])) return -820;

  // Aorta (arterial contrast) and inferior vena cava, along the whole volume.
  if (inEllipse(x, y, [-15, -32], [12, 12])) return 260;
  if (inEllipse(x, y, [22, -28], [12, 10])) return 110;

  // Kidneys: enhancing cortex around a darker medulla.
  for (const side of [-1, 1]) {
    const c = [side * 68, -42, -40];
    if (inEllipsoid(x, y, z, c, [24, 28, 55])) {
      return inEllipsoid(x, y, z, c, [12, 14, 32]) ? 110 : 190;
    }
  }

  // Liver (patient's right, +x) and spleen (left).
  if (inEllipsoid(x, y, z, [72, 8, 40], [72, 80, 70])) return 60;
  if (inEllipsoid(x, y, z, [-88, -25, 50], [35, 45, 55])) return 48;

  // Bowel gas pockets in the lower abdomen.
  const gas = [
    [-30, 40, -70, 18],
    [25, 55, -90, 14],
    [-55, 20, -100, 12],
  ];
  for (const [gx, gy, gz, gr] of gas) {
    if (inEllipsoid(x, y, z, [gx, gy, gz], [gr, gr * 0.8, gr])) return -900;
  }

  // Everything else: muscle, bowel wall and mesentery.
  return 35;
}

/** The uncompressed NIfTI-1 file (.nii): 348-byte header, 4 bytes padding, int16 voxels. */
export function makePhantomNifti() {
  const [X, Y, Z] = PHANTOM.dims;
  const [sx, sy, sz] = PHANTOM.spacing;
  const n = X * Y * Z;
  const buf = new ArrayBuffer(352 + n * 2);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const le = true;

  v.setInt32(0, 348, le); // sizeof_hdr
  u8[39] = 0; // dim_info
  const dim = [3, X, Y, Z, 1, 1, 1, 1];
  dim.forEach((d, i) => v.setInt16(40 + 2 * i, d, le));
  v.setInt16(70, 4, le); // datatype: DT_SIGNED_SHORT
  v.setInt16(72, 16, le); // bitpix
  const pixdim = [1, sx, sy, sz, 0, 0, 0, 0]; // pixdim[0] = qfac
  pixdim.forEach((p, i) => v.setFloat32(76 + 4 * i, p, le));
  v.setFloat32(108, 352, le); // vox_offset
  v.setFloat32(112, 1, le); // scl_slope
  v.setFloat32(116, 0, le); // scl_inter
  u8[123] = 2; // xyzt_units: millimetres
  v.setFloat32(124, 400, le); // cal_max
  v.setFloat32(128, -400, le); // cal_min (soft-tissue window)
  const descrip = new TextEncoder().encode(PHANTOM.description);
  u8.set(descrip.subarray(0, 79), 148);

  // Centre the volume on the origin. RAS axes: x = -i, y = -j, z = +k (DICOM's LPS
  // order), which is a 180-degree turn about z: quaternion (b, c, d) = (0, 0, 1).
  const origin = [((X - 1) / 2) * sx, ((Y - 1) / 2) * sy, -((Z - 1) / 2) * sz];
  v.setInt16(252, 1, le); // qform_code: scanner
  v.setInt16(254, 1, le); // sform_code: scanner
  v.setFloat32(264, 1, le); // quatern_d
  v.setFloat32(268, origin[0], le);
  v.setFloat32(272, origin[1], le);
  v.setFloat32(276, origin[2], le);
  const srow = [
    [-sx, 0, 0, origin[0]],
    [0, -sy, 0, origin[1]],
    [0, 0, sz, origin[2]],
  ];
  srow.forEach((row, r) => row.forEach((val, c) => v.setFloat32(280 + 16 * r + 4 * c, val, le)));
  u8.set(new TextEncoder().encode('n+1\0'), 344);

  const rand = mulberry32(PHANTOM.seed);
  let o = 352;
  for (let k = 0; k < Z; k++) {
    const z = origin[2] + k * sz;
    for (let j = 0; j < Y; j++) {
      const y = origin[1] - j * sy;
      for (let i = 0; i < X; i++) {
        const x = origin[0] - i * sx;
        let value = hu(x, y, z);
        // Mild noise inside the body (air stays clean, which keeps the file small).
        if (value > -1000) value += Math.round((rand() + rand() + rand() - 1.5) * 4);
        v.setInt16(o, value, le);
        o += 2;
      }
    }
  }
  return u8;
}

/** Gzip with a fixed header (no name, mtime 0), level 9. */
export function gzipPhantom(nii) {
  return gzipSync(nii, { level: 9 });
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PHANTOM_PATH = join(root, 'examples', 'offline', 'synthetic_ct.nii.gz');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const nii = makePhantomNifti();
  if (process.argv.includes('--check')) {
    const committed = gunzipSync(readFileSync(PHANTOM_PATH));
    if (Buffer.compare(committed, Buffer.from(nii)) !== 0) {
      console.error(`${PHANTOM_PATH} differs from the generator output. Run node scripts/make-example-phantom.mjs`);
      process.exit(1);
    }
    console.log('synthetic_ct.nii.gz matches the generator.');
  } else {
    mkdirSync(dirname(PHANTOM_PATH), { recursive: true });
    const gz = gzipPhantom(nii);
    writeFileSync(PHANTOM_PATH, gz);
    console.log(`Wrote ${PHANTOM_PATH}: ${PHANTOM.dims.join(' x ')} int16, ${gz.length} bytes gzipped.`);
  }
}
