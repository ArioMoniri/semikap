/**
 * Issue #262, part 3: a slide's file name is often its accession number,
 * and its folder can hold a patient's name. It is shown while the slide is
 * open and goes nowhere else: not into export file names, the result JSON,
 * the audit log or the recent-files list (on the desktop, no path either).
 */
import { describe, expect, it } from 'vitest';
import type { PathologyManifest, PathologyRunOutput, PickedSlide, SlideMetadata } from '../src/types';
import { buildMaskSidecar, buildResultSidecar, exportStem, RUO_STATEMENT } from '../src/lib/pathology/export';
import {
  neutralSlideName,
  pathologyRunAudit,
  slideExportName,
  slideRecentFile,
} from '../src/lib/pathology/neutral-name';

const NAME = 'S24-012345_A1 DOE^JANE.svs';
const PATH = '/Users/jdoe/Pathology/DOE^JANE/S24-012345_A1 DOE^JANE.svs';
const SHA = '9f2c4e1ab37d00112233445566778899aabbccddeeff00112233445566778899';
const IDENTIFYING = /012345|DOE|JANE|jdoe|Pathology\//;

const slide: PickedSlide = { name: NAME, bytes: new Uint8Array(10), format: 'svs', hint: PATH };
const meta: SlideMetadata = {
  width: 2560,
  height: 1024,
  mppX: 4,
  mppY: 4,
  levels: 3,
  downsamples: [1, 2, 4],
  levelDims: [
    [2560, 1024],
    [1280, 512],
    [640, 256],
  ],
  sourceName: NAME,
};
const manifest = {
  name: 'Tissue mask',
  version: '1',
  license: 'MIT',
  mpp: 4,
  patch: 64,
  stride: 64,
  output: { type: 'segmentation', labels: ['background', 'tissue'] },
} as unknown as PathologyManifest;
const output = {
  kind: 'segmentation',
  buffer: new Uint8Array(4),
  resultWidth: 2,
  resultHeight: 2,
  roi: { x: 0, y: 0, width: 2560, height: 1024 },
  mpp: 4,
  transparentLabel: 0,
  provider: 'wasm',
  attempted: ['wasm'],
  durationMs: 10,
} as unknown as PathologyRunOutput;

describe('neutral slide names', () => {
  it('names a slide by the start of its SHA-256', () => {
    expect(neutralSlideName(SHA)).toBe('slide-9f2c4e1ab37d');
    expect(neutralSlideName(null)).toBe('slide');
  });

  it('keeps the name of the public example only', () => {
    expect(slideExportName(slide, SHA, { example: false })).toBe('slide-9f2c4e1ab37d');
    expect(slideExportName({ name: 'colon_he_cptac_coad.jpg' }, SHA, { example: true })).toBe('colon_he_cptac_coad.jpg');
  });

  it('leaves the file name out of export file names', () => {
    const stem = exportStem([slideExportName(slide, SHA, { example: false }), 'Tissue mask'], new Date('2026-01-02T03:04:05Z'));
    expect(stem).toBe('slide-9f2c4e1ab37d__Tissue_mask__2026-01-02T03-04-05');
    expect(stem).not.toMatch(IDENTIFYING);
  });

  it('leaves it out of the result and mask JSON', () => {
    const s = {
      name: slideExportName(slide, SHA, { example: false }),
      bytes: 10,
      sha256: SHA,
      width: 2560,
      height: 1024,
      mppX: 4,
      mppY: 4,
      mppSource: 'file' as const,
    };
    const result = buildResultSidecar({
      appVersion: 'test',
      slide: s,
      model: { manifest, sha256: 'ab', fileName: 'tissue.onnx' },
      result: output,
      files: { overlay: `${exportStem([s.name, 'Tissue mask'])}__overlay.png` },
    });
    const mask = buildMaskSidecar({
      appVersion: 'test',
      kind: 'annotation',
      slide: s,
      level0: { x: 0, y: 0, width: 2560, height: 1024 },
      width: 10,
      height: 4,
      values: { 0: 'unlabelled' },
      files: {},
    });
    for (const json of [JSON.stringify(result), JSON.stringify(mask)]) {
      expect(json).not.toMatch(IDENTIFYING);
      expect(json).toContain('slide-9f2c4e1ab37d');
      expect(json).toContain(SHA);
    }
  });

  it('leaves it out of the audit entry of a run, which names the slide by its hash', () => {
    const entry = pathologyRunAudit({
      slide,
      sha256: SHA,
      example: false,
      model: { name: 'Tissue mask', hash: 'ab' },
      kind: 'segmentation',
      roi: output.roi,
      calibration: { x: 4, y: 4, source: 'manual' },
      provider: 'wasm',
      durationMs: 12,
    });
    expect(JSON.stringify(entry)).not.toMatch(IDENTIFYING);
    expect(entry.details).toMatchObject({ slide: 'slide-9f2c4e1ab37d', slideSha256: SHA, slideMpp: 4, mppSource: 'manual' });
  });

  it('keeps no name or path in the recent-files list', () => {
    const f = slideRecentFile(slide, meta, { example: false, now: new Date('2026-01-02T03:04:05Z') });
    expect(JSON.stringify(f)).not.toMatch(IDENTIFYING);
    expect(f).toMatchObject({ kind: 'image', workspace: 'pathology', name: 'SVS slide (2,560 × 1,024 px)', bytes: 10 });
    expect(f.path).toBe(f.name);
    // Settings and Home still tell it apart from radiology by its id.
    expect(f.id).toMatch(/^\d+-slide-/);
  });

  it('keeps the example as it was, so Recent opens it again', () => {
    const ex: PickedSlide = { name: 'colon_he_cptac_coad.jpg', bytes: new Uint8Array(10), format: 'jpeg', hint: 'example:colon-he' };
    const f = slideRecentFile(ex, meta, { example: true });
    expect(f.name).toBe('colon_he_cptac_coad.jpg');
    expect(f.path).toBe('example:colon-he');
  });

  it('says that nothing was sent anywhere, not that no image data left (exports are image data)', () => {
    expect(RUO_STATEMENT).not.toMatch(/image data/);
    expect(RUO_STATEMENT).toMatch(/nothing was sent anywhere/i);
    expect(RUO_STATEMENT).toMatch(/Research use only\. Not for diagnostic use\./);
  });
});
