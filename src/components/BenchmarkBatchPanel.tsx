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
import { Play, Square, Layers } from 'lucide-react';
import { entrySource, MODEL_SOURCE_LABELS, type RegistryEntry } from '../lib/registry/registry';
import { pairImagesAndMasks, type BatchCase } from '../lib/benchmark/batch';
import {
  batchDiceByModel,
  summarizeBatch,
  type BatchCaseOutcome,
  type BatchProgress,
} from '../lib/benchmark/batch-runner';
import { runModelPair, saveRecords } from '../lib/benchmark/batch-pair';
import type { DiffSlice } from '../lib/metrics/mask-diff';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { useAppStore } from '../lib/state/store';
import { ActionButton, Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { count } from '../lib/ui/format';
import { Checkbox, Field, Select } from './ui/Input';
import { MaskDiffCanvas } from './MaskDiffCanvas';
import { Term } from './ui/Term';
import { PrerequisiteLink, Prerequisites } from './ui/Prerequisites';
import { batchPrerequisites } from '../lib/ui/prerequisites';
import { loadTaskModel } from '../lib/registry/library-actions';
import { useLabelSchemaStore } from '../lib/labels/store';
import { activeList } from '../lib/labels/lists';

/** After a run: which models were scored under a saved label mapping, and what was said about the others. */
function mappedText(records: readonly BenchmarkRecord[], notes: readonly string[]): string {
  const mapped = [...new Map(records.filter((r) => r.labelMapping).map((r) => [`${r.model.name} ${r.model.version}`, r.labelMapping!.list])).entries()];
  const lines = mapped.map(([model, list]) => `${model} was scored with its label mapping for ${list}.`);
  return [...lines, ...notes].map((l) => ` ${l}`).join('');
}

interface Props {
  profileId: string;
  entries: RegistryEntry[];
}

export function BenchmarkBatchPanel({ profileId, entries }: Props) {
  const backend = useAppStore((s) => s.backend);
  // Under the active label list, models run with the label mapping saved for them in Review.
  const labelList = useLabelSchemaStore((s) => activeList(s.record));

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

    try {
      const run = await runModelPair({
        profileId,
        backend,
        images: imageFiles,
        masks: maskFiles,
        cases,
        modelA: modelAEntry,
        modelB: modelBEntry,
        surface,
        onProgress: (p) => setProgress(p),
        shouldCancel: () => cancelRef.current,
        loadModel: (hash) => loadTaskModel(profileId, hash),
        labelList,
      });
      const result = run.outcomes;
      const newPreviews = run.previews;
      const collected = run.records;
      setOutcomes(result);
      setPreviews(newPreviews);

      // Persist + merge scored records into the store (dedupe by id).
      await saveRecords(profileId, collected);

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
          (collected.length ? `${count(collected.length, 'record')} added to the comparison.` : '') +
          mappedText(collected, run.notes),
      );
    } catch (e) {
      setError(`Batch failed: ${(e as Error).message}`);
    } finally {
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
            action: <PrerequisiteLink href="#/library/models">Open Library</PrerequisiteLink>,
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
                      {o.warning && <div className="font-normal text-caption text-warning">{o.warning}</div>}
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
