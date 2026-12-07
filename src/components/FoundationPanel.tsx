/**
 * Foundation models: load an image encoder, a JEPA world model or a vision-language
 * model, then run it on the current series (an `ImageSource` supplied by the shell) or
 * on a folder of images.
 *
 * Model files come from the user's disk, or from Hugging Face only when the user presses
 * "Download"; downloads are kept in this browser's private storage (OPFS). Every model
 * shows its licence, with warnings for gated, non-commercial and research-only terms.
 */

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Boxes, Cpu, Download, FileJson, FolderOpen, HardDrive, Play, Square, Trash2 } from 'lucide-react';
import { licenseAttention, licenseWarnings, parseFoundationManifest, type FoundationManifest, type LicenseInfo } from '../lib/foundation/manifest';
import {
  collectLocalFiles,
  downloadFromHub,
  foundationRuntime,
  loadFromCache,
  type Device,
} from '../lib/foundation/runtime';
import { modelLabel, newModelId, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import type { ImageSource } from '../lib/foundation/image-source';
import { fileImageSource, imageFiles } from '../lib/foundation/dataset';
import { cacheKey, deleteCachedModel } from '../lib/foundation/cache';
import { cosineSimilarityMatrix, fromFlat, l2NormalizeRows } from '../lib/foundation/eval/linalg';
import { traceFile, vlmResponseToTrace } from '../lib/foundation/eval/trace-export';
import type { WorldModelReport } from '../lib/foundation/engines/ort-engine';
import { downloadText } from '../lib/ui/download';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}

/** <input webkitdirectory> without a non-standard JSX attribute. */
function folderRef(el: HTMLInputElement | null): void {
  el?.setAttribute('webkitdirectory', '');
}

export function LicenseBadge({ license }: { license: LicenseInfo }) {
  const warnings = licenseWarnings(license);
  return (
    <div className="space-y-1" data-testid="foundation-license">
      <div className="flex flex-wrap items-center gap-1">
        <Badge variant="outline">{license.spdx ?? license.name}</Badge>
        {warnings.map((w) => (
          <Badge key={w.kind} variant="warn">
            {w.kind.replace(/-/g, ' ')}
          </Badge>
        ))}
        {warnings.length === 0 && <Badge variant="ok">no use restrictions declared</Badge>}
      </div>
      {warnings.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] text-amber-800 dark:text-amber-300">
          {warnings.map((w) => (
            <li key={w.kind}>{w.text}</li>
          ))}
        </ul>
      )}
      {license.notice && <div className="text-[11px] text-slate-500">{license.notice}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
      <div className="font-semibold text-tamias-ink dark:text-slate-100">{title}</div>
      {children}
    </section>
  );
}

