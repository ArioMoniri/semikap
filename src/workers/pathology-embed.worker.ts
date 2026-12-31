/// <reference lib="webworker" />
//
// Patch embeddings of a slide region (issue #373). Re-opens the slide from
// its bytes, reads a grid of patches at the encoder's µm/px, embeds them with
// the foundation ORT engine (createOrtModel / embedItems, the same code the
// Foundation runner uses) and keeps them in an EmbeddingIndex here, in the
// worker: similarity search and probe training run off the main thread, and
// the embeddings never leave the device.

import * as Comlink from 'comlink';
import type { MppPair, PathologyROI, SlideFile } from '../types';
import { openSlide } from '../lib/pathology/tilesources/index';
import { runSlideMpp } from '../lib/pathology/run-inputs';
import { createOrtModel, embedItems, type Device, type FileBytes, type OrtModel } from '../lib/foundation/engines/ort-engine';
import type { OrtEmbeddingManifest } from '../lib/foundation/manifest';
import type { ImageItem } from '../lib/foundation/image-source';
import { cellsIn, patchGrid, tissueShare, type PatchGrid } from '../lib/pathology/embeddings/patch-grid';
import { EmbeddingIndex } from '../lib/pathology/embeddings/index';
import { predictProbe, trainProbe, type Probe, type ProbeOptions } from '../lib/pathology/embeddings/logreg';

export interface EmbedInputs {
  slideBytes: Uint8Array;
  slideName: string;
  slideFiles?: SlideFile[];
  mppOverride?: MppPair;
  roi: PathologyROI;
  manifest: OrtEmbeddingManifest;
  /** Encoder files by manifest path. */
  files: Record<string, FileBytes>;
  /** µm/px the encoder was trained at (manifest `mpp`, or the user's entry). */
  encoderMpp: number;
  device?: Device;
  /** Patches with less tissue than this share are not embedded (default 0.25). */
  minTissue?: number;
  maxPatches?: number;
}

export interface EmbedProgress {
  stage: 'opening-slide' | 'loading-encoder' | 'embedding' | 'done';
  done: number;
  total: number;
}

export interface EmbedSummary {
  grid: PatchGrid;
  /** Grid cells that were embedded, in index order. */
  embedded: number[];
  dim: number;
  slideMpp: MppPair;
  provider: string;
  /** SHA-256 of each encoder file, by manifest path. */
  hashes: Record<string, string>;
  durationMs: number;
}

export interface SimilarResult {
  /** Similarity of every embedded patch, in index order. */
  scores: Float32Array;
  /** Best matches outside the query region: grid cell and score. */
  top: { cell: number; score: number }[];
  /** Grid cells of the query region. */
  query: number[];
}

export interface ProbeResult {
  probe: Probe;
  /** C probabilities per embedded patch, in index order. */
  probs: Float32Array;
}

export interface EmbedApi {
  embed(inputs: EmbedInputs, progress: MessagePort): Promise<EmbedSummary>;
  similar(rect: PathologyROI, k: number): SimilarResult;
  train(examples: { rect: PathologyROI; label: number }[], classes: string[], opts?: ProbeOptions): ProbeResult;
  clear(): void;
}

interface State {
  index: EmbeddingIndex;
  grid: PatchGrid;
  embedded: number[];
}

let state: State | null = null;
let model: OrtModel<OrtEmbeddingManifest> | null = null;

function flattenWhite(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]! / 255;
    if (a === 1) continue;
    rgba[i] = rgba[i]! * a + 255 * (1 - a);
    rgba[i + 1] = rgba[i + 1]! * a + 255 * (1 - a);
    rgba[i + 2] = rgba[i + 2]! * a + 255 * (1 - a);
    rgba[i + 3] = 255;
  }
}

/** Index rows of the embedded cells inside `rect`. */
function rowsIn(s: State, rect: PathologyROI): number[] {
  const cells = new Set(cellsIn(s.grid.cells, rect));
  const rows: number[] = [];
  s.embedded.forEach((cell, row) => cells.has(cell) && rows.push(row));
  return rows;
}

