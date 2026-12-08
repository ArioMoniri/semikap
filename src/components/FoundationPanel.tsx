/**
 * Foundation models: load an image encoder, a JEPA world model or a vision-language
 * model, then run it on the current series (an `ImageSource` supplied by the shell) or
 * on a folder of images.
 *
 * Model files come from the user's disk, or from Hugging Face only when the user presses
 * "Download"; downloads are kept in this browser's private storage (OPFS). Every model
 * shows its licence, with warnings for gated, non-commercial and research-only terms. A
 * non-commercial model cannot be loaded by any path until the user ticks that they will
 * use it only for non-commercial research (kept per profile, model and revision; see
 * lib/foundation/license-ack).
 *
 * Loaded models, settings, stored copies and embeddings belong to the active profile
 * (lib/foundation/store.ts, lib/foundation/profile-state.ts).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Boxes, Cpu, Download, HardDrive, Play, Square, Trash2 } from 'lucide-react';
import { licenseAttention, licenseWarnings, parseFoundationManifest, type FoundationManifest, type LicenseInfo } from '../lib/foundation/manifest';
import {
  collectLocalFiles,
  downloadFromHub,
  foundationRuntime,
  loadFromCache,
  type Device,
} from '../lib/foundation/runtime';
import { modelLabel, newModelId, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import {
  downloadForProfile,
  removeStoredFoundationModel,
  storedFoundationModels,
  type CachedEmbedding,
} from '../lib/foundation/profile-state';
import type { ImageSource } from '../lib/foundation/image-source';
import { fileImageSource, imageFiles } from '../lib/foundation/dataset';
import { cacheKey, deleteCachedModel } from '../lib/foundation/cache';
import { licenseAckLabel, licenseGate, listLicenseAcks, setLicenseAck, type LoadPath } from '../lib/foundation/license-ack';
import { cosineSimilarityMatrix, fromFlat, l2NormalizeRows } from '../lib/foundation/eval/linalg';
import { traceFile, vlmResponseToTrace } from '../lib/foundation/eval/trace-export';
import type { WorldModelReport } from '../lib/foundation/engines/ort-engine';
import type { FlorenceResult } from '../lib/foundation/engines/tjs-engine';
import { FLORENCE_TASKS, type FlorenceTask } from '../lib/foundation/florence';
import { downloadText } from '../lib/ui/download';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Checkbox, Field, Select } from './ui/Input';
import { recommendedFoundationModels } from '../lib/registry/recommended';
import { count } from '../lib/ui/format';
import { Progress } from './ui/Progress';
import { EmptyState } from './ui/EmptyState';
import { InlineMessage } from './ui/Panel';
import { TOY_DEMO_NOTE, isToyDemo, loadToyDemo } from '../lib/foundation/toy-demo';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}

function LicenseBadge({ license }: { license: LicenseInfo }) {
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
        <ul className="list-disc pl-4 text-caption text-warning">
          {warnings.map((w) => (
            <li key={w.kind}>{w.text}</li>
          ))}
        </ul>
      )}
      {license.notice && <div className="text-caption text-muted">{license.notice}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t border-line pt-3">
      <h3 className="text-title font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}

function ModelLoader() {
  const add = useFoundationStore((s) => s.add);
  const device = useFoundationStore((s) => s.settings.device);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const [manifest, setManifest] = useState<FoundationManifest | null>(null);
  const [picked, setPicked] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const recommended = useMemo(() => recommendedFoundationModels(), []);
  const [recommendedId, setRecommendedId] = useState('');
  const profileId = useFoundationStore((s) => s.profileId);
  // Bumped after each answer so the profile's acknowledgements are read again.
  const [, setAckVersion] = useState(0);
  const ackKeys = profileId ? listLicenseAcks(profileId) : [];
  const gate = manifest ? licenseGate(manifest, ackKeys) : null;

  function onAck(on: boolean) {
    if (!manifest || !profileId) return;
    setLicenseAck(profileId, manifest, on);
    setAckVersion((v) => v + 1);
  }

  function onRecommended(id: string) {
    setRecommendedId(id);
    setError(null);
    setNotice(null);
    setManifest(recommended.find((r) => r.id === id)?.manifest ?? null);
  }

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
    const owner = useFoundationStore.getState().profileId;
    setProgress({ text: 'Starting the runtime', fraction: 0 });
    const info = await foundationRuntime().load(id, m, files, device, (p) =>
      setProgress({ text: `Loading ${p.file}`, fraction: p.fraction }),
    );
    if (useFoundationStore.getState().profileId !== owner) {
      // The profile changed while the model loaded: it must not appear in the next profile.
      await foundationRuntime().unload(id);
      throw new Error('The profile changed while the model was loading, so it was not kept.');
    }
    add({ id, manifest: m, info, label: modelLabel(m) });
    const fellBack = info.attempted.length > 1 ? ` (${info.attempted.slice(0, -1).join(', ')} failed)` : '';
    setNotice(`${modelLabel(m)} loaded on ${info.provider}${fellBack} in ${(info.loadMs / 1000).toFixed(1)} s.`);
  }

  async function run(path: LoadPath, action: (m: FoundationManifest) => Promise<void>) {
    if (!manifest) return;
    if (!licenseGate(manifest, ackKeys).allowed[path]) {
      setError(
        manifest.license.nonCommercial
          ? 'Confirm non-commercial research use of this model before loading it.'
          : 'This model cannot be downloaded here.',
      );
      return;
    }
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
    run('files', async (m) => {
      const r = collectLocalFiles(m, picked);
      if (r.missing.length > 0) throw new Error(`Missing model files: ${r.missing.join(', ')}.`);
      await loadWith(m, r.files);
    });

  const fromHub = () =>
    run('hub', async (m) => {
      const controller = new AbortController();
      abort.current = controller;
      // The profile that starts the download owns the stored copy, even if the user switches meanwhile.
      await downloadForProfile({
        activeProfile: () => useFoundationStore.getState().profileId,
        cacheKey: cacheKey(m),
        download: () =>
          downloadFromHub(m, {
            signal: controller.signal,
            onProgress: (p) =>
              setProgress({
                text: `Downloading ${p.file} (${p.index + 1} of ${p.count})`,
                fraction: p.total ? p.loaded / p.total : 0,
              }),
          }),
        load: (files) => loadWith(m, files),
      });
    });

  // Stored copies are shared bytes, but a profile only uses the ones it downloaded.
  const fromCache = () =>
    run('cache', async (m) => {
      const profileId = useFoundationStore.getState().profileId;
      const files = profileId && storedFoundationModels(profileId).includes(cacheKey(m)) ? await loadFromCache(m) : null;
      if (!files) throw new Error('No complete copy of this model is stored for this profile.');
      await loadWith(m, files);
    });

  async function removeStored(m: FoundationManifest) {
    const key = cacheKey(m);
    const profileId = useFoundationStore.getState().profileId;
    const { usedElsewhere } = profileId ? removeStoredFoundationModel(profileId, key) : { usedElsewhere: false };
    if (!usedElsewhere) await deleteCachedModel(key);
    setNotice('Stored copy removed for this profile.');
  }

  return (
    <Section title="Load a model">
      <Field
        label="Recommended model"
        help="Curated in-browser models with their licence. Picking one fills in the manifest; nothing downloads until you ask."
      >
        <Select value={recommendedId} onChange={(e) => onRecommended(e.target.value)} data-testid="foundation-recommended">
          <option value="">Choose a recommended model…</option>
          {recommended.map((r) => (
            <option key={r.id} value={r.id}>
              {r.manifest.name} · {r.task} · {r.sizeMb} MB · {r.licenseTags.join(', ')}
            </option>
          ))}
        </Select>
      </Field>
      {recommendedId && (
        <div className="text-caption text-muted">{recommended.find((r) => r.id === recommendedId)?.note}</div>
      )}
      <FilePicker
        label="Or a model manifest"
        help="A tamias.foundation.v1 JSON file."
        accept=".json,application/json"
        testId="foundation-manifest-input"
        onFiles={(f) => {
          setRecommendedId('');
          void onManifest(f[0]);
        }}
      />

      {manifest && (
        <div className="space-y-2 rounded border border-line p-2" data-testid="foundation-manifest-summary">
          <div className="text-body-sm">
            <b>{manifest.name}</b> {manifest.version} · {manifest.task} · {manifest.runtime}
            {manifest.source && <span className="text-muted"> · {manifest.source.hfRepo}</span>}
          </div>
          {manifest.description && <div className="text-caption text-muted">{manifest.description}</div>}
          <LicenseBadge license={manifest.license} />
          {gate?.needsAck && (
            <div className="space-y-1">
              <Checkbox
                checked={gate.acknowledged}
                disabled={!profileId}
                onChange={(e) => onAck(e.target.checked)}
                label={licenseAckLabel(manifest.license)}
                data-testid="foundation-license-ack"
              />
              {!gate.acknowledged && (
                <div className="text-caption text-muted">Loading stays off until you confirm. Your answer is kept for this profile and this model revision.</div>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <FilePicker label="Model files" multiple testId="foundation-model-files" onFiles={setPicked} />
            <FilePicker label="Or a model folder" directory testId="foundation-model-folder" onFiles={setPicked} />
          </div>

          <label className="flex items-center gap-2 text-body-sm">
            <Cpu className="h-3 w-3 text-subtle" />
            Device
            <select
              className="rounded-sm border border-line-control bg-raised h-7 px-2"
              value={device}
              onChange={(e) => setSettings({ device: e.target.value as Device })}
            >
              <option value="auto">WebGPU, else WASM</option>
              <option value="webgpu">WebGPU</option>
              <option value="wasm">WASM (CPU)</option>
            </select>
          </label>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || picked.length === 0 || !gate?.allowed.files} onClick={() => void fromFiles()} data-testid="foundation-load-files">
              <HardDrive className="h-3 w-3" /> Load from files
            </Button>
            {manifest.source && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !gate?.allowed.hub}
                  onClick={() => void fromHub()}
                  data-testid="foundation-load-hub"
                  title={`Fetch ${manifest.source.hfRepo} from huggingface.co and keep it in this browser`}
                >
                  <Download className="h-3 w-3" /> Download from Hugging Face
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || !gate?.allowed.cache}
                  onClick={() => void fromCache()}
                  data-testid="foundation-load-cache"
                >
                  Use stored copy
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void removeStored(manifest)}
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
            <div className="text-caption text-muted">
              {manifest.license.gated
                ? 'Gated model: accept its terms on huggingface.co, download the files there and load them as a folder.'
                : 'Download fetches the model files from huggingface.co once; images never leave this device.'}
            </div>
          )}
        </div>
      )}

      {progress && (
        <div className="space-y-1">
          <div className="text-caption text-muted">{progress.text}</div>
          <Progress value={Math.round(progress.fraction * 100)} />
        </div>
      )}
      {notice && <div className="text-body-sm text-success" data-testid="foundation-load-notice">{notice}</div>}
      {error && <div className="text-body-sm text-danger" role="alert">{error}</div>}
    </Section>
  );
}

function LoadedModels({ onTryExample }: { onTryExample(): Promise<void> }) {
  const models = useFoundationStore((s) => s.models);
  const remove = useFoundationStore((s) => s.remove);
  if (models.length === 0) {
    return (
      <EmptyState
        compact
        title="No foundation model loaded"
        example={{
          onLoad: onTryExample,
          focusTarget: () => document.querySelector<HTMLElement>('[data-testid="foundation-embedding-results"]'),
        }}
      >
        Choose a recommended model or a manifest under Load a model. The example is a toy demo.
      </EmptyState>
    );
  }
  return (
    <table className="w-full text-caption" data-testid="foundation-loaded-models">
      <thead className="text-left text-muted">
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
          <tr key={m.id} className="border-t border-line">
            <td>
              {m.label}
              {isToyDemo(m.manifest) && (
                <Badge variant="outline" className="ml-1">
                  toy demo
                </Badge>
              )}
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
              <span className="text-muted">{m.info.hashKind === 'fingerprint' ? 'fingerprint ' : 'SHA-256 '}</span>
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

function EmbeddingTable({ r }: { r: CachedEmbedding }) {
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
      <div className="text-body-sm text-muted">
        {r.model}: {count(r.n, 'image')}, {r.d} dimensions, {fmt(r.msPerImage, 1)} ms per image
        {r.pooling && <span data-testid="foundation-embedding-pooling">, pooling: {r.pooling}</span>}
      </div>
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-caption">
          <thead className="text-left text-muted">
            <tr>
              <th>Image</th>
              <th>L2 norm</th>
              <th>Nearest image</th>
              <th>Cosine</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className="border-t border-line">
                <td>{row.name}</td>
                <td>{fmt(row.norm)}</td>
                <td>{row.nn?.name ?? '—'}</td>
                <td>{fmt(row.nn?.cos)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.n > rows.length && <div className="text-caption text-muted">First {rows.length} of {count(r.n, 'image')} shown.</div>}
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

function WorldModelTable({ r }: { r: WorldModelReport }) {
  return (
    <div className="space-y-1 text-caption" data-testid="foundation-worldmodel-results">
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
          <thead className="text-left text-muted">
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
          <thead className="text-left text-muted">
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
              <tr key={p.ratio} className="border-t border-line">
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
      <div className="text-muted">
        Token grid {r.tokenGrid.t}×{r.tokenGrid.h}×{r.tokenGrid.w}, width {r.dim}; encoder {fmt(r.encoderMs, 0)} ms, predictor{' '}
        {fmt(r.predictorMs, 0)} ms.
      </div>
    </div>
  );
}

function ModelRunner({ imageSource, example }: { imageSource?: ImageSource | null; example: File[] | null }) {
  const models = useFoundationStore((s) => s.models);
  const runModel = useFoundationStore((s) => s.settings.runModel);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const embedding = useFoundationStore((s) => s.embedding);
  const setEmbedding = useFoundationStore((s) => s.setEmbedding);
  const [useSeries, setUseSeries] = useState(Boolean(imageSource));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [world, setWorld] = useState<WorldModelReport | null>(null);
  const [protocol, setProtocol] = useState<'causal-future' | 'tube'>('causal-future');
  const [contextFrames, setContextFrames] = useState(0);
  const [prompt, setPrompt] = useState('Describe the main findings in this image.');
  const [imageIndex, setImageIndex] = useState(0);
  const [reasoning, setReasoning] = useState(false);
  const [answer, setAnswer] = useState('');
  const [genInfo, setGenInfo] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [florenceTask, setFlorenceTask] = useState<FlorenceTask>('<DETAILED_CAPTION>');
  const [florenceText, setFlorenceText] = useState('');
  const [florence, setFlorence] = useState<{ result: FlorenceResult; image: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const model: LoadedFoundationModel | undefined = models.find((m) => m.info.sha256 === runModel) ?? models[0];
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

  const runEmbedding = (on: ImageSource | null = source) =>
    guarded(async (signal) => {
      if (!model || !on) return;
      const owner = useFoundationStore.getState().profileId;
      setEmbedding(null);
      const r = await foundationRuntime().embedSource(model.id, on, {
        signal,
        onProgress: (p) => setProgress(p.done / Math.max(1, p.total)),
      });
      // Embeddings of one profile never land in the next one.
      if (useFoundationStore.getState().profileId !== owner) return;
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

  // The toy demo's images replace the folder pick and their embeddings are computed at once
  // (this render already has the toy encoder as the run model).
  useEffect(() => {
    if (!example) return;
    setFiles(example);
    setUseSeries(false);
    if (model?.manifest.task === 'embedding') void runEmbedding(fileImageSource('folder', example));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per example load
  }, [example]);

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

  const runFlorence = () =>
    guarded(async (signal) => {
      if (!model || !source || model.manifest.task !== 'vlm') return;
      setFlorence(null);
      const idx = Math.min(Math.max(0, imageIndex), source.count - 1);
      const item = await source.get(idx);
      const result = await foundationRuntime().florence(model.id, { image: item, task: florenceTask, text: florenceText }, signal);
      setFlorence({ result, image: item.id });
    });

  const isFlorence = model?.manifest.task === 'vlm' && model.manifest.architecture === 'florence-2';
  const florenceInfo = FLORENCE_TASKS.find((t) => t.token === florenceTask);

  if (models.length === 0) {
    // The profile's last embeddings stay readable after its models were unloaded.
    if (!embedding) return null;
    return (
      <Section title="Last embeddings">
        <EmbeddingTable r={embedding} />
      </Section>
    );
  }

  return (
    <Section title="Run">
      {model && isToyDemo(model.manifest) && (
        <InlineMessage role="note">
          {TOY_DEMO_NOTE}
        </InlineMessage>
      )}
      <label className="flex items-center gap-2 text-body-sm">
        <Boxes className="h-3 w-3 text-subtle" />
        Model
        <select
          className="flex-1 rounded-sm border border-line-control bg-raised h-7 px-2"
          value={model?.id ?? ''}
          onChange={(e) => setSettings({ runModel: models.find((m) => m.id === e.target.value)?.info.sha256 ?? null })}
          data-testid="foundation-run-model"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {m.manifest.task}
            </option>
          ))}
        </select>
      </label>

      <div className="space-y-1 text-body-sm">
        {imageSource && (
          <label className="flex items-center gap-2">
            <input type="radio" checked={useSeries} onChange={() => setUseSeries(true)} />
            Current series ({imageSource.label}, {count(imageSource.count, 'image')})
          </label>
        )}
        <label className="flex items-center gap-2">
          <input type="radio" checked={!useSeries || !imageSource} onChange={() => setUseSeries(false)} />
          Images from a folder
        </label>
        {(!useSeries || !imageSource) && (
          <FilePicker
            label="Image folder"
            hideLabel
            directory
            testId="foundation-run-images"
            onFiles={(f) => setFiles(imageFiles(f))}
          />
        )}
        {source && <div className="text-caption text-muted">{count(source.count, 'image')} selected.</div>}
      </div>

      {model?.manifest.task === 'embedding' && (
        <Button size="sm" disabled={busy || !source} onClick={() => void runEmbedding()} data-testid="foundation-run-embed">
          <Play className="h-3 w-3" /> Compute embeddings
        </Button>
      )}

      {model?.manifest.task === 'world-model' && (
        <div className="space-y-1 text-body-sm">
          <div className="text-caption text-muted">
            The images are read in path order as the frames of one clip ({model.manifest.input.frames} frames expected
            {model.manifest.tokens.dynamicFrames ? ', fewer allowed' : ''}).
          </div>
          <label className="flex items-center gap-2">
            Protocol
            <select
              className="rounded-sm border border-line-control bg-raised h-7 px-2"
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
                className="h-7 w-20 rounded-sm border border-line-control bg-raised px-2 tabular-nums"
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

      {isFlorence && (
        <div className="space-y-1 text-body-sm" data-testid="foundation-florence">
          <label className="flex items-center gap-2">
            Image number
            <input
              type="number"
              min={0}
              className="h-7 w-20 rounded-sm border border-line-control bg-raised px-2 tabular-nums"
              value={imageIndex}
              onChange={(e) => setImageIndex(Number(e.target.value))}
            />
          </label>
          <label className="flex items-center gap-2">
            Task
            <select
              className="rounded-sm border border-line-control bg-raised h-7 px-2"
              value={florenceTask}
              onChange={(e) => setFlorenceTask(e.target.value as FlorenceTask)}
              data-testid="foundation-florence-task"
            >
              {FLORENCE_TASKS.map((t) => (
                <option key={t.token} value={t.token}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          {florenceInfo?.needsText && (
            <input
              className="block h-7 w-full rounded-sm border border-line-control bg-raised px-2"
              placeholder="Phrase or caption to locate, for example: a nodule in the left lung"
              value={florenceText}
              onChange={(e) => setFlorenceText(e.target.value)}
              data-testid="foundation-florence-text"
            />
          )}
          <Button
            size="sm"
            disabled={busy || !source || (florenceInfo?.needsText === true && florenceText.trim() === '')}
            onClick={() => void runFlorence()}
            data-testid="foundation-florence-run"
          >
            <Play className="h-3 w-3" /> Run task
          </Button>
          {florence && (
            <div className="space-y-1">
              {florence.result.output.kind === 'text' ? (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-raised p-2 text-caption" data-testid="foundation-florence-text-output">
                  {florence.result.output.text}
                </pre>
              ) : (
                <table className="w-full text-caption" data-testid="foundation-florence-boxes">
                  <thead className="text-left text-muted">
                    <tr>
                      <th>Label</th>
                      <th>Box (x1, y1, x2, y2), pixels</th>
                    </tr>
                  </thead>
                  <tbody>
                    {florence.result.output.labels.map((l, i) => (
                      <tr key={i} className="border-t border-line">
                        <td>{l || '—'}</td>
                        <td className="tabular-nums">
                          {(florence.result.output.kind === 'boxes' ? florence.result.output.boxes[i]! : []).map((v) => v.toFixed(0)).join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="text-caption text-muted">
                {florence.result.cancelled ? 'Stopped early · ' : ''}
                {florence.result.tokens} tokens in {(florence.result.ms / 1000).toFixed(1)} s · greedy decoding · image {florence.image}
              </div>
            </div>
          )}
          <div className="text-caption text-muted">
            Florence-2 is a general-purpose model, not trained on medical images. Its output is not a diagnosis.
          </div>
        </div>
      )}

      {model?.manifest.task === 'vlm' && !isFlorence && (
        <div className="space-y-1 text-body-sm">
          <label className="flex items-center gap-2">
            Image number
            <input
              type="number"
              min={0}
              className="h-7 w-20 rounded-sm border border-line-control bg-raised px-2 tabular-nums"
              value={imageIndex}
              onChange={(e) => setImageIndex(Number(e.target.value))}
            />
          </label>
          <textarea
            className="block h-20 w-full rounded-sm border border-line-control bg-raised p-2 text-body-sm"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <Checkbox
            checked={reasoning}
            onChange={(e) => setReasoning(e.target.checked)}
            label="Ask for step-by-step reasoning"
          />
          <Button size="sm" disabled={busy || !source} onClick={() => void runVlm()} data-testid="foundation-run-ask">
            <Play className="h-3 w-3" /> Ask
          </Button>
          {(answer || genInfo) && (
            <div className="space-y-1">
              <pre
                className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-raised p-2 text-caption"
                data-testid="foundation-vlm-answer"
              >
                {answer}
              </pre>
              {genInfo && (
                <div className="text-caption text-muted" data-testid="foundation-vlm-info">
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
          <div className="text-caption text-muted">Model output is not a diagnosis. Review every answer against the image.</div>
        </div>
      )}

      {busy && (
        <Button size="sm" variant="danger" onClick={() => abortRef.current?.abort()} data-testid="foundation-run-cancel">
          <Square className="h-3 w-3" /> Cancel
        </Button>
      )}
      {busy && progress !== null && <Progress value={Math.round(progress * 100)} />}
      {notice && <div className="text-body-sm text-muted">{notice}</div>}
      {error && <div className="text-body-sm text-danger" role="alert">{error}</div>}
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
  const device = useFoundationStore((s) => s.settings.device);
  const setSettings = useFoundationStore((s) => s.setSettings);
  const [example, setExample] = useState<File[] | null>(null);

  // "Try with example data": load toy encoder A and embed the toy images.
  async function tryExample() {
    const demo = await loadToyDemo(1, device);
    setSettings({ runModel: demo.models[0]!.info.sha256 });
    setExample(demo.images);
  }

  return (
    <div className="space-y-3 text-body" data-testid="foundation-panel">
      <LoadedModels onTryExample={tryExample} />
      <ModelLoader />
      <ModelRunner imageSource={imageSource} example={example} />
    </div>
  );
}