function ModelLoader() {
  const add = useFoundationStore((s) => s.add);
  const [manifest, setManifest] = useState<FoundationManifest | null>(null);
  const [picked, setPicked] = useState<File[]>([]);
  const [device, setDevice] = useState<Device>('auto');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  async function onManifest(f: File | undefined) {
    setError(null);
    setNotice(null);
    setManifest(null);
    if (!f) return;
    try {
      setManifest(parseFoundationManifest(JSON.parse(await f.text())));
    } catch (e) {
      setError(`Manifest not accepted: ${(e as Error).message}`);
    }
  }

  async function loadWith(m: FoundationManifest, files: Record<string, Blob>) {
    const id = newModelId(m);
    setProgress({ text: 'Starting the runtime', fraction: 0 });
    const info = await foundationRuntime().load(id, m, files, device, (p) =>
      setProgress({ text: `Loading ${p.file}`, fraction: p.fraction }),
    );
    add({ id, manifest: m, info, label: modelLabel(m) });
    const fellBack = info.attempted.length > 1 ? ` (${info.attempted.slice(0, -1).join(', ')} failed)` : '';
    setNotice(`${modelLabel(m)} loaded on ${info.provider}${fellBack} in ${(info.loadMs / 1000).toFixed(1)} s.`);
  }

  async function run(action: (m: FoundationManifest) => Promise<void>) {
    if (!manifest) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action(manifest);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setProgress(null);
      abort.current = null;
    }
  }

  const fromFiles = () =>
    run(async (m) => {
      const r = collectLocalFiles(m, picked);
      if (r.missing.length > 0) throw new Error(`Missing model files: ${r.missing.join(', ')}.`);
      await loadWith(m, r.files);
    });

  const fromHub = () =>
    run(async (m) => {
      abort.current = new AbortController();
      const files = await downloadFromHub(m, {
        signal: abort.current.signal,
        onProgress: (p) =>
          setProgress({
            text: `Downloading ${p.file} (${p.index + 1} of ${p.count})`,
            fraction: p.total ? p.loaded / p.total : 0,
          }),
      });
      await loadWith(m, files);
    });

  const fromCache = () =>
    run(async (m) => {
      const files = await loadFromCache(m);
      if (!files) throw new Error('No complete copy of this model is stored in this browser.');
      await loadWith(m, files);
    });

  return (
    <Section title="Load a model">
      <label className="block text-xs text-slate-600 dark:text-slate-300">
        <FileJson className="mr-1 inline h-3 w-3" />
        Model manifest (tamias.foundation.v1 JSON)
        <input
          type="file"
          accept=".json,application/json"
          className="mt-1 block w-full text-xs"
          data-testid="foundation-manifest-input"
          onChange={(e) => void onManifest(e.target.files?.[0])}
        />
      </label>

      {manifest && (
        <div className="space-y-2 rounded border border-slate-200 p-2 dark:border-slate-700" data-testid="foundation-manifest-summary">
          <div className="text-xs">
            <b>{manifest.name}</b> {manifest.version} · {manifest.task} · {manifest.runtime}
            {manifest.source && <span className="text-slate-500"> · {manifest.source.hfRepo}</span>}
          </div>
          {manifest.description && <div className="text-[11px] text-slate-500">{manifest.description}</div>}
          <LicenseBadge license={manifest.license} />

          <label className="block text-xs text-slate-600 dark:text-slate-300">
            Model files
            <input
              type="file"
              multiple
              className="mt-1 block w-full text-xs"
              data-testid="foundation-model-files"
              onChange={(e) => setPicked([...(e.target.files ?? [])])}
            />
          </label>
          <label className="block text-xs text-slate-600 dark:text-slate-300">
            <FolderOpen className="mr-1 inline h-3 w-3" />
            or a model folder
            <input
              ref={folderRef}
              type="file"
              multiple
              className="mt-1 block w-full text-xs"
              data-testid="foundation-model-folder"
              onChange={(e) => setPicked([...(e.target.files ?? [])])}
            />
          </label>

          <label className="flex items-center gap-2 text-xs">
            <Cpu className="h-3 w-3 text-slate-400" />
            Device
            <select
              className="rounded border border-slate-300 bg-white px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800"
              value={device}
              onChange={(e) => setDevice(e.target.value as Device)}
            >
              <option value="auto">WebGPU, else WASM</option>
              <option value="webgpu">WebGPU</option>
              <option value="wasm">WASM (CPU)</option>
            </select>
          </label>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || picked.length === 0} onClick={() => void fromFiles()} data-testid="foundation-load-files">
              <HardDrive className="h-3 w-3" /> Load from files
            </Button>
            {manifest.source && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || manifest.license.gated}
                  onClick={() => void fromHub()}
                  title={`Fetch ${manifest.source.hfRepo} from huggingface.co and keep it in this browser`}
                >
                  <Download className="h-3 w-3" /> Download from Hugging Face
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void fromCache()}>
                  Use stored copy
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void deleteCachedModel(cacheKey(manifest)).then(() => setNotice('Stored copy removed from this browser.'))
                  }
                >
                  Remove stored copy
                </Button>
              </>
            )}
            {busy && abort.current && (
              <Button size="sm" variant="danger" onClick={() => abort.current?.abort()}>
                <Square className="h-3 w-3" /> Cancel
              </Button>
            )}
          </div>
          {manifest.source && (
            <div className="text-[11px] text-slate-500">
              {manifest.license.gated
                ? 'Gated model: accept its terms on huggingface.co, download the files there and load them as a folder.'
                : 'Download fetches the model files from huggingface.co once; images never leave this device.'}
            </div>
          )}
        </div>
      )}

      {progress && (
        <div className="space-y-1">
          <div className="text-[11px] text-slate-500">{progress.text}</div>
          <Progress value={Math.round(progress.fraction * 100)} />
        </div>
      )}
      {notice && <div className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="foundation-load-notice">{notice}</div>}
      {error && <div className="text-xs text-red-600" role="alert">{error}</div>}
    </Section>
  );
}

