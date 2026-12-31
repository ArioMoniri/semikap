/**
 * Patch embeddings with a real pathology encoder (issue #373): the features of
 * the TIAToolbox ResNet-18 Kather100K network (CC BY 4.0), exported by
 * scripts/export_pathology_onnx.py, run by the foundation ORT engine
 * (createOrtModel / embedItems) as the embedding worker runs them.
 *
 *  - On 180 real CRC-VAL-HE-7K patches (CC BY 4.0, scripts/fetch_kather_sample.py):
 *    similarity search (precision of the 10 nearest patches) and the in-app
 *    linear probe trained on 5 labelled patches per class, scored on the rest.
 *  - On the real GTEx DICOM slide (IDC, CC BY 4.0, 0.4942 µm/px): the patch grid
 *    at 0.5 µm/px through the slide loader; a tissue patch finds itself first and
 *    tissue, not glass, next.
 *
 * Opt-in: E2E_PATHO_MODELS (with tia-resnet18-kather100k-features.onnx and its
 * .foundation.json) and E2E_KATHER. Never committed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFoundationManifest, type OrtEmbeddingManifest } from '../src/lib/foundation/manifest';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import { EmbeddingIndex } from '../src/lib/pathology/embeddings/index';
import { patchGrid, tissueShare } from '../src/lib/pathology/embeddings/patch-grid';
import { predictProbe, trainProbe } from '../src/lib/pathology/embeddings/logreg';
import type { ImageItem } from '../src/lib/foundation/image-source';

const MODELS = process.env.E2E_PATHO_MODELS;
const KATHER = process.env.E2E_KATHER;
const ENC = 'tia-resnet18-kather100k-features';
const have = !!MODELS && existsSync(join(MODELS, `${ENC}.onnx`));

async function encoder() {
  const { ort } = await import('../src/lib/inference/ort-runtime');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
  const { createOrtModel, embedItems } = await import('../src/lib/foundation/engines/ort-engine');
  const manifest = parseFoundationManifest(JSON.parse(readFileSync(join(MODELS!, `${ENC}.foundation.json`), 'utf8'))) as OrtEmbeddingManifest;
  const model = await createOrtModel(manifest, { [`${ENC}.onnx`]: new Uint8Array(readFileSync(join(MODELS!, `${ENC}.onnx`))) }, 'wasm');
  return { manifest, embed: (items: ImageItem[]) => embedItems(model, items, { batchSize: 8 }) };
}

describe.skipIf(!have || !KATHER)('Kather100K features on real CRC-VAL-HE-7K patches', () => {
  it('nearest patches share the class, and a 5-shot probe classifies the rest', async () => {
    const { embed, manifest } = await encoder();
    expect(manifest.mpp).toBe(0.5);
    const labels = JSON.parse(readFileSync(join(KATHER!, 'labels.json'), 'utf8')) as { classes: string[]; patches: { file: string; label: string }[] };
    const items: ImageItem[] = [];
    for (const p of labels.patches) {
      const img = await decodeRasterImage(new Uint8Array(readFileSync(join(KATHER!, p.file))), 'jpeg', 'patch');
      items.push({ id: p.file, name: p.file, width: img.width, height: img.height, channels: 4, data: img.rgba });
    }
    const r = await embed(items);
    const ix = new EmbeddingIndex(r.d);
    ix.add(r.data);
    const y = labels.patches.map((p) => labels.classes.indexOf(p.label));

    // Similarity: of each patch's 10 nearest others, the share of its own class.
    let hits = 0;
    for (let i = 0; i < y.length; i++) hits += ix.topK(ix.row(i), 10, new Set([i])).filter((n) => y[n.index] === y[i]).length;
    const p10 = hits / (10 * y.length);

    // Probe: the first 5 patches of each class (file order) to train, the other 15 to test.
    const train: number[] = [];
    const test: number[] = [];
    const seen = new Map<number, number>();
    y.forEach((c, i) => {
      const k = seen.get(c) ?? 0;
      (k < 5 ? train : test).push(i);
      seen.set(c, k + 1);
    });
    const probe = trainProbe(ix.matrix(train), train.map((i) => y[i]!), labels.classes);
    const probs = predictProbe(probe, ix.matrix(test));
    const C = labels.classes.length;
    let right = 0;
    const per: Record<string, [number, number]> = {};
    test.forEach((i, k) => {
      let best = 0;
      for (let c = 1; c < C; c++) if (probs[k * C + c]! > probs[k * C + best]!) best = c;
      const cls = labels.classes[y[i]!]!;
      const e = (per[cls] ??= [0, 0]);
      e[1]++;
      if (best === y[i]) {
        right++;
        e[0]++;
      }
    });
    const acc = right / test.length;
    console.info(
      `Kather features: precision@10 ${p10.toFixed(3)} (chance ${(1 / C).toFixed(3)}); 5-shot probe ${right}/${test.length} (${(100 * acc).toFixed(1)} %), ` +
        `${probe.iterations} steps; per class ${Object.entries(per).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ')}`
    );
    expect(p10).toBeGreaterThan(0.6);
    expect(acc).toBeGreaterThan(0.75);
  }, 300_000);
});

describe.skipIf(!have)('patch grid and search on the real GTEx DICOM slide', () => {
  it('embeds tissue patches at 0.5 µm/px; a tissue patch finds itself first and tissue next', async () => {
    const { embed } = await encoder();
    const loader = await openSlide({ bytes: new Uint8Array(readFileSync('tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm')), filename: 'level-0.dcm' });
    try {
      const grid = patchGrid({ x: 0, y: 0, width: loader.meta.width, height: loader.meta.height }, { x: loader.meta.mppX!, y: loader.meta.mppY! }, 0.5, 224);
      const items: ImageItem[] = [];
      const shares: number[] = [];
      for (const c of grid.cells) {
        const t = await loader.readRegion(c.x, c.y, c.width, c.height, 224, 224);
        shares.push(tissueShare(t.rgba));
        items.push({ id: String(items.length), name: 'p', width: 224, height: 224, channels: 4, data: t.rgba });
      }
      const r = await embed(items);
      const ix = new EmbeddingIndex(r.d);
      ix.add(r.data);
      const q = shares.indexOf(Math.max(...shares));
      const top = ix.topK(ix.row(q), 6);
      expect(top[0]).toEqual({ index: q, score: expect.closeTo(1, 5) });
      const glass = shares.map((s, i) => (s < 0.05 ? i : -1)).filter((i) => i >= 0);
      const tissueNext = top.slice(1).filter((n) => shares[n.index]! > 0.25).length;
      console.info(`GTEx: ${grid.cells.length} patches (${grid.cols} × ${grid.rows}), ${glass.length} glass; of the 5 nearest to the densest tissue patch, ${tissueNext} are tissue`);
      expect(glass.length).toBeGreaterThan(0);
      expect(top.slice(1).some((n) => glass.includes(n.index))).toBe(false);
      expect(tissueNext).toBeGreaterThanOrEqual(4);
    } finally {
      loader.dispose();
    }
  }, 300_000);
});
