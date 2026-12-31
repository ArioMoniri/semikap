/**
 * The runs made on the slide open now (issue #374): each model's result with
 * the model that made it, so several models or versions can be shown again
 * and compared. In memory only; a new slide starts an empty list.
 */

import { create } from 'zustand';
import type { PathologyRunOutput } from '../../types';
import type { PathologyModelRecord } from './model-record';

export interface HistoryRun {
  id: number;
  /** The slide it ran on (by identity: the object the shell holds). */
  slide: object;
  output: PathologyRunOutput;
  model: Pick<PathologyModelRecord, 'hash' | 'manifest' | 'fileName'>;
  at: string;
}

interface RunHistory {
  runs: HistoryRun[];
  add(slide: object, output: PathologyRunOutput, model: HistoryRun['model']): void;
  /** Keep the runs of this slide only. */
  keepSlide(slide: object | null): void;
}

const MAX_RUNS = 12;
let seq = 0;

export const useRunHistory = create<RunHistory>((set) => ({
  runs: [],
  add: (slide, output, model) =>
    set((s) => ({
      runs: [...s.runs.filter((r) => r.slide === slide), { id: ++seq, slide, output, model: { hash: model.hash, manifest: model.manifest, fileName: model.fileName }, at: new Date().toISOString() }].slice(-MAX_RUNS),
    })),
  keepSlide: (slide) => set((s) => ({ runs: slide ? s.runs.filter((r) => r.slide === slide) : [] })),
}));

/** "name version · sha256 prefix", how a run is named in lists and comparisons. */
export function runName(r: Pick<HistoryRun, 'model'>): string {
  return `${r.model.manifest.name} ${r.model.manifest.version} · ${r.model.hash.slice(0, 8)}`;
}