const api: EmbedApi = {
  async embed(inputs, progress) {
    const t0 = performance.now();
    const report = (p: EmbedProgress) => progress.postMessage(p);
    try {
      state = null;
      report({ stage: 'opening-slide', done: 0, total: 1 });
      const loader = await openSlide({ bytes: inputs.slideBytes, filename: inputs.slideName, ...(inputs.slideFiles ? { files: inputs.slideFiles } : {}) });
      try {
        const slideMpp = runSlideMpp(loader.meta, inputs.mppOverride);
        if (!slideMpp) throw new Error('The slide has no scan resolution (µm/px). Enter it in the Run panel first.');
        const input = inputs.manifest.input;
        if (input.kind !== 'image') throw new Error('Choose an image encoder (input kind "image").');
        const [h, w] = input.size;
        if (h !== w) throw new Error('The encoder takes a square input; this one is ' + `${w} × ${h}.`);
        const grid = patchGrid(inputs.roi, slideMpp, inputs.encoderMpp, w, inputs.maxPatches);
        report({ stage: 'loading-encoder', done: 0, total: 1 });
        await model?.release().catch(() => undefined);
        model = await createOrtModel(inputs.manifest, inputs.files, inputs.device ?? 'auto');
        const index = new EmbeddingIndex(inputs.manifest.output.dim, grid.cells.length);
        const embedded: number[] = [];
        const minTissue = inputs.minTissue ?? 0.25;
        const BATCH = 16;
        let pending: { cell: number; item: ImageItem }[] = [];
        const flush = async () => {
          if (!pending.length) return;
          const r = await embedItems(model!, pending.map((p) => p.item), { batchSize: 8 });
          index.add(r.data);
          for (const p of pending) embedded.push(p.cell);
          pending = [];
        };
        for (let i = 0; i < grid.cells.length; i++) {
          const c = grid.cells[i]!;
          const tile = await loader.readRegion(c.x, c.y, c.width, c.height, w, h);
          if (tissueShare(tile.rgba) >= minTissue) {
            flattenWhite(tile.rgba);
            pending.push({ cell: i, item: { id: String(i), name: `patch ${c.col},${c.row}`, width: w, height: h, channels: 4, data: tile.rgba } });
          }
          if (pending.length >= BATCH) await flush();
          if (i % 8 === 7 || i === grid.cells.length - 1) report({ stage: 'embedding', done: i + 1, total: grid.cells.length });
        }
        await flush();
        if (embedded.length === 0) throw new Error('No patch of the region holds tissue. Move to tissue, or lower the tissue share.');
        state = { index, grid, embedded };
        report({ stage: 'done', done: grid.cells.length, total: grid.cells.length });
        return { grid, embedded, dim: index.dim, slideMpp, provider: model.provider, hashes: model.hashes, durationMs: performance.now() - t0 };
      } finally {
        loader.dispose();
      }
    } finally {
      progress.close();
    }
  },

  similar(rect, k) {
    if (!state) throw new Error('Embed the slide first.');
    const rows = rowsIn(state, rect);
    const q = state.index.meanOf(rows);
    const scores = state.index.scores(q);
    const top = state.index.topK(q, k, new Set(rows)).map((n) => ({ cell: state!.embedded[n.index]!, score: n.score }));
    return Comlink.transfer({ scores, top, query: rows.map((r) => state!.embedded[r]!) }, [scores.buffer]);
  },

  train(examples, classes, opts) {
    if (!state) throw new Error('Embed the slide first.');
    const rows: number[] = [];
    const y: number[] = [];
    const seen = new Set<number>();
    for (const ex of examples) {
      for (const r of rowsIn(state, ex.rect)) {
        if (seen.has(r)) continue; // a patch in two regions counts once, for the first
        seen.add(r);
        rows.push(r);
        y.push(ex.label);
      }
    }
    if (rows.length === 0) throw new Error('None of the labelled regions holds an embedded patch.');
    const probe = trainProbe(state.index.matrix(rows), y, classes, opts);
    const probs = predictProbe(probe, state.index.matrix());
    return Comlink.transfer({ probe, probs }, [probs.buffer]);
  },

  clear() {
    state = null;
  },
};

Comlink.expose(api);