function LoadedModels() {
  const models = useFoundationStore((s) => s.models);
  const remove = useFoundationStore((s) => s.remove);
  if (models.length === 0) return <div className="text-xs text-slate-500">No foundation model loaded.</div>;
  return (
    <table className="w-full text-[11px]" data-testid="foundation-loaded-models">
      <thead className="text-left text-slate-500">
        <tr>
          <th>Model</th>
          <th>Task</th>
          <th>Device</th>
          <th>Load</th>
          <th title="SHA-256 of the model file, or for Transformers.js folders a fingerprint (first and last MiB and size of each file)">
            Identity
          </th>
          <th />
        </tr>
      </thead>
      <tbody>
        {models.map((m) => (
          <tr key={m.id} className="border-t border-slate-100 dark:border-slate-800">
            <td>
              {m.label}
              {licenseAttention(m.manifest.license).length > 0 && (
                <Badge variant="warn" className="ml-1" title={licenseAttention(m.manifest.license).map((w) => w.text).join(' ')}>
                  licence terms
                </Badge>
              )}
            </td>
            <td>{m.manifest.task}</td>
            <td title={`Tried: ${m.info.attempted.join(', ')}`} data-testid="foundation-model-device">
              {m.info.provider}
            </td>
            <td>{(m.info.loadMs / 1000).toFixed(1)} s</td>
            <td>
              <span className="text-slate-500">{m.info.hashKind === 'fingerprint' ? 'fingerprint ' : 'SHA-256 '}</span>
              <span className="font-mono">{m.info.sha256.slice(0, 10)}</span>
            </td>
            <td>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Unload ${m.label}`}
                onClick={() => void foundationRuntime().unload(m.id).then(() => remove(m.id))}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface EmbeddingView {
  model: string;
  ids: string[];
  names: string[];
  n: number;
  d: number;
  data: Float32Array;
  msPerImage: number;
  pooling?: string;
}

function EmbeddingTable({ r }: { r: EmbeddingView }) {
  const rows = useMemo(() => {
    const shown = Math.min(r.n, 200);
    const e = fromFlat(r.data, r.n, r.d);
    const norms = Array.from({ length: shown }, (_, i) => {
      let s = 0;
      for (let j = 0; j < r.d; j++) s += r.data[i * r.d + j]! ** 2;
      return Math.sqrt(s);
    });
    let nearest: { name: string; cos: number }[] | null = null;
    if (r.n > 1 && r.n <= 2000) {
      const u = l2NormalizeRows(e);
      const sim = cosineSimilarityMatrix(u, u);
      nearest = norms.map((_, i) => {
        let best = -1;
        let bv = -Infinity;
        for (let j = 0; j < r.n; j++) {
          if (j !== i && sim[i * r.n + j]! > bv) {
            bv = sim[i * r.n + j]!;
            best = j;
          }
        }
        return { name: r.ids[best]!, cos: bv };
      });
    }
    return norms.map((norm, i) => ({ name: r.ids[i]!, norm, nn: nearest?.[i] }));
  }, [r]);

  return (
    <div className="space-y-1" data-testid="foundation-embedding-results">
      <div className="text-xs text-slate-600 dark:text-slate-300">
        {r.model}: {r.n} images, {r.d} dimensions, {fmt(r.msPerImage, 1)} ms per image
        {r.pooling && <span data-testid="foundation-embedding-pooling">, pooling: {r.pooling}</span>}
      </div>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-[11px]">
          <thead className="text-left text-slate-500">
            <tr>
              <th>Image</th>
              <th>L2 norm</th>
              <th>Nearest image</th>
              <th>Cosine</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className="border-t border-slate-100 dark:border-slate-800">
                <td>{row.name}</td>
                <td>{fmt(row.norm)}</td>
                <td>{row.nn?.name ?? '—'}</td>
                <td>{fmt(row.nn?.cos)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.n > rows.length && <div className="text-[11px] text-slate-500">First {rows.length} of {r.n} images shown.</div>}
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          downloadText(
            'embeddings.json',
            JSON.stringify({
              model: r.model,
              dim: r.d,
              pooling: r.pooling,
              items: r.ids.map((id, i) => ({ id, name: r.names[i], embedding: Array.from(r.data.subarray(i * r.d, (i + 1) * r.d)) })),
            }),
            'application/json',
          )
        }
      >
        <Download className="h-3 w-3" /> Export embeddings
      </Button>
    </div>
  );
}

export function WorldModelTable({ r }: { r: WorldModelReport }) {
  return (
    <div className="space-y-1 text-[11px]" data-testid="foundation-worldmodel-results">
      <div className="flex flex-wrap items-center gap-1">
        <Badge variant="outline">{r.protocol}</Badge>
        <Badge variant="outline">context encoding: {r.contextEncoding}</Badge>
        {r.leaky ? (
          <Badge variant="warn" title="Context tokens could attend to target content inside the encoder; errors are optimistic.">
            leaky
          </Badge>
        ) : (
          <Badge variant="ok">no target leakage</Badge>
        )}
      </div>
      {r.causal && (
        <table className="w-full">
          <thead className="text-left text-slate-500">
            <tr>
              <th>Context frames</th>
              <th>Targets</th>
              <th>L1</th>
              <th>Cosine</th>
              <th>Mean-context L1</th>
              <th>Copy-last L1</th>
              <th>L1 / mean-context</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{r.causal.contextFrames}</td>
              <td>{r.causal.targets}</td>
              <td data-testid="foundation-latent-l1">{fmt(r.causal.l1, 4)}</td>
              <td>{fmt(r.causal.cosine, 4)}</td>
              <td>{fmt(r.causal.baselineMeanL1, 4)}</td>
              <td>{fmt(r.causal.baselineCopyLastL1, 4)}</td>
              <td>{fmt(r.causal.relativeToMean, 3)}</td>
            </tr>
          </tbody>
        </table>
      )}
      {r.curve && (
        <table className="w-full">
          <thead className="text-left text-slate-500">
            <tr>
              <th>Mask ratio</th>
              <th>Targets</th>
              <th>L1</th>
              <th>Cosine</th>
              <th>Mean-context L1</th>
              <th>L1 / mean-context</th>
            </tr>
          </thead>
          <tbody>
            {r.curve.map((p) => (
              <tr key={p.ratio} className="border-t border-slate-100 dark:border-slate-800">
                <td>{p.ratio}</td>
                <td>{p.targets}</td>
                <td>{fmt(p.l1, 4)}</td>
                <td>{fmt(p.cosine, 4)}</td>
                <td>{fmt(p.baselineMeanL1, 4)}</td>
                <td>{fmt(p.relativeToMean, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="text-slate-500">
        Token grid {r.tokenGrid.t}×{r.tokenGrid.h}×{r.tokenGrid.w}, width {r.dim}; encoder {fmt(r.encoderMs, 0)} ms, predictor{' '}
        {fmt(r.predictorMs, 0)} ms.
      </div>
    </div>
  );
}

function ModelRunner({ imageSource }: { imageSource?: ImageSource | null }) {
  const models = useFoundationStore((s) => s.models);
  const [modelId, setModelId] = useState('');
  const [useSeries, setUseSeries] = useState(Boolean(imageSource));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [embedding, setEmbedding] = useState<EmbeddingView | null>(null);
  const [world, setWorld] = useState<WorldModelReport | null>(null);
  const [protocol, setProtocol] = useState<'causal-future' | 'tube'>('causal-future');
  const [contextFrames, setContextFrames] = useState(0);
  const [prompt, setPrompt] = useState('Describe the main findings in this image.');
  const [imageIndex, setImageIndex] = useState(0);
  const [reasoning, setReasoning] = useState(false);
  const [answer, setAnswer] = useState('');
  const [genInfo, setGenInfo] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const model: LoadedFoundationModel | undefined = models.find((m) => m.id === modelId) ?? models[0];
  const source: ImageSource | null = useSeries && imageSource ? imageSource : files.length > 0 ? fileImageSource('folder', files) : null;

  async function guarded(fn: (signal: AbortSignal) => Promise<void>) {
    const ctl = new AbortController();
    abortRef.current = ctl;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn(ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) setNotice('Cancelled.');
      else setError((e as Error).message);
    } finally {
      abortRef.current = null;
      setBusy(false);
      setProgress(null);
    }
  }

  const runEmbedding = () =>
    guarded(async (signal) => {
      if (!model || !source) return;
      setEmbedding(null);
      const r = await foundationRuntime().embedSource(model.id, source, {
        signal,
        onProgress: (p) => setProgress(p.done / Math.max(1, p.total)),
      });
      setEmbedding({
        model: model.label,
        ids: r.ids,
        names: r.names,
        n: r.n,
        d: r.d,
        data: r.data,
        msPerImage: r.inferMs / Math.max(1, r.n),
        pooling: r.pooling,
      });
    });

  const runWorld = () =>
    guarded(async (signal) => {
      if (!model || !source || model.manifest.task !== 'world-model') return;
      setWorld(null);
      const tub = model.manifest.input.tubeletSize;
      const ctx = contextFrames > 0 ? contextFrames : Math.max(tub, Math.floor(source.count / 2 / tub) * tub);
      setWorld(
        await foundationRuntime().worldModel(
          model.id,
          source,
          protocol === 'causal-future'
            ? { protocol, contextFrames: ctx }
            : { protocol, ratios: [0.25, 0.5, 0.75], seeds: [0, 1, 2] },
          signal,
        ),
      );
    });

  const runVlm = () =>
    guarded(async (signal) => {
      if (!model || !source || model.manifest.task !== 'vlm') return;
      setAnswer('');
      setGenInfo(null);
      const idx = Math.min(Math.max(0, imageIndex), source.count - 1);
      const item = await source.get(idx);
      const suffix = reasoning ? model.manifest.prompt?.reasoningSuffix ?? 'Think step by step, then give the final answer on its own line.' : '';
      const text = suffix ? `${prompt}\n${suffix}` : prompt;
      const r = await foundationRuntime().generate(model.id, { images: [item], prompt: text }, (piece) => setAnswer((a) => a + piece), signal);
      setAnswer(r.text);
      const s = (ms: number) => (ms / 1000).toFixed(1);
      setGenInfo(
        `${r.cancelled ? 'Stopped after ' : ''}${r.tokens} tokens in ${s(r.ms)} s (preprocessing ${s(r.preprocessMs)} s, generation ${s(r.generateMs)} s) · ${r.decoding.doSample ? `sampling (T ${r.decoding.temperature ?? 1})` : 'greedy decoding'} · image ${item.id}`,
      );
    });

  if (models.length === 0) return null;

  return (
    <Section title="Run">
      <label className="flex items-center gap-2 text-xs">
        <Boxes className="h-3 w-3 text-slate-400" />
        Model
        <select
          className="flex-1 rounded border border-slate-300 bg-white px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800"
          value={model?.id ?? ''}
          onChange={(e) => setModelId(e.target.value)}
          data-testid="foundation-run-model"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {m.manifest.task}
            </option>
          ))}
        </select>
      </label>

      <div className="space-y-1 text-xs">
        {imageSource && (
          <label className="flex items-center gap-2">
            <input type="radio" checked={useSeries} onChange={() => setUseSeries(true)} />
            Current series ({imageSource.label}, {imageSource.count} images)
          </label>
        )}
        <label className="flex items-center gap-2">
          <input type="radio" checked={!useSeries || !imageSource} onChange={() => setUseSeries(false)} />
          Images from a folder
        </label>
        {(!useSeries || !imageSource) && (
          <input
            ref={folderRef}
            type="file"
            multiple
            className="block w-full text-xs"
            data-testid="foundation-run-images"
            onChange={(e) => setFiles(imageFiles(e.target.files))}
          />
        )}
        {source && <div className="text-[11px] text-slate-500">{source.count} images selected.</div>}
      </div>

      {model?.manifest.task === 'embedding' && (
        <Button size="sm" disabled={busy || !source} onClick={() => void runEmbedding()} data-testid="foundation-run-embed">
          <Play className="h-3 w-3" /> Compute embeddings
        </Button>
      )}

      {model?.manifest.task === 'world-model' && (
        <div className="space-y-1 text-xs">
          <div className="text-[11px] text-slate-500">
            The images are read in path order as the frames of one clip ({model.manifest.input.frames} frames expected
            {model.manifest.tokens.dynamicFrames ? ', fewer allowed' : ''}).
          </div>
          <label className="flex items-center gap-2">
            Protocol
            <select
              className="rounded border border-slate-300 bg-white px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800"
              value={protocol}
              onChange={(e) => setProtocol(e.target.value as 'causal-future' | 'tube')}
            >
              <option value="causal-future">Predict future frames from past frames</option>
              <option value="tube">Masked tubes, by mask ratio</option>
            </select>
          </label>
          {protocol === 'causal-future' && (
            <label className="flex items-center gap-2">
              Context frames (0 = first half)
              <input
                type="number"
                min={0}
                className="w-16 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
                value={contextFrames}
                onChange={(e) => setContextFrames(Number(e.target.value))}
              />
            </label>
          )}
          <Button size="sm" disabled={busy || !source} onClick={() => void runWorld()} data-testid="foundation-run-world">
            <Play className="h-3 w-3" /> Measure latent prediction error
          </Button>
        </div>
      )}

      {model?.manifest.task === 'vlm' && (
        <div className="space-y-1 text-xs">
          <label className="flex items-center gap-2">
            Image number
            <input
              type="number"
              min={0}
              className="w-16 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
              value={imageIndex}
              onChange={(e) => setImageIndex(Number(e.target.value))}
            />
          </label>
          <textarea
            className="block h-20 w-full rounded border border-slate-300 p-1 text-xs dark:border-slate-600 dark:bg-slate-800"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={reasoning} onChange={(e) => setReasoning(e.target.checked)} />
            Ask for step-by-step reasoning
          </label>
          <Button size="sm" disabled={busy || !source} onClick={() => void runVlm()} data-testid="foundation-run-ask">
            <Play className="h-3 w-3" /> Ask
          </Button>
          {(answer || genInfo) && (
            <div className="space-y-1">
              <pre
                className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[11px] dark:bg-slate-800"
                data-testid="foundation-vlm-answer"
              >
                {answer}
              </pre>
              {genInfo && (
                <div className="text-[11px] text-slate-500" data-testid="foundation-vlm-info">
                  {genInfo}
                </div>
              )}
              {genInfo && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    downloadText(
                      'reasoning-trace.json',
                      traceFile(
                        [vlmResponseToTrace({ caseId: `image-${imageIndex}`, modelId: model.label, question: prompt, response: answer })],
                        `${model.label} answer`,
                      ),
                      'application/json',
                    )
                  }
                >
                  <Download className="h-3 w-3" /> Export as reasoning trace
                </Button>
              )}
            </div>
          )}
          <div className="text-[11px] text-slate-500">Model output is not a diagnosis. Review every answer against the image.</div>
        </div>
      )}

      {busy && (
        <Button size="sm" variant="danger" onClick={() => abortRef.current?.abort()} data-testid="foundation-run-cancel">
          <Square className="h-3 w-3" /> Cancel
        </Button>
      )}
      {busy && progress !== null && <Progress value={Math.round(progress * 100)} />}
      {notice && <div className="text-xs text-slate-600 dark:text-slate-300">{notice}</div>}
      {error && <div className="text-xs text-red-600" role="alert">{error}</div>}
      {embedding && model?.manifest.task === 'embedding' && <EmbeddingTable r={embedding} />}
      {world && model?.manifest.task === 'world-model' && <WorldModelTable r={world} />}
    </Section>
  );
}

export interface FoundationPanelProps {
  /** Slices or tiles of the series in view; null when none is loaded. */
  imageSource?: ImageSource | null;
}

export function FoundationPanel({ imageSource = null }: FoundationPanelProps) {
  return (
    <div className="space-y-3 text-sm" data-testid="foundation-panel">
      <div className="text-xs text-slate-500 dark:text-slate-400">
        Run image encoders, JEPA world models and vision-language models in this browser. Research use only.
      </div>
      <LoadedModels />
      <ModelLoader />
      <ModelRunner imageSource={imageSource} />
    </div>
  );
}
