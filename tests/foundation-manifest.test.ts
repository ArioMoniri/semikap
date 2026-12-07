/**
 * tamias.foundation.v1 manifests: strict parsing of embedding, world-model and VLM
 * manifests, licence warnings, and composition with the segmentation manifest parser.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  licenseAttention,
  licenseWarnings,
  parseAnyManifest,
  parseFoundationManifest,
} from '../src/lib/foundation/manifest';

const ex = (name: string) => JSON.parse(readFileSync(new URL(`../examples/foundation/${name}`, import.meta.url), 'utf8'));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const vlm = {
  schema: 'tamias.foundation.v1',
  task: 'vlm',
  runtime: 'transformers.js',
  name: 'SmolVLM 256M Instruct',
  version: 'main',
  license: { spdx: 'Apache-2.0', name: 'Apache-2.0', nonCommercial: false, gated: false, clinicalUse: 'research-only' },
  source: { hfRepo: 'HuggingFaceTB/SmolVLM-256M-Instruct', revision: 'main' },
  dtype: { vision_encoder: 'q4f16', embed_tokens: 'q4f16', decoder_model_merged: 'q4f16' },
  input: { kind: 'image', maxImages: 1 },
  prompt: { system: 'You are a radiology assistant.', closedSuffix: 'Answer yes or no.' },
  generation: { maxNewTokens: 64, doSample: false },
  capabilities: ['vqa', 'caption', 'reasoning-trace'],
};

describe('example manifests parse', () => {
  it('toy embedding encoders', () => {
    for (const f of ['toy_encoder.json', 'toy_encoder_int8.json', 'toy_encoder_b.json']) {
      const m = parseFoundationManifest(ex(f));
      expect(m.task).toBe('embedding');
      if (m.task !== 'embedding') throw new Error('unreachable');
      expect(m.runtime).toBe('ort');
      expect(m.files[0]!.role).toBe('encoder');
      expect(m.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.input.size).toEqual([32, 32]);
      expect(m.output.dim).toBe(16);
    }
  });

  it('toy JEPA world model', () => {
    const m = parseFoundationManifest(ex('toy_jepa.json'));
    if (m.task !== 'world-model') throw new Error('expected world-model');
    expect(m.files.map((f) => f.role).sort()).toEqual(['encoder', 'predictor']);
    expect(m.tokens.grid).toEqual([4, 4, 4]);
    expect(m.predictor.contextLeak).toBe(true);
    expect(m.input.kind).toBe('image-sequence');
  });

  it('a transformers.js VLM', () => {
    const m = parseFoundationManifest(vlm);
    if (m.task !== 'vlm') throw new Error('expected vlm');
    expect(m.source?.hfRepo).toBe('HuggingFaceTB/SmolVLM-256M-Instruct');
    expect(m.generation).toEqual({ maxNewTokens: 64, doSample: false });
  });
});

describe('strictness', () => {
  it('rejects unknown fields with their path', () => {
    const m = ex('toy_encoder.json');
    m.input.colour = 'rgb';
    expect(() => parseFoundationManifest(m)).toThrow(/input: unknown field "colour"/);
  });

  it('rejects a wrong schema, task or runtime', () => {
    expect(() => parseFoundationManifest({ ...ex('toy_encoder.json'), schema: 'x' })).toThrow(/schema/);
    expect(() => parseFoundationManifest({ ...ex('toy_encoder.json'), task: 'detection' })).toThrow(/task/);
    expect(() => parseFoundationManifest({ ...ex('toy_jepa.json'), runtime: 'transformers.js' })).toThrow(
      /world-model.*ort/,
    );
  });

  it('requires the right file roles', () => {
    const m = ex('toy_jepa.json');
    m.files = m.files.filter((f: { role: string }) => f.role !== 'predictor');
    expect(() => parseFoundationManifest(m)).toThrow(/predictor/);
    const e = ex('toy_encoder.json');
    e.files = [];
    expect(() => parseFoundationManifest(e)).toThrow(/encoder/);
  });

  it('checks preprocessing numbers', () => {
    const m = ex('toy_encoder.json');
    m.input.std = [0.5, 0, 0.5];
    expect(() => parseFoundationManifest(m)).toThrow(/std/);
    const m2 = ex('toy_encoder.json');
    m2.input.mean = [0.5, 0.5];
    expect(() => parseFoundationManifest(m2)).toThrow(/mean/);
    const m3 = ex('toy_jepa.json');
    m3.input.frames = 3;
    m3.input.tubeletSize = 2;
    expect(() => parseFoundationManifest(m3)).toThrow(/tubelet/);
  });

  it('checks the token grid against the frames', () => {
    const m = ex('toy_jepa.json');
    m.tokens.grid = [3, 4, 4];
    expect(() => parseFoundationManifest(m)).toThrow(/grid/);
  });

  it('a VLM needs a repo id or files, and decoding must be deterministic when sampling is off', () => {
    const v = clone(vlm) as Record<string, unknown>;
    delete v.source;
    expect(() => parseFoundationManifest(v)).toThrow(/source.hfRepo/);
    const v2 = clone(vlm);
    v2.source.hfRepo = 'not a repo';
    expect(() => parseFoundationManifest(v2)).toThrow(/hfRepo/);
    const v3 = clone(vlm) as typeof vlm & { generation: Record<string, unknown> };
    v3.generation = { maxNewTokens: 64, doSample: false, temperature: 0.7 };
    expect(() => parseFoundationManifest(v3)).toThrow(/temperature/);
  });

  it('licence flags must agree with the licence name', () => {
    const m = ex('toy_encoder.json');
    m.license = { spdx: 'CC-BY-NC-4.0', name: 'CC-BY-NC-4.0', nonCommercial: false, gated: false, clinicalUse: 'research-only' };
    expect(() => parseFoundationManifest(m)).toThrow(/non-commercial/);
    m.license = { spdx: 'CC-BY-NC-ND-4.0', name: 'CC-BY-NC-ND-4.0', nonCommercial: true, gated: true, clinicalUse: 'research-only' };
    expect(() => parseFoundationManifest(m)).toThrow(/no-derivatives/);
  });
});

describe('licence warnings', () => {
  it('flags gated, non-commercial and no-derivatives terms in plain words', () => {
    const m = ex('toy_encoder.json');
    m.license = {
      spdx: 'CC-BY-NC-ND-4.0',
      name: 'CC-BY-NC-ND-4.0',
      url: 'https://huggingface.co/MahmoodLab/CONCH',
      nonCommercial: true,
      noDerivatives: true,
      gated: true,
      clinicalUse: 'research-only',
    };
    const w = licenseWarnings(parseFoundationManifest(m).license);
    expect(w.map((x) => x.kind)).toEqual(['gated', 'non-commercial', 'no-derivatives', 'research-only']);
    expect(w[0]!.text).toMatch(/accept/);
  });

  it('no warnings beyond the clinical-use note for a permissive licence', () => {
    const w = licenseWarnings(parseFoundationManifest(ex('toy_encoder.json')).license);
    expect(w.map((x) => x.kind)).toEqual(['not-for-clinical-use']);
  });

  it('flags terms that need attention (gated, non-commercial, no-derivatives) but not the clinical-use note', () => {
    expect(licenseAttention(parseFoundationManifest(ex('toy_encoder.json')).license)).toEqual([]);
    const lic = { spdx: 'CC-BY-NC-4.0', name: 'CC-BY-NC-4.0', nonCommercial: true, gated: false, clinicalUse: 'research-only' as const };
    expect(licenseAttention(lic).map((x) => x.kind)).toEqual(['non-commercial']);
  });
});

describe('composition with the segmentation manifest', () => {
  it('routes manifests without a foundation task to the segmentation parser', () => {
    const seg = JSON.parse(readFileSync(new URL('../examples/threshold_seg.json', import.meta.url), 'utf8'));
    const r = parseAnyManifest(seg);
    expect(r.task).toBe('segmentation');
    if (r.task === 'segmentation') expect(r.manifest.output.type).toBe('segmentation');
    expect(parseAnyManifest({ ...seg, task: 'segmentation' }).task).toBe('segmentation');
    expect(parseAnyManifest(ex('toy_encoder.json')).task).toBe('embedding');
  });
});
