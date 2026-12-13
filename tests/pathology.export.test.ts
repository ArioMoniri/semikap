import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  RUO_STATEMENT,
  buildMaskSidecar,
  buildResultSidecar,
  encodeGrayPng,
  exportStem,
} from '../src/lib/pathology/export';
import { BUNDLED_SLIDE_CREDIT } from '../src/lib/fs/bundled-examples';
import type { PathologyManifest, PathologyRunOutput } from '../src/types';

const manifest: PathologyManifest = {
  name: 'Tissue mask (reference manifest)',
  version: '0.0.1',
  license: 'Apache-2.0',
  mpp: 1,
  patch: [256, 256],
  stride: [256, 256],
  channelOrder: 'rgb',
  normalization: { type: 'none' },
  output: { type: 'segmentation', labels: { 0: 'background', 1: 'tissue' } },
  preferredEP: 'auto',
};

const result: PathologyRunOutput = {
  kind: 'segmentation',
  roi: { x: 0, y: 0, width: 512, height: 512 },
  mpp: 1,
  resultWidth: 256,
  resultHeight: 256,
  buffer: new Uint8Array(256 * 256),
  transparentLabel: 0,
  provider: 'wasm',
  attempted: ['wasm'],
  durationMs: 12.6,
};

describe('exportStem', () => {
  it('produces a filesystem-safe stem from slide and model names', () => {
    expect(
      exportStem(
        ['colon_he_cptac_coad.jpg', 'Tissue mask (reference manifest)'],
        new Date(Date.UTC(2026, 0, 2, 3, 4, 5))
      )
    ).toBe('colon_he_cptac_coad__Tissue_mask_reference_manifest__2026-01-02T03-04-05');
    expect(exportStem(['slide.ome.tiff'], new Date(Date.UTC(2026, 0, 2)))).toBe(
      'slide__2026-01-02T00-00-00'
    );
  });
});

describe('buildResultSidecar', () => {
  it('records provenance, calibration, labels and the RUO statement', () => {
    const sidecar = buildResultSidecar({
      appVersion: '0.15.0',
      slide: {
        name: 'colon_he_cptac_coad.jpg',
        bytes: 1000,
        width: 512,
        height: 512,
        mppX: 0.5,
        mppY: 0.5,
        mppSource: 'sidecar',
      },
      model: { manifest, sha256: 'ab'.repeat(32), fileName: 'tissue_mask.onnx' },
      result,
      files: { overlay: 'a.png', labelMask: 'a__labels.png' },
      measurement: { pixels: 100, microns: 50, start: [0, 0], end: [100, 0] },
    });
    expect(sidecar.researchUseOnly).toBe(true);
    expect(sidecar.statement).toBe(RUO_STATEMENT);
    expect(sidecar.slide.mpp).toEqual({ x: 0.5, y: 0.5, source: 'sidecar' });
    expect(sidecar.model.sha256).toBe('ab'.repeat(32));
    expect(sidecar.model.labels).toEqual({ 0: 'background', 1: 'tissue' });
    expect(sidecar.model.colors).toEqual({ 1: '#ef4444' });
    expect(sidecar.result.durationMs).toBe(13);
    expect(sidecar.result.labelCounts).toEqual({ 0: 256 * 256 });
    expect(sidecar.files).toEqual({ overlay: 'a.png', labelMask: 'a__labels.png' });
    expect(sidecar.measurement).toEqual({ pixels: 100, microns: 50, start: [0, 0], end: [100, 0] });
  });

  it('records the slide checksum and the calibration the run used', () => {
    const sidecar = buildResultSidecar({
      appVersion: '0.15.0',
      slide: {
        name: 's.tif',
        bytes: 10,
        sha256: 'cd'.repeat(32),
        width: 512,
        height: 512,
        // Calibration now on screen: changed after the run.
        mppX: 0.5,
        mppY: 0.5,
        mppSource: 'manual',
      },
      model: { manifest, sha256: 'ab'.repeat(32), fileName: 'm.onnx' },
      result: { ...result, calibration: { x: 0.25, y: 0.25, source: 'manual' } },
      files: {},
    });
    expect(sidecar.slide.sha256).toBe('cd'.repeat(32));
    expect(sidecar.slide.mpp).toEqual({ x: 0.25, y: 0.25, source: 'manual' });
    expect(sidecar.result.transparentLabel).toBe(0);
    expect(sidecar.model.activation).toBe('none');
    expect(sidecar.model.padColor).toBe('#ffffff');
  });
});

describe('buildResultSidecar on the example slide', () => {
  const inputs = {
    appVersion: '0.15.0',
    slide: { name: 'colon_he_cptac_coad.jpg', bytes: 10, width: 512, height: 512, mppX: 4, mppY: 4, mppSource: 'sidecar' as const },
    model: { manifest, sha256: 'ab'.repeat(32), fileName: 'tissue_mask.onnx' },
    result,
    files: {},
  };

  it('carries the source and credit of the image when it is the example', () => {
    const sidecar = buildResultSidecar({ ...inputs, slideSource: BUNDLED_SLIDE_CREDIT });
    expect(sidecar.slide.source).toEqual({
      title: 'DICOM converted Slide Microscopy images for the CPTAC-COAD collection',
      creators: 'Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A.',
      year: 2024,
      doi: '10.5281/zenodo.12666784',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      changes: 'Changed: one pyramid level cropped to 2560 x 1024 px and saved as JPEG.',
      attribution: BUNDLED_SLIDE_CREDIT.attribution,
    });
  });

  it('says nothing about a source for a slide of the user', () => {
    expect('source' in buildResultSidecar(inputs).slide).toBe(false);
  });
});

describe('buildMaskSidecar', () => {
  it('places the mask on the slide and documents its pixel values', () => {
    const sidecar = buildMaskSidecar({
      appVersion: '0.15.0',
      kind: 'sam',
      slide: {
        name: 's.tif',
        bytes: 1,
        width: 4096,
        height: 2048,
        mppX: null,
        mppY: null,
        mppSource: null,
      },
      level0: { x: 1024, y: 0, width: 2048, height: 2048 },
      width: 1024,
      height: 1024,
      values: { 0: 'background', 255: 'object' },
      files: { mask: 'm.png' },
    });
    expect(sidecar.format).toBe('tamias-pathology-sam-mask');
    expect(sidecar.researchUseOnly).toBe(true);
    expect(sidecar.statement).toBe(RUO_STATEMENT);
    expect(sidecar.slide.mpp).toBeNull();
    expect(sidecar.mask.level0PerPixel).toEqual([2, 2]);
    expect(sidecar.mask.values).toEqual({ 0: 'background', 255: 'object' });
  });
});

describe('encodeGrayPng', () => {
  it('writes an 8-bit greyscale PNG whose pixels are the label indices', async () => {
    const png = await encodeGrayPng(new Uint8Array([0, 1, 2, 3, 4, 5]), 3, 2);
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(png.buffer, png.byteOffset);
    expect(dv.getUint32(16)).toBe(3); // width
    expect(dv.getUint32(20)).toBe(2); // height
    expect(png[24]).toBe(8); // bit depth
    expect(png[25]).toBe(0); // colour type: greyscale
    const idatLen = dv.getUint32(33);
    const idat = png.subarray(41, 41 + idatLen);
    expect(Array.from(inflateSync(idat))).toEqual([0, 0, 1, 2, 0, 3, 4, 5]);
  });
});
