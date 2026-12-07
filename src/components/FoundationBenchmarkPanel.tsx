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
 *
 * Results can be stored as tamias.benchmark.v1 records in the active workspace and
 * exported as NDJSON; VLM answers can be exported as tamias.trace.v1 reasoning traces.
 */

import { useState } from 'react';
import { BarChart3, Download, FileSpreadsheet, FolderOpen, Play, Save } from 'lucide-react';
import { foundationRuntime } from '../lib/foundation/runtime';
import { modelRef, sameEmbeddingSpace, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import {
  fileImageSource,
  imageFiles,
  pairImagesWithLabels,
  parseImageLabels,
  parseVqaCsv,
  type VqaItem,
} from '../lib/foundation/dataset';
import { arraySource } from '../lib/foundation/image-source';
import { fromFlat } from '../lib/foundation/eval/linalg';
import {
  compareEncoders,
  encoderRuns,
  evaluateEncoder,
  scoreVqa,
  vqaPrompt,
  type EncoderComparison,
  type EncoderMetrics,
  type VqaScores,
} from '../lib/foundation/eval/benchmark';
import { comparePairedRuns, toBenchmarkRecords, type FoundationRun, type PairedRunComparison } from '../lib/foundation/eval/records';
import { traceFile, vlmResponseToTrace, type ExportedTrace } from '../lib/foundation/eval/trace-export';
import type { WorldModelReport } from '../lib/foundation/engines/ort-engine';
import { appendRecord, serializeNdjson } from '../lib/benchmark/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { downloadText } from '../lib/ui/download';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';

type Mode = 'encoder' | 'vqa' | 'world-model';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}

function pfmt(p: number): string {
  return !Number.isFinite(p) ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3);
}

function folderRef(el: HTMLInputElement | null): void {
  el?.setAttribute('webkitdirectory', '');
}

interface EncoderResult {
  model: LoadedFoundationModel;
  metrics: EncoderMetrics;
  emb: ReturnType<typeof fromFlat>;
  msPerImage: number;
  runs: FoundationRun[];
}

interface VqaResult {
  model: LoadedFoundationModel;
  scores: VqaScores;
  msPerItem: number;
  run: FoundationRun;
  traces: ExportedTrace[];
}

interface WorldResult {
  model: LoadedFoundationModel;
  report: WorldModelReport;
}

function DiffCell({ c }: { c: PairedRunComparison }) {
  return (
    <span title={`${c.test}; 95% CI ${fmt(c.ciLow)} to ${fmt(c.ciHigh)}; n = ${c.n}`}>
      {c.diff >= 0 ? '+' : ''}
      {fmt(c.diff)} <span className="text-slate-500">[{fmt(c.ciLow)}, {fmt(c.ciHigh)}]</span> p {pfmt(c.pValue)}
    </span>
  );
}

