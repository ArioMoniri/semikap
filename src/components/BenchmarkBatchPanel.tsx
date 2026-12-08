/**
 * Batch benchmarking: run TWO models across MANY images at once, view one, and
 * compare — all local, streaming one volume at a time.
 *
 * Flow:
 *  1. Pick 20-ish images (.nii/.nii.gz) and, optionally, matching ground-truth
 *     masks (paired by file-name stem).
 *  2. Pick Model A and Model B from your registry.
 *  3. Run: each image is decoded, both models run, and — if a GT mask is present
 *     — each model is scored (Dice/IoU/HD95/ASSD). A tiny 2D mask-difference
 *     slice is kept per case so you can flip through disagreements ("view one").
 *
 * Memory-safe by construction: volumes are decoded and freed one at a time; only
 * a small 2D preview slice is retained per case, never the full 3D masks.
 */

import { useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { Play, Square, Layers } from 'lucide-react';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { entrySource, MODEL_SOURCE_LABELS, type RegistryEntry } from '../lib/registry/registry';
import { loadCachedModel } from '../lib/fs/opfs';
import { readNiftiVolume, type VolumeVoxels } from '../lib/datasets/nifti-volume';
import { readNiftiMask } from '../lib/datasets/nifti-mask';
import { pairImagesAndMasks, type BatchCase } from '../lib/benchmark/batch';
import {
  batchDiceByModel,
  runBatch,
  summarizeBatch,
  type BatchCaseOutcome,
  type BatchProgress,
} from '../lib/benchmark/batch-runner';
import { diffVolume, maxDisagreementSlice, type DiffSlice } from '../lib/metrics/mask-diff';
import { scoreSegmentation } from '../lib/metrics/score';
import { appendRecord } from '../lib/benchmark/store';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import type { InferenceApi, InferenceProgressEvent } from '../workers/inference.worker';
import type { BackendInfo, Bytes, ModelManifest } from '../types';
import { useAppStore } from '../lib/state/store';
import { logReadFailure, logRun, type RuntimeTimings } from '../lib/benchmark/runtime-log';
import { ActionButton, Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { count } from '../lib/ui/format';
import { Checkbox, Field, Select } from './ui/Input';
import { MaskDiffCanvas } from './MaskDiffCanvas';
import { Term } from './ui/Term';
import { PrerequisiteLink, Prerequisites } from './ui/Prerequisites';
import { batchPrerequisites } from '../lib/ui/prerequisites';
import { watchWorker } from '../lib/diagnostics/crash-log';

interface Props {
  profileId: string;
  entries: RegistryEntry[];
}

interface LoadedModel {
  hash: string;
  name: string;
  version: string;
  bytes: Bytes;
  manifest: ModelManifest;
}

function uniqueForeground(mask: Uint8Array, cap = 64): number[] {
  const set = new Set<number>();
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    if (v !== 0) {
      set.add(v);
      if (set.size >= cap) break;
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** Run one inference on an already-decoded volume; returns the mask + grid. Every run, failed or not, goes to the runtime log. */
async function infer(
  api: InferenceApi,
  voxels: VolumeVoxels,
  dims: [number, number, number],
  spacing: [number, number, number],
  origin: [number, number, number],
  model: LoadedModel,
  log: { profileId: string; backend: BackendInfo | null; readMs: number },
): Promise<{ mask: Uint8Array; dims: [number, number, number]; spacing: [number, number, number]; elapsedMs: number; provider: string; timings: RuntimeTimings }> {
  const noop = Comlink.proxy((_e: InferenceProgressEvent) => {});
  const at = new Date().toISOString();
  const t0 = performance.now();
  const ref = { name: model.name, version: model.version, sha256: model.hash };
  const voxelCount = dims[0] * dims[1] * dims[2];
  try {
    const res = await api.run(
      { voxels, dims, spacing, origin, modelBytes: model.bytes, manifest: model.manifest },
      noop,
    );
    // The image was decoded once for both models; its read time is counted for each run.
    const timings: RuntimeTimings = { readMs: log.readMs, ...res.timings, totalMs: log.readMs + performance.now() - t0 };
    void logRun(log.profileId, log.backend, { at, model: ref, ok: true, provider: res.provider, attempted: res.attempted, timings, voxels: voxelCount });
    return { mask: res.mask, dims: res.dims, spacing: res.spacing, elapsedMs: res.elapsedMs, provider: res.provider, timings };
  } catch (e) {
    void logRun(log.profileId, log.backend, {
      at,
      model: ref,
      ok: false,
      error: (e as Error).message,
      provider: model.manifest.preferredEP ?? 'auto',
      timings: { readMs: log.readMs, totalMs: log.readMs + performance.now() - t0 },
      voxels: voxelCount,
    });
    throw e;
  }
}

export function BenchmarkBatchPanel({ profileId, entries }: Props) {
  const backend = useAppStore((s) => s.backend);
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);

  const cancelRef = useRef(false);

  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [maskFiles, setMaskFiles] = useState<File[]>([]);
  const [modelA, setModelA] = useState('');
  const [modelB, setModelB] = useState('');
  const [surface, setSurface] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const [outcomes, setOutcomes] = useState<BatchCaseOutcome[]>([]);
  const [previews, setPreviews] = useState<Record<string, DiffSlice>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const cases: BatchCase[] = useMemo(
    () => pairImagesAndMasks(imageFiles.map((f) => f.name), maskFiles.map((f) => f.name)),
    [imageFiles, maskFiles],
  );
  const pairedRefs = cases.filter((c) => c.referenceName).length;

  const modelAEntry = entries.find((e) => e.hash === (modelA || entries[0]?.hash));
  const modelBEntry = entries.find((e) => e.hash === (modelB || entries[1]?.hash));

  async function onRun() {
    setError(null);
    setNotice(null);
    if (cases.length === 0) {
      setError('Pick at least one image file.');
      return;
    }
    if (!modelAEntry || !modelBEntry || modelAEntry.hash === modelBEntry.hash) {
      setError('Pick two different registered models.');
      return;
    }

    setRunning(true);
    cancelRef.current = false;
    setOutcomes([]);
    setPreviews({});

    const imageByName = new Map(imageFiles.map((f) => [f.name, f]));
    const maskByName = new Map(maskFiles.map((f) => [f.name, f]));
    const newPreviews: Record<string, DiffSlice> = {};

    const worker = watchWorker(new Worker(new URL('../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
    const api = Comlink.wrap<InferenceApi>(worker);
    const collected: BenchmarkRecord[] = [];

    try {
      const a = await loadCachedModel(modelAEntry.hash);
      const b = await loadCachedModel(modelBEntry.hash);
      if (!a || !b) throw new Error('A selected model is not in the local cache — re-register it.');
      const mA: LoadedModel = { hash: modelAEntry.hash, name: a.meta.name, version: a.meta.manifest.version, bytes: a.bytes, manifest: a.meta.manifest as LoadedModel['manifest'] };
      const mB: LoadedModel = { hash: modelBEntry.hash, name: b.meta.name, version: b.meta.manifest.version, bytes: b.bytes, manifest: b.meta.manifest as LoadedModel['manifest'] };

      const runOne = async (bc: BatchCase) => {
        const imgFile = imageByName.get(bc.imageName);
        if (!imgFile) throw new Error(`image file "${bc.imageName}" missing`);
        const tRead = performance.now();
        let vol: Awaited<ReturnType<typeof readNiftiVolume>>;
        try {
          vol = await readNiftiVolume(new Uint8Array(await imgFile.arrayBuffer()), bc.imageName);
        } catch (e) {
          // A case whose image cannot be read is a failed run of both models.
          const refs = [mA, mB].map((m) => ({ name: m.name, version: m.version, sha256: m.hash }));
          void logReadFailure(profileId, backend, refs, e, performance.now() - tRead);
          throw e;
        }
        const log = { profileId, backend, readMs: performance.now() - tRead };

        const rA = await infer(api, vol.voxels, vol.dims, vol.spacing, vol.origin, mA, log);
        const rB = await infer(api, vol.voxels, vol.dims, vol.spacing, vol.origin, mB, log);

        // Model-vs-model difference on the shared source grid.
        const d = diffVolume(rA.mask, rB.mask);
        const slice = maxDisagreementSlice(d.diff, rA.dims);
        newPreviews[bc.caseId] = slice;

        const recs: BenchmarkRecord[] = [];
        let scored = false;
        if (bc.referenceName) {
          const refFile = maskByName.get(bc.referenceName);
          if (refFile) {
            const ref = await readNiftiMask(new Uint8Array(await refFile.arrayBuffer()), bc.referenceName);
            const labels = [...new Set([...uniqueForeground(ref.mask), ...uniqueForeground(rA.mask), ...uniqueForeground(rB.mask)])].sort((x, y) => x - y);
            for (const [res, model] of [[rA, mA], [rB, mB]] as const) {
              const m = scoreSegmentation({
                refMask: ref.mask,
                refGrid: { dims: ref.dims, spacing: ref.spacing },
                predMask: res.mask,
                predGrid: { dims: res.dims, spacing: res.spacing },
                labels,
                options: { surface },
              });
              recs.push({
                schema: 'tamias.benchmark.v1',
                id: `batch:${model.name}:${bc.caseId}:${res.provider}`,
                profileId,
                datasetName: `batch (${count(imageFiles.length, 'image')})`,
                task: 'segmentation',
                model: { name: model.name, version: model.version, sha256: model.hash },
                case: { caseId: bc.caseId, imageName: bc.imageName, referenceName: bc.referenceName },
                runtime: {
                  provider: res.provider,
                  inferMs: res.timings.inferMs ?? res.elapsedMs,
                  totalMs: res.timings.totalMs,
                  ...(res.timings.readMs !== undefined ? { readMs: res.timings.readMs } : {}),
                  ...(res.timings.loadMs !== undefined ? { loadMs: res.timings.loadMs } : {}),
                  ...(res.timings.preprocessMs !== undefined ? { preprocessMs: res.timings.preprocessMs } : {}),
                  ...(res.timings.postprocessMs !== undefined ? { postprocessMs: res.timings.postprocessMs } : {}),
                },
                segmentation: m.perLabel,
                env: { provider: res.provider, appVersion: __APP_VERSION__ },
                createdAt: new Date().toISOString(),
                appVersion: __APP_VERSION__,
              });
            }
            scored = true;
          }
        }
        collected.push(...recs);
        return {
          records: recs,
          diff: { both: d.both, aOnly: d.aOnly, bOnly: d.bOnly, agreeFraction: d.agreeFraction },
          scored,
        };
      };

      const result = await runBatch(cases, runOne, {
        onProgress: (p) => setProgress(p),
        shouldCancel: () => cancelRef.current,
      });
      setOutcomes(result);
      setPreviews(newPreviews);

      // Persist + merge scored records into the store (dedupe by id).
      for (const r of collected) await appendRecord(profileId, r);
      const byId = new Map(records.map((r) => [r.id, r]));
      for (const r of collected) byId.set(r.id, r);
      setRecords([...byId.values()]);

      const s = summarizeBatch(result);
      const firstWithPreview = result.find((o) => newPreviews[o.caseId]);
      if (firstWithPreview) setSelected(firstWithPreview.caseId);
      setNotice(
        `Done: ${s.ok} of ${count(s.total, 'case')} ran` +
          (s.failed ? `, ${s.failed} failed` : '') +
          (s.scored
            ? `, ${s.scored} scored against ground truth`
            : '. No ground-truth masks, so the two models are compared with each other') +
          '. ' +
          (collected.length ? `${count(collected.length, 'record')} added to the comparison.` : ''),
      );
    } catch (e) {
      setError(`Batch failed: ${(e as Error).message}`);
    } finally {
      worker.terminate();
      setRunning(false);
      setProgress(null);
    }
  }

  const selectedOutcome = outcomes.find((o) => o.caseId === selected);
  // Per-model Dice against ground truth (mean, 95% CI, n) and per case.
  const dice = useMemo(() => batchDiceByModel(outcomes), [outcomes]);
  const diceCell = (v: number | undefined) => (v === undefined ? '—' : v.toFixed(3));
  const selectedSlice = selected ? previews[selected] ?? null : null;

  return (
    <section className="space-y-3 text-body-sm">
      <p className="text-muted">
        Ground-truth masks are paired with images by file name and give Dice, IoU and HD95; without them you still
        see how the two models agree. Volumes are read one at a time and nothing is uploaded.
      </p>

      {/* A run in progress keeps its form (and Stop) even if a model leaves the registry. */}
      {entries.length < 2 && !running ? (
        <Prerequisites
          title="Before you can run a batch"
          items={batchPrerequisites({ models: entries.length }).map((i) => ({
            ...i,
            action: <PrerequisiteLink href="#/library/registry">Open Library</PrerequisiteLink>,
          }))}
        />
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            <FilePicker
              label="Images"
              help="NIfTI (.nii, .nii.gz). Choose several."
              multiple
              accept=".nii,.nii.gz,.gz"
              onFiles={setImageFiles}
            />
            <FilePicker
              label="Ground-truth masks (optional)"
              help="Paired with images by file name."
              multiple
              accept=".nii,.nii.gz,.gz"
              onFiles={setMaskFiles}
            />
            <Field label="Model A">
              <Select value={modelA || entries[0]?.hash || ''} onChange={(e) => setModelA(e.target.value)}>
                {entries.map((e) => (
                  <option key={e.hash} value={e.hash}>
                    {e.name} {e.version} ({MODEL_SOURCE_LABELS[entrySource(e)].toLowerCase()})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Model B">
              <Select value={modelB || entries[1]?.hash || ''} onChange={(e) => setModelB(e.target.value)}>
                {entries.map((e) => (
                  <option key={e.hash} value={e.hash}>
                    {e.name} {e.version} ({MODEL_SOURCE_LABELS[entrySource(e)].toLowerCase()})
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {cases.length > 0 && (
            <div className="text-muted tabular-nums">
              {cases.length} {cases.length === 1 ? 'case' : 'cases'}, {pairedRefs} with ground truth
            </div>
          )}

          <Checkbox
            checked={surface}
            onChange={(e) => setSurface(e.target.checked)}
            label="Compute surface distances (HD95, ASSD). Slower across a batch."
          />

          <div className="flex items-center gap-2">
            {!running ? (
              <ActionButton
                variant="primary"
                onClick={() => void onRun()}
                disabled={cases.length === 0}
                reason="Choose the images to run on."
              >
                <Play /> Run batch
              </ActionButton>
            ) : (
              <Button onClick={() => { cancelRef.current = true; }}>
                <Square /> Stop after current
              </Button>
            )}
            {progress && (
              <span className={progress.phase === 'error' ? 'text-danger' : 'text-muted'} role="status">
                Case {progress.index + 1} of {progress.total} · {progress.caseId}
                {progress.phase === 'error' ? ' · failed' : ''}
              </span>
            )}
          </div>
        </>
      )}

      {outcomes.length > 0 && (
        <div className="space-y-2">
          {dice.models.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-caption" aria-label="Dice against ground truth per model">
                <caption className="pb-1 text-left text-body-sm font-medium text-fg">Dice against ground truth</caption>
                <thead>
                  <tr className="text-muted">
                    <th className="py-1 pr-2">Model</th>
                    <th className="py-1 pr-2 text-right">Cases</th>
                    <th className="py-1 pr-2 text-right">
                      <Term id="dice">Mean overlap (Dice)</Term>
                    </th>
                    <th className="py-1 pr-2 text-right">95% CI</th>
                  </tr>
                </thead>
                <tbody>
                  {dice.models.map((m) => (
                    <tr key={m.model} className="border-t border-line">
                      <td className="py-1 pr-2 font-medium text-fg">{m.model}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{m.n}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{m.mean.toFixed(3)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">
                        {Number.isFinite(m.ciLow) ? `${m.ciLow.toFixed(3)} to ${m.ciHigh.toFixed(3)}` : 'needs 2 or more cases'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="pt-1 text-caption text-subtle">
                Per-case Dice is the mean over labels; the interval is a t interval of the mean. Compare the models with
                paired tests under Leaderboard.
              </p>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-caption">
              <thead>
                <tr className="text-muted">
                  <th className="py-1 pr-2">Case</th>
                  {dice.models.length > 0 ? (
                    dice.models.map((m) => (
                      <th key={m.model} className="py-1 pr-2">
                        Dice, {m.model}
                      </th>
                    ))
                  ) : (
                    <th className="py-1 pr-2">Ground truth</th>
                  )}
                  <th className="py-1 pr-2">A∩B / A∪B</th>
                  <th className="py-1 pr-2">only A</th>
                  <th className="py-1 pr-2">only B</th>
                  <th className="py-1 pr-2"></th>
                </tr>
              </thead>
              <tbody>
                {outcomes.map((o) => (
                  <tr
                    key={o.caseId}
                    className={`border-t border-line ${selected === o.caseId ? 'bg-raised' : ''}`}
                  >
                    <td className="py-1 pr-2 font-medium text-fg">
                      {o.error ? <span className="text-danger" title={o.error}>{o.caseId} (failed)</span> : o.caseId}
                    </td>
                    {dice.models.length > 0 ? (
                      dice.models.map((m) => (
                        <td key={m.model} className="py-1 pr-2 tabular-nums" title={o.scored ? undefined : 'No ground-truth mask for this case'}>
                          {diceCell(dice.perCase.get(o.caseId)?.[m.model])}
                        </td>
                      ))
                    ) : (
                      <td className="py-1 pr-2">None</td>
                    )}
                    <td className="py-1 pr-2">{o.diff ? o.diff.agreeFraction.toFixed(3) : '—'}</td>
                    <td className="py-1 pr-2">{o.diff ? o.diff.aOnly : '—'}</td>
                    <td className="py-1 pr-2">{o.diff ? o.diff.bOnly : '—'}</td>
                    <td className="py-1 pr-2">
                      {previews[o.caseId] && (
                        <button
                          type="button"
                          className="text-accent hover:underline"
                          onClick={() => setSelected(o.caseId)}
                        >
                          <Layers className="inline h-3 w-3" /> view
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedSlice && (
            <div className="rounded border border-line p-2">
              <div className="mb-1 font-medium text-fg">
                Disagreement — case {selected}
                {selectedOutcome?.diff && (
                  <span className="ml-1 text-subtle">(IoU {selectedOutcome.diff.agreeFraction.toFixed(3)})</span>
                )}
              </div>
              <MaskDiffCanvas slice={selectedSlice} labelA={modelAEntry?.name} labelB={modelBEntry?.name} />
            </div>
          )}
        </div>
      )}

      {notice && <div className="text-success">{notice}</div>}
      {error && <div className="text-danger">{error}</div>}
    </section>
  );
}
