/**
 * Foundation-model benchmark: compare two or more loaded models (or quantisations or
 * checkpoints of one model) on the same images.
 *
 *  - Encoders: a folder of images plus a CSV of file,label rows. Per model: kNN
 *    (leave-one-out), linear probe (k-fold), retrieval mAP / recall@k and RankMe. Per
 *    pair: linear CKA, kNN-neighbourhood overlap, per-image cosine (same model only)
 *    and paired tests on the per-image results.
 *  - Vision-language models: a folder of images plus a CSV of image,question,answer
 *    [,options] rows. Closed questions are scored by the option the answer commits to,
 *    open questions by normalised exact match and token F1; pairs by McNemar's test.
 *  - World models: a folder of frames, scored by latent prediction error.
 *  - Object hallucination (VLMs): a folder of images plus a JSON or CSV list of the
 *    objects in each image. Captions are scored with CHAIR (Rohrbach et al. 2018), yes/no
 *    object questions with POPE (Li et al. 2023); per-image results pair across models.
 *
 * Images are identified by their path inside the picked folder. Embedding and generation
 * run in the foundation worker, the metrics in a separate evaluation worker; Cancel stops
 * both. Results can be stored as tamias.benchmark.v1 records in the active workspace and
 * exported as NDJSON; VLM answers can be exported as tamias.trace.v1 reasoning traces.
 */

import { useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { BarChart3, CircleStop, Download, Play, Save } from 'lucide-react';
import { foundationRuntime } from '../lib/foundation/runtime';
import { modelRef, sameEmbeddingSpace, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import {
  fileImageSource,
  findDuplicateImages,
  imageFiles,
  matchImage,
  pairImagesWithLabels,
  relativePath,
  parseImageLabels,
  parseObjectAnnotations,
  parseVqaCsv,
  type VqaItem,
} from '../lib/foundation/dataset';
import {
  DEFAULT_HALLUCINATION_SETTINGS,
  hallucinationExport,
  runHallucinationBenchmark,
  type HallucinationBackend,
  type HallucinationModelResult,
  type HallucinationSettings,
} from '../lib/foundation/eval/hallucination';
import { BUILTIN_VOCABULARIES, objectMatcher, parseVocabulary } from '../lib/foundation/eval/vocabulary';
import type { ImageItem } from '../lib/foundation/image-source';
import { HallucinationResultsView, HallucinationSettingsForm } from './HallucinationBenchmark';
import { arraySource } from '../lib/foundation/image-source';
import { fromFlat } from '../lib/foundation/eval/linalg';
import {
  encoderRuns,
  scoreVqa,
  vqaPrompt,
  worldModelRun,
  type EncoderComparison,
  type EncoderMetrics,
  type VqaScores,
} from '../lib/foundation/eval/benchmark';
import { comparePairedRuns, toBenchmarkRecords, type FoundationRun, type PairedRunComparison } from '../lib/foundation/eval/records';
import { traceFile, vlmResponseToTrace, type ExportedTrace } from '../lib/foundation/eval/trace-export';
import type { WorldModelReport } from '../lib/foundation/engines/ort-engine';
import { runInEvalWorker } from '../lib/foundation/eval-client';
import { appendRecords, serializeNdjson } from '../lib/benchmark/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { downloadText } from '../lib/ui/download';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { openAddModel } from '../lib/state/libraryStore';
import { EmptyState } from './ui/EmptyState';
import { InlineMessage } from './ui/Panel';
import { TOY_DATASET_NAME, TOY_DEMO_NOTE, isToyDemo, loadToyDemo } from '../lib/foundation/toy-demo';
import { Prerequisites } from './ui/Prerequisites';
import { foundationBenchPrerequisites } from '../lib/ui/prerequisites';
import { FOUNDATION_LABELS_TEMPLATE, FOUNDATION_QUESTIONS_TEMPLATE, OBJECTS_TEMPLATE } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { Checkbox, Input } from './ui/Input';
import { count, formatP } from '../lib/ui/format';
import { Progress } from './ui/Progress';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}


interface EncoderResult {
  model: LoadedFoundationModel;
  metrics: EncoderMetrics;
  msPerImage: number;
  /** Pooling the encoder actually used. */
  pooling?: string;
  runs: FoundationRun[];
}

interface VqaResult {
  model: LoadedFoundationModel;
  scores: VqaScores;
  /** Per item, ms: wall time (image read to answer), and the worker's split. */
  msPerItem: number;
  preprocessMsPerItem: number;
  generateMsPerItem: number;
  run: FoundationRun;
  traces: ExportedTrace[];
}

interface WorldResult {
  model: LoadedFoundationModel;
  report: WorldModelReport;
  run: FoundationRun | null;
}

function isCancel(e: unknown): boolean {
  return (e as Error)?.name === 'AbortError' || (e as Error)?.message === 'Cancelled.';
}

function cancelled(): DOMException {
  return new DOMException('Cancelled.', 'AbortError');
}

function duplicateNotice(groups: string[][]): string | null {
  if (groups.length === 0) return null;
  const ex = groups[0]!.slice(0, 3).join(', ');
  return `${count(groups.length, 'group')} of identical images (for example ${ex}). Duplicates inflate kNN and retrieval scores; remove them for a fair benchmark.`;
}

function DiffCell({ c }: { c: PairedRunComparison }) {
  return (
    <span title={`${c.test}; 95% CI ${fmt(c.ciLow)} to ${fmt(c.ciHigh)}; n = ${c.n}`}>
      {c.diff >= 0 ? '+' : ''}
      {fmt(c.diff)} <span className="text-muted">[{fmt(c.ciLow)}, {fmt(c.ciHigh)}]</span> p {formatP(c.pValue)}
    </span>
  );
}

/** A typed whole number, at least `min`; `previous` while the field holds no number. */
function whole(text: string, min: number, previous: number): number {
  const n = Math.round(Number(text));
  return text.trim() === '' || !Number.isFinite(n) ? previous : Math.min(1000, Math.max(min, n));
}

export function FoundationBenchmarkPanel() {
  const models = useFoundationStore((s) => s.models);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  // Mode, ticked models (by identity), k and folds are the profile's settings.
  const bench = useFoundationStore((s) => s.settings.benchmark);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const device = useFoundationStore((s) => s.settings.device);
  const { mode, models: selected, k, folds } = bench;
  const setBench = (patch: Partial<typeof bench>) => setSettings({ benchmark: { ...bench, ...patch } });
  const [images, setImages] = useState<File[]>([]);
  const [csv, setCsv] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [datasetName, setDatasetName] = useState('');
  const [enc, setEnc] = useState<{ results: EncoderResult[]; pairs: { a: string; b: string; c: EncoderComparison }[]; classes: string[] } | null>(null);
  const [vqa, setVqa] = useState<{ results: VqaResult[]; pairs: { a: string; b: string; c: PairedRunComparison }[] } | null>(null);
  const [world, setWorld] = useState<WorldResult[] | null>(null);
  const [hall, setHall] = useState<{ results: HallucinationModelResult[]; pairs: { a: string; b: string; metric: string; c: PairedRunComparison }[] } | null>(null);
  const [hallSettings, setHallSettings] = useState<HallucinationSettings>(DEFAULT_HALLUCINATION_SETTINGS);
  const [vocabFile, setVocabFile] = useState<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const task = mode === 'encoder' ? 'embedding' : mode === 'vqa' || mode === 'hallucination' ? 'vlm' : 'world-model';
  const eligible = models.filter((m) => m.manifest.task === task);
  const chosen = eligible.filter((m) => selected.includes(m.info.sha256));

  // "Try with example data" (encoders): the toy demo, compared at once.
  async function tryExample() {
    const demo = await loadToyDemo(2, device);
    setBench({ mode: 'encoder', models: demo.models.map((m) => m.info.sha256) });
    setImages(demo.images);
    setCsv(demo.labels);
    await runEncoders({ images: demo.images, csv: demo.labels, chosen: demo.models });
  }

  function toggle(m: LoadedFoundationModel) {
    const id = m.info.sha256;
    setBench({ models: selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id] });
  }

  async function guarded(fn: (signal: AbortSignal) => Promise<void>) {
    const ctl = new AbortController();
    abortRef.current = ctl;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn(ctl.signal);
    } catch (e) {
      if (isCancel(e) && ctl.signal.aborted) setNotice('Cancelled.');
      else setError((e as Error).message);
    } finally {
      abortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  }

  /** `input` runs the toy demo before its picks have reached state. */
  const runEncoders = (input?: { images: File[]; csv: File; chosen: LoadedFoundationModel[] }) =>
    guarded(async (signal) => {
      const pick = input ?? { images, csv, chosen };
      const labelsFile = pick.csv;
      if (!labelsFile) throw new Error('Pick the label CSV (file,label).');
      setEnc(null);
      const set = pairImagesWithLabels(pick.images, parseImageLabels(await labelsFile.text()));
      if (set.items.length === 0) throw new Error('No image in the folder is listed in the label CSV.');
      const files = set.items.map((i) => i.file);
      const ids = set.items.map((i) => i.id);
      setProgress({ text: 'Checking for duplicate images', fraction: 0 });
      const dupes = duplicateNotice(await findDuplicateImages(files));
      const name = labelsFile.name.replace(/\.csv$/i, '');
      const embedded: { model: LoadedFoundationModel; emb: ReturnType<typeof fromFlat>; inferMs: number; pooling?: string }[] = [];
      for (const [mi, m] of pick.chosen.entries()) {
        const r = await foundationRuntime().embedSource(m.id, fileImageSource('benchmark', files), {
          signal,
          onProgress: (p) =>
            setProgress({ text: `${m.label}: ${p.stage} ${p.done} of ${p.total}`, fraction: (mi + p.done / Math.max(1, p.total)) / pick.chosen.length }),
        });
        embedded.push({ model: m, emb: fromFlat(r.data, r.n, r.d), inferMs: r.inferMs, pooling: r.pooling });
      }
      if (signal.aborted) throw cancelled();
      setProgress({ text: 'kNN, probe, retrieval and pairwise tests', fraction: 0 });
      const suite = await runInEvalWorker(
        (api) =>
          api.encoderSuite(
            {
              embeddings: embedded.map((e) => e.emb),
              labels: set.labels,
              ids,
              options: { k, folds },
              sameSpace: embedded.map((a) => embedded.map((b) => sameEmbeddingSpace(a.model.manifest, b.model.manifest))),
            },
            Comlink.proxy((done: number, total: number) =>
              setProgress({ text: `kNN, probe, retrieval and pairwise tests: ${done} of ${total}`, fraction: done / total }),
            ),
          ),
        signal,
      );
      const results: EncoderResult[] = embedded.map((e, i) => {
        const metrics = suite.metrics[i]!;
        const model = modelRef(e.model);
        if (e.pooling) model.pooling = e.pooling;
        return {
          model: e.model,
          metrics,
          pooling: e.pooling,
          msPerImage: e.inferMs / Math.max(1, e.emb.n),
          runs: encoderRuns(metrics, ids, { model, datasetName: name, inferMs: e.inferMs }),
        };
      });
      const pairs = suite.pairs.map((p) => ({ a: results[p.a]!.model.label, b: results[p.b]!.model.label, c: p.c }));
      setDatasetName(name);
      setEnc({ results, pairs, classes: set.classes });
      const notes: string[] = [];
      const skipped = set.unlabelled.length + set.missingImages.length;
      if (skipped > 0) {
        notes.push(
          `Skipped ${count(set.unlabelled.length, 'image')} without a label and ${count(set.missingImages.length, 'listed file')} not found.`
        );
      }
      if (dupes) notes.push(dupes);
      if (notes.length > 0) setNotice(notes.join(' '));
    });

  const runVqa = () =>
    guarded(async (signal) => {
      if (!csv) throw new Error('Pick the question CSV (image,question,answer[,options]).');
      setVqa(null);
      const items: VqaItem[] = parseVqaCsv(await csv.text());
      const picked = images.map((f) => ({ id: relativePath(f), file: f }));
      const found = items.map((i) => matchImage(picked, i.image));
      const missing = items.filter((_, i) => !found[i]).map((i) => i.image);
      if (missing.length > 0) throw new Error(`Images not found in the folder: ${[...new Set(missing)].slice(0, 5).join(', ')}.`);
      const name = csv.name.replace(/\.csv$/i, '');
      const results: VqaResult[] = [];
      for (const [mi, m] of chosen.entries()) {
        if (m.manifest.task !== 'vlm') continue;
        if (m.manifest.architecture === 'florence-2') {
          throw new Error(`${m.label} answers task prompts, not questions: use the object hallucination benchmark for it.`);
        }
        const responses = [];
        const traces: ExportedTrace[] = [];
        const itemMs: number[] = [];
        let pre = 0;
        let gen = 0;
        for (const [ii, it] of items.entries()) {
          if (signal.aborted) throw cancelled();
          setProgress({ text: `${m.label}: question ${ii + 1} of ${items.length}`, fraction: (mi + ii / items.length) / chosen.length });
          const hit = found[ii]!;
          const t0 = performance.now();
          const img = await fileImageSource('vqa', [hit.file]).get(0);
          const g = await foundationRuntime().generate(
            m.id,
            { images: [img], prompt: vqaPrompt(m.manifest.prompt, it.question, it.options) },
            undefined,
            signal,
          );
          if (g.cancelled) throw cancelled();
          itemMs.push(performance.now() - t0);
          pre += g.preprocessMs;
          gen += g.generateMs;
          const itemId = `${ii + 1}:${hit.id}`;
          responses.push({ itemId, question: it.question, answer: it.answer, options: it.options, response: g.text });
          traces.push(
            vlmResponseToTrace({ caseId: itemId, modelId: m.label, question: it.question, response: g.text, options: it.options, answer: it.answer }),
          );
        }
        const scores = scoreVqa(responses);
        const closedOnly = items.every((i) => i.options && i.options.length > 0);
        const total = itemMs.reduce((a, b) => a + b, 0);
        const n = Math.max(1, items.length);
        results.push({
          model: m,
          scores,
          msPerItem: total / n,
          preprocessMsPerItem: pre / n,
          generateMsPerItem: gen / n,
          traces,
          run: {
            model: modelRef(m),
            kind: closedOnly ? 'closed-vqa' : 'open-vqa',
            metric: 'correct',
            higherIsBetter: true,
            datasetName: name,
            items: responses.map((r, i) => ({ itemId: r.itemId, imageName: found[i]!.id, value: scores.correct[i]!, ms: itemMs[i]! })),
            inferMs: total,
          },
        });
      }
      const pairs: { a: string; b: string; c: PairedRunComparison }[] = [];
      for (let i = 0; i < results.length; i++) {
        for (let j = i + 1; j < results.length; j++) {
          pairs.push({ a: results[i]!.model.label, b: results[j]!.model.label, c: comparePairedRuns(results[i]!.run, results[j]!.run) });
        }
      }
      setDatasetName(name);
      setVqa({ results, pairs });
    });

  const runWorld = () =>
    guarded(async (signal) => {
      setWorld(null);
      const first = images[0]?.webkitRelativePath ?? '';
      const clipName = first.includes('/') ? first.slice(0, first.indexOf('/')) : 'clip';
      const out: WorldResult[] = [];
      for (const m of chosen) {
        if (m.manifest.task !== 'world-model') continue;
        if (signal.aborted) throw cancelled();
        setProgress({ text: `${m.label}: encoding and predicting`, fraction: out.length / chosen.length });
        const frames = [];
        const src = fileImageSource('clip', images);
        for (let i = 0; i < src.count; i++) frames.push(await src.get(i));
        const tub = m.manifest.input.tubeletSize;
        const ctx = Math.max(tub, Math.floor(frames.length / 2 / tub) * tub);
        const report = await foundationRuntime().worldModel(
          m.id,
          arraySource('clip', frames),
          { protocol: 'causal-future', contextFrames: ctx },
          signal,
        );
        const run = report.causal
          ? worldModelRun(report.causal.perTargetFrameL1, {
              model: modelRef(m),
              datasetName: clipName,
              inferMs: report.encoderMs + report.predictorMs,
            })
          : null;
        out.push({ model: m, report, run });
      }
      setDatasetName(clipName);
      setWorld(out);
    });

  const runHallucination = () =>
    guarded(async (signal) => {
      if (!csv) throw new Error('Pick the object annotations (JSON or CSV).');
      setHall(null);
      let vocabulary = hallSettings.vocabulary === 'custom' ? null : BUILTIN_VOCABULARIES[hallSettings.vocabulary];
      if (!vocabulary) {
        if (!vocabFile) throw new Error('Pick the custom vocabulary JSON.');
        let raw: unknown;
        try {
          raw = JSON.parse(await vocabFile.text());
        } catch (e) {
          throw new Error(`The vocabulary file is not valid JSON: ${(e as Error).message}`);
        }
        vocabulary = parseVocabulary(raw);
      }
      const matcher = objectMatcher(vocabulary);
      const annotations = parseObjectAnnotations(await csv.text(), csv.name);
      const picked = images.map((f) => ({ id: relativePath(f), file: f }));
      const found = annotations.map((a) => matchImage(picked, a.image));
      const missing = annotations.filter((_, i) => !found[i]).map((a) => a.image);
      if (missing.length > 0) throw new Error(`Images not found in the folder: ${missing.slice(0, 5).join(', ')}.`);
      const set = annotations.map((a, i) => ({ itemId: found[i]!.id, file: found[i]!.file, groundTruth: a.objects }));
      const src = fileImageSource('hallucination', set.map((x) => x.file));
      const name = csv.name.replace(/\.(csv|json)$/i, '');
      const results: HallucinationModelResult[] = [];
      for (const [mi, m] of chosen.entries()) {
        if (m.manifest.task !== 'vlm') continue;
        // POPE asks several questions per image in a row: decode each image once.
        let cached: { i: number; img: ImageItem } | null = null;
        const image = async (i: number): Promise<ImageItem> => {
          if (cached?.i !== i) cached = { i, img: await src.get(i) };
          return cached.img;
        };
        const backend: HallucinationBackend =
          m.manifest.architecture === 'florence-2'
            ? {
                architecture: 'florence-2',
                florence: async (i, task) => {
                  const r = await foundationRuntime().florence(m.id, { image: await image(i), task }, signal);
                  if (r.cancelled) throw cancelled();
                  return { output: r.output, ms: r.ms };
                },
              }
            : {
                architecture: 'chat',
                generate: async (i, prompt) => {
                  const g = await foundationRuntime().generate(m.id, { images: [await image(i)], prompt }, undefined, signal);
                  if (g.cancelled) throw cancelled();
                  return { text: g.text, ms: g.ms };
                },
              };
        const report = await runHallucinationBenchmark(
          backend,
          set,
          matcher,
          hallSettings,
          { model: modelRef(m), datasetName: name },
          { signal, onProgress: (text, f) => setProgress({ text: `${m.label}: ${text}`, fraction: (mi + f) / chosen.length }) },
        );
        results.push({ label: m.label, report, msPerImage: report.ms / Math.max(1, set.length) });
      }
      const pairs: { a: string; b: string; metric: string; c: PairedRunComparison }[] = [];
      for (let i = 0; i < results.length; i++) {
        for (let j = i + 1; j < results.length; j++) {
          for (const ra of results[i]!.report.runs) {
            const rb = results[j]!.report.runs.find((x) => x.kind === ra.kind && x.metric === ra.metric);
            if (!rb) continue;
            pairs.push({ a: results[i]!.label, b: results[j]!.label, metric: ra.metric, c: comparePairedRuns(ra, rb) });
          }
        }
      }
      setDatasetName(name);
      setHall({ results, pairs });
      const unlisted = images.length - set.length;
      if (unlisted > 0) setNotice(`Skipped ${count(unlisted, 'image')} of the folder that the annotations do not list.`);
    });

  const allRuns = (): FoundationRun[] => [
    ...(mode === 'encoder' ? (enc?.results.flatMap((r) => r.runs) ?? []) : []),
    ...(mode === 'vqa' ? (vqa?.results.map((r) => r.run) ?? []) : []),
    ...(mode === 'world-model' ? (world?.flatMap((w) => (w.run ? [w.run] : [])) ?? []) : []),
    ...(mode === 'hallucination' ? (hall?.results.flatMap((r) => r.report.runs) ?? []) : []),
  ];

  const recordsNow = () => {
    const createdAt = new Date().toISOString();
    return allRuns().flatMap((run) =>
      toBenchmarkRecords(run, { profileId: profileId ?? 'local-default', appVersion: __APP_VERSION__, createdAt }),
    );
  };

  const saveRecords = () =>
    guarded(async () => {
      if (!profileId) throw new Error('Choose a workspace profile first.');
      const recs = recordsNow();
      await appendRecords(profileId, recs);
      setNotice(`${recs.length} benchmark records stored in the active workspace.`);
    });

  const needsCsv = mode !== 'world-model';
  const needsVocabulary = mode === 'hallucination' && hallSettings.vocabulary === 'custom' && vocabFile === null;
  const canRun = !busy && chosen.length >= 1 && images.length > 0 && (!needsCsv || csv !== null) && !needsVocabulary;
  const kindWord = task === 'vlm' ? 'vision-language' : task === 'embedding' ? 'embedding' : 'world';
  const template =
    mode === 'encoder'
      ? FOUNDATION_LABELS_TEMPLATE
      : mode === 'vqa'
        ? FOUNDATION_QUESTIONS_TEMPLATE
        : mode === 'hallucination'
          ? OBJECTS_TEMPLATE
          : null;
  // Never hidden while a run is in progress, even if its model is unloaded meanwhile.
  const cancelButton = busy && (
    <Button size="sm" variant="outline" onClick={() => abortRef.current?.abort()} data-testid="foundation-bench-cancel">
      <CircleStop className="h-3 w-3" /> Cancel
    </Button>
  );

  return (
    <div className="space-y-3 text-body" data-testid="foundation-benchmark-panel">
      <div className="text-body-sm text-muted">
        Compare loaded foundation models, or quantisations of one model, on the same images. Results stay on this device.
      </div>

      <div className="flex flex-wrap gap-1">
        {(
          [
            ['encoder', 'Encoders: labelled images'],
            ['vqa', 'VLMs: question set'],
            ['world-model', 'World models: clip'],
            ['hallucination', 'VLMs: object hallucination'],
          ] as const
        ).map(([m, label]) => (
          <Button
            key={m}
            size="sm"
            variant={mode === m ? 'default' : 'outline'}
            onClick={() => setBench({ mode: m })}
            data-testid={`foundation-bench-mode-${m}`}
          >
            {label}
          </Button>
        ))}
      </div>

      {/* Object hallucination settings show before a model is loaded, so the vocabulary can be chosen first. */}
      {mode === 'hallucination' && (
        <HallucinationSettingsForm
          value={hallSettings}
          onChange={setHallSettings}
          onVocabularyFile={setVocabFile}
          hasFlorence={eligible.some((m) => m.manifest.task === 'vlm' && m.manifest.architecture === 'florence-2')}
          hasChat={eligible.length === 0 || eligible.some((m) => m.manifest.task === 'vlm' && m.manifest.architecture !== 'florence-2')}
        />
      )}
      {eligible.length === 0 && (
        <EmptyState
          compact
          title={`No ${kindWord} model loaded`}
          actions={
            <Button size="sm" onClick={() => openAddModel('evaluate')}>
              Add a model…
            </Button>
          }
          template={template ? { file: template } : undefined}
          example={
            mode === 'encoder'
              ? {
                  onLoad: tryExample,
                  focusTarget: () =>
                    document.querySelector<HTMLElement>('[data-testid="foundation-bench-encoder-results"]'),
                }
              : undefined
          }
        >
          Add one, or try one from Library in Review, then compare it with others on the same images.
          {mode === 'encoder' && ' The example is a toy demo.'}
        </EmptyState>
      )}
      {eligible.length === 0 && cancelButton}
      {eligible.length > 0 && (
        <>
      <div className="space-y-1">
        <div className="text-body-sm font-medium">Models (pick two or more to compare)</div>
        {eligible.map((m) => (
          <Checkbox
            key={m.id}
            className="flex"
            checked={selected.includes(m.info.sha256)}
            onChange={() => toggle(m)}
            data-testid={`foundation-bench-model-${m.id}`}
            label={
              <>
                {m.label} <span className="text-muted">{m.info.provider}</span>
              </>
            }
          />
        ))}
      </div>

      <FilePicker
        label={mode === 'world-model' ? 'Frames of one clip (read in path order)' : 'Image folder'}
        directory
        testId="foundation-bench-images"
        help={images.length > 0 ? `${count(images.length, 'image')} found.` : undefined}
        onFiles={(f) => setImages(imageFiles(f))}
      />

      {needsCsv && (
        <FilePicker
          label={
            mode === 'encoder'
              ? 'Labels CSV (file, label)'
              : mode === 'hallucination'
                ? 'Objects in each image (JSON, or CSV with image, objects)'
                : 'Questions CSV (image, question, answer, options)'
          }
          accept={mode === 'hallucination' ? '.json,.csv,application/json,text/csv' : '.csv,text/csv'}
          testId="foundation-bench-csv"
          help={csv ? (csv.name === `${TOY_DATASET_NAME}.csv` ? 'Using the toy demo labels (lung, bone, colon tissue).' : `Using ${csv.name}.`) : undefined}
          onFiles={(f) => setCsv(f[0] ?? null)}
        />
      )}

      {mode === 'encoder' && (
        <div className="flex flex-wrap gap-3 text-body-sm">
          <label className="flex items-center gap-2 text-muted">
            k (kNN)
            <Input
              type="number"
              min={1}
              className="w-16 tabular-nums"
              value={k}
              onChange={(e) => setBench({ k: whole(e.target.value, 1, k) })}
            />
          </label>
          <label className="flex items-center gap-2 text-muted">
            Probe folds
            <Input
              type="number"
              min={2}
              className="w-16 tabular-nums"
              value={folds}
              onChange={(e) => setBench({ folds: whole(e.target.value, 2, folds) })}
            />
          </label>
        </div>
      )}

      <Prerequisites
        title="Before you can run the benchmark"
        items={foundationBenchPrerequisites({
          chosen: chosen.length,
          images: images.length,
          csv: csv !== null,
          mode,
          ...(mode === 'hallucination' && hallSettings.vocabulary === 'custom' ? { vocabulary: vocabFile !== null } : {}),
        })}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!canRun}
          onClick={() =>
            void (mode === 'encoder' ? runEncoders() : mode === 'vqa' ? runVqa() : mode === 'hallucination' ? runHallucination() : runWorld())
          }
          data-testid="foundation-bench-run"
        >
          <Play className="h-3 w-3" /> Run benchmark
        </Button>
        {cancelButton}
      </div>
        </>
      )}

      {progress && (
        <div className="space-y-1">
          <div className="text-caption text-muted">{progress.text}</div>
          <Progress value={Math.round(progress.fraction * 100)} />
        </div>
      )}
      {error && <div className="text-body-sm text-danger" role="alert">{error}</div>}
      {notice && <div className="text-body-sm text-muted">{notice}</div>}

      {mode === 'encoder' && enc && (
        <div className="space-y-2" data-testid="foundation-bench-encoder-results">
          {enc.results.some((r) => isToyDemo(r.model.manifest)) && <InlineMessage role="note">{TOY_DEMO_NOTE}</InlineMessage>}
          <div className="text-body-sm text-muted">
            <BarChart3 className="mr-1 inline h-3 w-3" />
            {datasetName}: {count(enc.results[0]?.metrics.n ?? 0, 'image')}, {count(enc.classes.length, 'class', 'classes')} ({enc.classes.join(', ')})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-caption">
              <thead className="text-left text-muted">
                <tr>
                  <th>Model</th>
                  <th>Dim</th>
                  <th title="Leave-one-out weighted kNN accuracy">kNN acc</th>
                  <th title="Logistic regression, stratified k-fold">Probe acc</th>
                  <th>Probe bal. acc</th>
                  <th title="Mean average precision, same-class retrieval">mAP</th>
                  <th>R@1</th>
                  <th title="Effective rank of the embeddings">RankMe</th>
                  <th title="Embedding the encoder produced">Pooling</th>
                  <th>ms / image</th>
                </tr>
              </thead>
              <tbody>
                {enc.results.map((r) => (
                  <tr key={r.model.id} className="border-t border-line">
                    <td>{r.model.label}</td>
                    <td>{r.metrics.d}</td>
                    <td data-testid="foundation-bench-knn">{fmt(r.metrics.knn.accuracy)}</td>
                    <td data-testid="foundation-bench-probe">{fmt(r.metrics.probe.accuracy)}</td>
                    <td>{fmt(r.metrics.probe.balancedAccuracy)}</td>
                    <td>{fmt(r.metrics.retrieval.mAP)}</td>
                    <td>{fmt(r.metrics.retrieval.recallAtK[1])}</td>
                    <td>{fmt(r.metrics.rankMe, 2)}</td>
                    <td data-testid="foundation-bench-pooling">{r.pooling ?? '—'}</td>
                    <td>{fmt(r.msPerImage, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {enc.pairs.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-caption" data-testid="foundation-bench-pairs">
                <thead className="text-left text-muted">
                  <tr>
                    <th>A vs B</th>
                    <th title="Linear centred kernel alignment">CKA</th>
                    <th title="Mean cosine between the two embeddings of each image; same model only">Cosine</th>
                    <th title="Share of k nearest neighbours in common">kNN overlap</th>
                    <th>Δ kNN acc [95% CI] p</th>
                    <th>Δ probe acc [95% CI] p</th>
                    <th>Δ AP [95% CI] p</th>
                  </tr>
                </thead>
                <tbody>
                  {enc.pairs.map((p) => (
                    <tr key={`${p.a}|${p.b}`} className="border-t border-line">
                      <td>
                        {p.a} vs {p.b}
                      </td>
                      <td>{fmt(p.c.cka)}</td>
                      <td>{p.c.cosine ? `${fmt(p.c.cosine.mean, 4)} (min ${fmt(p.c.cosine.min, 4)})` : '—'}</td>
                      <td>{fmt(p.c.knnOverlap)}</td>
                      <td>
                        <DiffCell c={p.c.knn} />
                      </td>
                      <td>
                        <DiffCell c={p.c.probe} />
                      </td>
                      <td>
                        <DiffCell c={p.c.retrieval} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="text-caption text-muted">
                Accuracy differences use McNemar&apos;s test on the per-image results; AP differences a paired bootstrap.
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'vqa' && vqa && (
        <div className="space-y-2" data-testid="foundation-bench-vqa-results">
          <table className="w-full text-caption">
            <thead className="text-left text-muted">
              <tr>
                <th>Model</th>
                <th>Accuracy</th>
                <th>Closed acc</th>
                <th>Open EM</th>
                <th>Open token F1</th>
                <th title="Answers that committed to none of the options">No option</th>
                <th title="Share of yes among parsed yes/no answers">Yes share</th>
                <th title="Wall time per question: image read, preprocessing and generation">s / item</th>
                <th title="Image decoding, chat template and processor, in the worker">Preprocess s</th>
                <th title="Prefill and decoding">Generate s</th>
              </tr>
            </thead>
            <tbody>
              {vqa.results.map((r) => (
                <tr key={r.model.id} className="border-t border-line">
                  <td>{r.model.label}</td>
                  <td>{fmt(r.scores.accuracy)}</td>
                  <td>{fmt(r.scores.closedAccuracy)}</td>
                  <td>{fmt(r.scores.exactMatch)}</td>
                  <td>{fmt(r.scores.tokenF1)}</td>
                  <td>{r.scores.unparsed}</td>
                  <td>{fmt(r.scores.yesRatio, 2)}</td>
                  <td data-testid="foundation-bench-vqa-seconds">{fmt(r.msPerItem / 1000, 1)}</td>
                  <td>{fmt(r.preprocessMsPerItem / 1000, 1)}</td>
                  <td>{fmt(r.generateMsPerItem / 1000, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {vqa.pairs.map((p) => (
            <div key={`${p.a}|${p.b}`} className="text-caption">
              {p.a} vs {p.b}: Δ accuracy <DiffCell c={p.c} />
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadText(
                'vqa-traces.json',
                traceFile(vqa.results.flatMap((r) => r.traces), `VQA answers on ${datasetName}`),
                'application/json',
              )
            }
          >
            <Download className="h-3 w-3" /> Export reasoning traces
          </Button>
        </div>
      )}

      {mode === 'world-model' && world && (
        <table className="w-full text-caption" data-testid="foundation-bench-world-results">
          <thead className="text-left text-muted">
            <tr>
              <th>Model</th>
              <th title="Target steps are token frames (one per tubelet)">Context frames / target steps</th>
              <th>L1</th>
              <th>Cosine</th>
              <th>L1 / mean-context</th>
              <th>Copy-last L1</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {world.map((w) => (
              <tr key={w.model.id} className="border-t border-line">
                <td>{w.model.label}</td>
                <td>
                  {w.report.causal?.contextFrames} / {w.report.causal?.perTargetFrameL1.length}
                </td>
                <td>{fmt(w.report.causal?.l1, 4)}</td>
                <td>{fmt(w.report.causal?.cosine, 4)}</td>
                <td>{fmt(w.report.causal?.relativeToMean)}</td>
                <td>{fmt(w.report.causal?.baselineCopyLastL1, 4)}</td>
                <td>{w.report.leaky && <Badge variant="warn">leaky</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {mode === 'hallucination' && hall && (
        <div className="space-y-2">
          <HallucinationResultsView results={hall.results} datasetName={datasetName} />
          {hall.pairs.length > 0 && (
            <div className="space-y-1" data-testid="foundation-bench-hallucination-pairs">
              {hall.pairs.map((p) => (
                <div key={`${p.a}|${p.b}|${p.metric}`} className="text-caption">
                  {p.a} vs {p.b}: Δ {p.metric} <DiffCell c={p.c} />
                </div>
              ))}
            </div>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadText(
                `hallucination-${datasetName || 'benchmark'}.json`,
                hallucinationExport(hall.results, datasetName, hallSettings),
                'application/json',
              )
            }
          >
            <Download className="h-3 w-3" /> Export captions and answers
          </Button>
        </div>
      )}

      {((mode === 'encoder' && enc) ||
        (mode === 'vqa' && vqa) ||
        (mode === 'world-model' && world) ||
        (mode === 'hallucination' && hall)) && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void saveRecords()}>
            <Save className="h-3 w-3" /> Store as benchmark records
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => downloadText(`foundation-${datasetName || 'benchmark'}.ndjson`, serializeNdjson(recordsNow()), 'application/x-ndjson')}
          >
            <Download className="h-3 w-3" /> Export NDJSON
          </Button>
        </div>
      )}
    </div>
  );
}