export function FoundationBenchmarkPanel() {
  const models = useFoundationStore((s) => s.models);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [mode, setMode] = useState<Mode>('encoder');
  const [selected, setSelected] = useState<string[]>([]);
  const [images, setImages] = useState<File[]>([]);
  const [csv, setCsv] = useState<File | null>(null);
  const [k, setK] = useState(5);
  const [folds, setFolds] = useState(5);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [datasetName, setDatasetName] = useState('');
  const [enc, setEnc] = useState<{ results: EncoderResult[]; pairs: { a: string; b: string; c: EncoderComparison }[]; classes: string[] } | null>(null);
  const [vqa, setVqa] = useState<{ results: VqaResult[]; pairs: { a: string; b: string; c: PairedRunComparison }[] } | null>(null);
  const [world, setWorld] = useState<WorldResult[] | null>(null);

  const task = mode === 'encoder' ? 'embedding' : mode === 'vqa' ? 'vlm' : 'world-model';
  const eligible = models.filter((m) => m.manifest.task === task);
  const chosen = eligible.filter((m) => selected.includes(m.id));

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const runEncoders = () =>
    guarded(async () => {
      if (!csv) throw new Error('Pick the label CSV (file,label).');
      setEnc(null);
      const set = pairImagesWithLabels(images, parseImageLabels(await csv.text()));
      if (set.items.length === 0) throw new Error('No image in the folder is listed in the label CSV.');
      const files = set.items.map((i) => i.file);
      const ids = files.map((f) => f.name);
      const results: EncoderResult[] = [];
      for (const [mi, m] of chosen.entries()) {
        const r = await foundationRuntime().embedSource(m.id, fileImageSource('benchmark', files), (p) =>
          setProgress({ text: `${m.label}: ${p.stage} ${p.done} of ${p.total}`, fraction: (mi + p.done / Math.max(1, p.total)) / chosen.length }),
        );
        setProgress({ text: `${m.label}: kNN, probe and retrieval`, fraction: (mi + 1) / chosen.length });
        await new Promise((res) => setTimeout(res, 0));
        const emb = fromFlat(r.data, r.n, r.d);
        const metrics = evaluateEncoder(emb, set.labels, { k, folds });
        const name = csv.name.replace(/\.csv$/i, '');
        results.push({
          model: m,
          metrics,
          emb,
          msPerImage: r.inferMs / Math.max(1, r.n),
          runs: encoderRuns(metrics, ids, { model: modelRef(m), datasetName: name, inferMs: r.inferMs }),
        });
      }
      const pairs: { a: string; b: string; c: EncoderComparison }[] = [];
      for (let i = 0; i < results.length; i++) {
        for (let j = i + 1; j < results.length; j++) {
          const a = results[i]!;
          const b = results[j]!;
          pairs.push({
            a: a.model.label,
            b: b.model.label,
            c: compareEncoders(a, b, ids, { k, sameSpace: sameEmbeddingSpace(a.model.manifest, b.model.manifest) }),
          });
        }
      }
      setDatasetName(csv.name.replace(/\.csv$/i, ''));
      setEnc({ results, pairs, classes: set.classes });
      const skipped = set.unlabelled.length + set.missingImages.length;
      if (skipped > 0) {
        setNotice(`${set.unlabelled.length} image(s) without a label and ${set.missingImages.length} listed file(s) not found were skipped.`);
      }
    });

  const runVqa = () =>
    guarded(async () => {
      if (!csv) throw new Error('Pick the question CSV (image,question,answer[,options]).');
      setVqa(null);
      const items: VqaItem[] = parseVqaCsv(await csv.text());
      const byName = new Map(images.map((f) => [f.name, f]));
      const missing = items.filter((i) => !byName.has(i.image)).map((i) => i.image);
      if (missing.length > 0) throw new Error(`Images not found in the folder: ${[...new Set(missing)].slice(0, 5).join(', ')}.`);
      const name = csv.name.replace(/\.csv$/i, '');
      const results: VqaResult[] = [];
      for (const [mi, m] of chosen.entries()) {
        if (m.manifest.task !== 'vlm') continue;
        const responses = [];
        const traces: ExportedTrace[] = [];
        let ms = 0;
        for (const [ii, it] of items.entries()) {
          setProgress({ text: `${m.label}: question ${ii + 1} of ${items.length}`, fraction: (mi + ii / items.length) / chosen.length });
          const src = fileImageSource('vqa', [byName.get(it.image)!]);
          const img = await src.get(0);
          const g = await foundationRuntime().generate(m.id, { images: [img], prompt: vqaPrompt(m.manifest.prompt, it.question, it.options) });
          ms += g.ms;
          const itemId = `${ii + 1}:${it.image}`;
          responses.push({ itemId, question: it.question, answer: it.answer, options: it.options, response: g.text });
          traces.push(
            vlmResponseToTrace({ caseId: itemId, modelId: m.label, question: it.question, response: g.text, options: it.options, answer: it.answer }),
          );
        }
        const scores = scoreVqa(responses);
        const closedOnly = items.every((i) => i.options && i.options.length > 0);
        results.push({
          model: m,
          scores,
          msPerItem: ms / Math.max(1, items.length),
          traces,
          run: {
            model: modelRef(m),
            kind: closedOnly ? 'closed-vqa' : 'open-vqa',
            metric: 'correct',
            higherIsBetter: true,
            datasetName: name,
            items: responses.map((r, i) => ({ itemId: r.itemId, imageName: items[i]!.image, value: scores.correct[i]! })),
            inferMs: ms,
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
    guarded(async () => {
      setWorld(null);
      const out: WorldResult[] = [];
      for (const m of chosen) {
        if (m.manifest.task !== 'world-model') continue;
        setProgress({ text: `${m.label}: encoding and predicting`, fraction: out.length / chosen.length });
        const frames = [];
        const src = fileImageSource('clip', images);
        for (let i = 0; i < src.count; i++) frames.push(await src.get(i));
        const tub = m.manifest.input.tubeletSize;
        const ctx = Math.max(tub, Math.floor(frames.length / 2 / tub) * tub);
        const report = await foundationRuntime().worldModel(m.id, arraySource('clip', frames), { protocol: 'causal-future', contextFrames: ctx });
        out.push({ model: m, report });
      }
      setWorld(out);
    });

  const allRuns = (): FoundationRun[] => [
    ...(mode === 'encoder' ? (enc?.results.flatMap((r) => r.runs) ?? []) : []),
    ...(mode === 'vqa' ? (vqa?.results.map((r) => r.run) ?? []) : []),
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
      for (const r of recs) await appendRecord(profileId, r);
      setNotice(`${recs.length} benchmark records stored in the active workspace.`);
    });

  const needsCsv = mode !== 'world-model';
  const canRun = !busy && chosen.length >= 1 && images.length > 0 && (!needsCsv || csv !== null);

  return (
    <div className="space-y-3 text-sm" data-testid="foundation-benchmark-panel">
      <div className="text-xs text-slate-500 dark:text-slate-400">
        Compare loaded foundation models, or quantisations of one model, on the same images. Results stay on this device.
      </div>

      <div className="flex flex-wrap gap-1">
        {(
          [
            ['encoder', 'Encoders: labelled images'],
            ['vqa', 'VLMs: question set'],
            ['world-model', 'World models: clip'],
          ] as const
        ).map(([m, label]) => (
          <Button key={m} size="sm" variant={mode === m ? 'default' : 'outline'} onClick={() => setMode(m)}>
            {label}
          </Button>
        ))}
      </div>

      <div className="space-y-1">
        <div className="text-xs font-medium">Models (pick two or more to compare)</div>
        {eligible.length === 0 && <div className="text-xs text-slate-500">Load a {task} model in the Foundation models panel first.</div>}
        {eligible.map((m) => (
          <label key={m.id} className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={selected.includes(m.id)}
              onChange={() => toggle(m.id)}
              data-testid={`foundation-bench-model-${m.id}`}
            />
            {m.label}
            <span className="text-slate-500">{m.info.provider}</span>
          </label>
        ))}
      </div>

      <label className="block text-xs text-slate-600 dark:text-slate-300">
        <FolderOpen className="mr-1 inline h-3 w-3" />
        {mode === 'world-model' ? 'Frames of one clip (read in name order)' : 'Image folder'}
        <input
          ref={folderRef}
          type="file"
          multiple
          className="mt-1 block w-full text-xs"
          data-testid="foundation-bench-images"
          onChange={(e) => setImages(imageFiles(e.target.files))}
        />
      </label>
      {images.length > 0 && <div className="text-[11px] text-slate-500">{images.length} images.</div>}

      {needsCsv && (
        <label className="block text-xs text-slate-600 dark:text-slate-300">
          <FileSpreadsheet className="mr-1 inline h-3 w-3" />
          {mode === 'encoder' ? 'Labels CSV (file,label)' : 'Questions CSV (image,question,answer,options)'}
          <input
            type="file"
            accept=".csv,text/csv"
            className="mt-1 block w-full text-xs"
            data-testid="foundation-bench-csv"
            onChange={(e) => setCsv(e.target.files?.[0] ?? null)}
          />
        </label>
      )}

      {mode === 'encoder' && (
        <div className="flex flex-wrap gap-3 text-xs">
          <label className="flex items-center gap-1">
            k (kNN)
            <input
              type="number"
              min={1}
              className="w-14 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
              value={k}
              onChange={(e) => setK(Math.max(1, Number(e.target.value)))}
            />
          </label>
          <label className="flex items-center gap-1">
            Probe folds
            <input
              type="number"
              min={2}
              className="w-14 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
              value={folds}
              onChange={(e) => setFolds(Math.max(2, Number(e.target.value)))}
            />
          </label>
        </div>
      )}

      <Button
        size="sm"
        disabled={!canRun}
        onClick={() => void (mode === 'encoder' ? runEncoders() : mode === 'vqa' ? runVqa() : runWorld())}
        data-testid="foundation-bench-run"
      >
        <Play className="h-3 w-3" /> Run benchmark
      </Button>

      {progress && (
        <div className="space-y-1">
          <div className="text-[11px] text-slate-500">{progress.text}</div>
          <Progress value={Math.round(progress.fraction * 100)} />
        </div>
      )}
      {error && <div className="text-xs text-red-600" role="alert">{error}</div>}
      {notice && <div className="text-xs text-slate-600 dark:text-slate-300">{notice}</div>}

      {mode === 'encoder' && enc && (
        <div className="space-y-2" data-testid="foundation-bench-encoder-results">
          <div className="text-xs text-slate-600 dark:text-slate-300">
            <BarChart3 className="mr-1 inline h-3 w-3" />
            {datasetName}: {enc.results[0]?.metrics.n ?? 0} images, {enc.classes.length} classes ({enc.classes.join(', ')})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-left text-slate-500">
                <tr>
                  <th>Model</th>
                  <th>Dim</th>
                  <th title="Leave-one-out weighted kNN accuracy">kNN acc</th>
                  <th title="Logistic regression, stratified k-fold">Probe acc</th>
                  <th>Probe bal. acc</th>
                  <th title="Mean average precision, same-class retrieval">mAP</th>
                  <th>R@1</th>
                  <th title="Effective rank of the embeddings">RankMe</th>
                  <th>ms / image</th>
                </tr>
              </thead>
              <tbody>
                {enc.results.map((r) => (
                  <tr key={r.model.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td>{r.model.label}</td>
                    <td>{r.metrics.d}</td>
                    <td data-testid="foundation-bench-knn">{fmt(r.metrics.knn.accuracy)}</td>
                    <td data-testid="foundation-bench-probe">{fmt(r.metrics.probe.accuracy)}</td>
                    <td>{fmt(r.metrics.probe.balancedAccuracy)}</td>
                    <td>{fmt(r.metrics.retrieval.mAP)}</td>
                    <td>{fmt(r.metrics.retrieval.recallAtK[1])}</td>
                    <td>{fmt(r.metrics.rankMe, 2)}</td>
                    <td>{fmt(r.msPerImage, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {enc.pairs.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]" data-testid="foundation-bench-pairs">
                <thead className="text-left text-slate-500">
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
                    <tr key={`${p.a}|${p.b}`} className="border-t border-slate-100 dark:border-slate-800">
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
              <div className="text-[11px] text-slate-500">
                Accuracy differences use McNemar&apos;s test on the per-image results; AP differences a paired bootstrap.
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'vqa' && vqa && (
        <div className="space-y-2" data-testid="foundation-bench-vqa-results">
          <table className="w-full text-[11px]">
            <thead className="text-left text-slate-500">
              <tr>
                <th>Model</th>
                <th>Accuracy</th>
                <th>Closed acc</th>
                <th>Open EM</th>
                <th>Open token F1</th>
                <th title="Answers that committed to none of the options">No option</th>
                <th title="Share of yes among parsed yes/no answers">Yes share</th>
                <th>s / item</th>
              </tr>
            </thead>
            <tbody>
              {vqa.results.map((r) => (
                <tr key={r.model.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td>{r.model.label}</td>
                  <td>{fmt(r.scores.accuracy)}</td>
                  <td>{fmt(r.scores.closedAccuracy)}</td>
                  <td>{fmt(r.scores.exactMatch)}</td>
                  <td>{fmt(r.scores.tokenF1)}</td>
                  <td>{r.scores.unparsed}</td>
                  <td>{fmt(r.scores.yesRatio, 2)}</td>
                  <td>{fmt(r.msPerItem / 1000, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {vqa.pairs.map((p) => (
            <div key={`${p.a}|${p.b}`} className="text-[11px]">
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
        <table className="w-full text-[11px]" data-testid="foundation-bench-world-results">
          <thead className="text-left text-slate-500">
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
              <tr key={w.model.id} className="border-t border-slate-100 dark:border-slate-800">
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

      {((mode === 'encoder' && enc) || (mode === 'vqa' && vqa)) && (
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
