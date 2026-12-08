/**
 * Embedding drift on the Monitoring page: pick an image encoder, a reference
 * set and a current set (a folder of images, the series open in Radiology, or
 * a set saved earlier in this profile), embed them on this device, and compare
 * the two distributions with MMD², a domain classifier and KS on principal
 * components. The statistics run in the foundation evaluation worker; the
 * alarms join the other drift alarms through `onResult`, which also passes the
 * encoder so the alarms open stop-rule events that name it. Saved sets keep the
 * vectors, the model and a name ("Reference", "Current" or what the user
 * types), not file, folder or series names, and no pixels.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { AlertTriangle, Info, Play, Save, Square, Trash2 } from 'lucide-react';
import { fileImageSource, imageFiles } from '../lib/foundation/dataset';
import { runInEvalWorker } from '../lib/foundation/eval-client';
import type { ImageSource } from '../lib/foundation/image-source';
import { foundationRuntime } from '../lib/foundation/runtime';
import { modelRef, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import { EMBEDDING_DRIFT_DEFAULTS, type EmbeddingDriftResult } from '../lib/monitor/embedding-drift';
import { comparableSets, embeddingSet, embeddingSetName, encoderVersion, type EmbeddingModelId, type EmbeddingSet, type EmbeddingSide } from '../lib/monitor/embedding-sets';
import { useCurrentSeriesSource } from '../lib/ohif/use-current-series';
import { clearEmbeddingSet, loadEmbeddingSets, saveEmbeddingSet } from '../lib/state/profile-data';
import { count, formatP } from '../lib/ui/format';
import { Scatter } from './plots/Plots';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { FilePicker } from './ui/FilePicker';
import { Progress } from './ui/Progress';

const SELECT = 'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';
const NUMBER = `${SELECT} w-20 tabular-nums`;

type SourceKind = 'folder' | 'series' | 'saved';

interface SideState {
  kind: SourceKind;
  files: File[];
  savedKey: string;
  name: string;
}

function modelIdOf(m: LoadedFoundationModel): EmbeddingModelId {
  const ref = modelRef(m);
  return {
    label: m.label,
    name: ref.name,
    version: ref.version,
    ...(m.manifest.source?.hfRepo ? { hfRepo: m.manifest.source.hfRepo } : {}),
    ...(ref.sha256 ? { sha256: ref.sha256 } : {}),
  };
}

function f3(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}


/** Every k-th point so the chart stays readable (at most `max` per window). */
function thin(flat: number[], max: number): { x: number; y: number }[] {
  const n = flat.length / 2;
  const step = Math.max(1, Math.ceil(n / max));
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i += step) out.push({ x: flat[2 * i]!, y: flat[2 * i + 1]! });
  return out;
}

function SetPicker({
  title,
  side,
  testId,
  state,
  onChange,
  saved,
  series,
  computed,
}: {
  title: string;
  side: EmbeddingSide;
  testId: string;
  state: SideState;
  onChange(s: SideState): void;
  saved: EmbeddingSet[];
  series: ImageSource | null;
  computed: EmbeddingSet | null;
}) {
  const kinds: { kind: SourceKind; label: string; disabled?: boolean }[] = [
    { kind: 'folder', label: 'Images from a folder' },
    { kind: 'series', label: series ? `Series open in Radiology (${series.label}, ${count(series.count, 'image')})` : 'Series open in Radiology (none open)', disabled: !series },
    { kind: 'saved', label: `Saved set (${saved.length})`, disabled: saved.length === 0 },
  ];
  return (
    <fieldset className="min-w-0 space-y-1 rounded-sm border border-line p-2" data-testid={testId}>
      <legend className="px-1 font-medium text-fg">{title}</legend>
      {kinds.map((k) => (
        <label key={k.kind} className={`flex items-center gap-2 ${k.disabled ? 'text-subtle' : ''}`}>
          <input type="radio" name={testId} checked={state.kind === k.kind} disabled={k.disabled} onChange={() => onChange({ ...state, kind: k.kind })} />
          {k.label}
        </label>
      ))}
      {state.kind === 'folder' && (
        <FilePicker
          label={`${title}: image folder`}
          hideLabel
          directory
          testId={`${testId}-folder`}
          onFiles={(f) => onChange({ ...state, files: imageFiles(f) })}
        />
      )}
      {state.kind === 'folder' && state.files.length > 0 && <div className="text-caption text-muted">{count(state.files.length, 'image')} selected.</div>}
      {state.kind === 'saved' && (
        <select aria-label={`${title}: saved set`} className={`${SELECT} w-full`} value={state.savedKey} onChange={(e) => onChange({ ...state, savedKey: e.target.value })}>
          <option value="">Choose a saved set</option>
          {saved.map((s) => (
            <option key={s.key} value={s.key}>
              {s.name} · {s.model.label} · {count(s.n, 'image')} · {s.createdAt.slice(0, 10)}
            </option>
          ))}
        </select>
      )}
      {state.kind !== 'saved' && (
        <label className="flex items-center gap-2 text-caption text-muted">
          Name
          <input
            aria-label={`${title}: name`}
            placeholder={embeddingSetName('', side)}
            title="Saved and reported under this name; folder and file names are not kept"
            maxLength={80}
            className={`${SELECT} flex-1`}
            value={state.name}
            onChange={(e) => onChange({ ...state, name: e.target.value })}
          />
        </label>
      )}
      {computed && state.kind !== 'saved' && (
        <div className="text-caption text-muted">
          Embedded: {count(computed.n, 'image')}, width {computed.d}.
        </div>
      )}
    </fieldset>
  );
}

export function EmbeddingDriftPanel({
  profileId,
  onResult,
  showAlarms,
}: {
  profileId: string | null;
  /** A finished run with the encoder (model id and revision) both sets were embedded with; null when cleared. */
  onResult(r: EmbeddingDriftResult | null, encoder?: { model: string; swVersion: string }): void;
  /** List the alarms here too (when no monitoring records are loaded to show them with the others). */
  showAlarms: boolean;
}) {
  const models = useFoundationStore((s) => s.models).filter((m) => m.manifest.task === 'embedding');
  const series = useCurrentSeriesSource();
  const [modelId, setModelId] = useState('');
  const model = models.find((m) => m.id === modelId) ?? models[0];
  const [ref, setRef] = useState<SideState>({ kind: 'folder', files: [], savedKey: '', name: '' });
  const [cur, setCur] = useState<SideState>({ kind: 'folder', files: [], savedKey: '', name: '' });
  const [sets, setSets] = useState<{ ref: EmbeddingSet | null; cur: EmbeddingSet | null }>({ ref: null, cur: null });
  const [saved, setSaved] = useState<EmbeddingSet[]>([]);
  const [permutations, setPermutations] = useState<number>(EMBEDDING_DRIFT_DEFAULTS.permutations);
  const [seed, setSeed] = useState<number>(EMBEDDING_DRIFT_DEFAULTS.seed);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ text: string; fraction: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<EmbeddingDriftResult | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (profileId) void loadEmbeddingSets(profileId).then((s) => !cancelled && setSaved(s));
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  const needsModel = ref.kind !== 'saved' || cur.kind !== 'saved';
  const ready =
    (!needsModel || !!model) &&
    [ref, cur].every((s) => (s.kind === 'folder' ? s.files.length > 0 : s.kind === 'series' ? !!series : !!s.savedKey));

  async function embedSide(s: SideState, side: EmbeddingSide, signal: AbortSignal): Promise<EmbeddingSet> {
    const label = embeddingSetName('', side);
    if (s.kind === 'saved') {
      const hit = saved.find((x) => x.key === s.savedKey);
      if (!hit) throw new Error(`${label}: choose a saved set.`);
      return hit;
    }
    if (!model) throw new Error('Load an image encoder first.');
    const name = embeddingSetName(s.name, side);
    const source = s.kind === 'series' ? series : fileImageSource(name, s.files);
    if (!source) throw new Error(`${label}: no series is open in Radiology.`);
    const r = await foundationRuntime().embedSource(model.id, source, {
      signal,
      onProgress: (p) => setProgress({ text: `${label}: embedding image ${Math.min(p.done + 1, p.total)} of ${p.total}`, fraction: p.done / Math.max(1, p.total) }),
    });
    return embeddingSet({ name, source: s.kind, model: modelIdOf(model), n: r.n, d: r.d, data: r.data });
  }

  async function onRun() {
    const ctl = new AbortController();
    abort.current = ctl;
    setBusy(true);
    setError(null);
    setNotice(null);
    setResult(null);
    onResult(null);
    try {
      const a = await embedSide(ref, 'reference', ctl.signal);
      const b = await embedSide(cur, 'current', ctl.signal);
      setSets({ ref: a, cur: b });
      const why = comparableSets(a, b);
      if (why) throw new Error(why);
      setProgress({ text: 'Comparing the sets', fraction: 0 });
      const r = await runInEvalWorker(
        (api) =>
          api.embeddingDrift(
            {
              reference: { n: a.n, d: a.d, data: a.data },
              current: { n: b.n, d: b.d, data: b.data },
              options: { permutations, seed, model: a.model.label, reference: a.name, current: b.name },
            },
            Comlink.proxy((done: number, total: number) => setProgress({ text: `MMD permutations: ${done} of ${total}`, fraction: done / total })),
          ),
        ctl.signal,
      );
      setResult(r);
      onResult(r, encoderVersion(a.model));
    } catch (e) {
      if (ctl.signal.aborted) setNotice('Cancelled.');
      else setError((e as Error).message);
    } finally {
      abort.current = null;
      setBusy(false);
      setProgress(null);
    }
  }

  async function onSave(which: 'ref' | 'cur') {
    const computed = sets[which];
    if (!computed || !profileId) return;
    // Saved under the name in the box now, so a set can be renamed after it was embedded.
    const s = { ...computed, name: embeddingSetName((which === 'ref' ? ref : cur).name, which === 'ref' ? 'reference' : 'current') };
    await saveEmbeddingSet(profileId, s);
    setSets((prev) => ({ ...prev, [which]: s }));
    setSaved(await loadEmbeddingSets(profileId));
    setNotice(`Saved "${s.name}" (${count(s.n, 'vector')}) in this profile. Only the vectors and the model are kept.`);
  }

  async function onDelete(key: string) {
    if (!profileId) return;
    await clearEmbeddingSet(profileId, key);
    const next = await loadEmbeddingSets(profileId);
    setSaved(next);
    if (ref.savedKey === key) setRef({ ...ref, savedKey: '' });
    if (cur.savedKey === key) setCur({ ...cur, savedKey: '' });
  }

  const points = useMemo(() => {
    if (!result) return [];
    return [
      ...thin(result.projection.reference, 400).map((p) => ({ ...p, color: 1 as const })),
      ...thin(result.projection.current, 400).map((p) => ({ ...p, color: 2 as const })),
    ];
  }, [result]);

  // Nothing to compare with yet: say what is needed, no form (UX spec §5 rule 1).
  if (models.length === 0 && saved.length === 0 && !result) {
    return (
      <div data-testid="monitoring-embedding-drift">
        <EmptyState
          compact
          title="Load an image encoder to compare images"
          actions={
            <a
              href="#/library/models?kind=foundation"
              className="inline-flex h-7 items-center rounded-sm border border-line-control px-2.5 text-body-sm text-fg hover:border-muted"
            >
              Open encoders in Library
            </a>
          }
        >
          The images are embedded on this device and compared with a reference set you choose.
        </EmptyState>
      </div>
    );
  }

  return (
    <div data-testid="monitoring-embedding-drift" className="space-y-2">
      <div className="font-medium text-fg">Embedding drift</div>
      <p className="text-caption text-subtle">
        Compares what the images look like to an image encoder, not only the DICOM header: a reference set against a current
        set, embedded on this device. Load an encoder under Library, Foundation models.
      </p>

      <label className="flex flex-wrap items-center gap-2 text-muted">
        Image encoder
        <select aria-label="Image encoder" className={SELECT} value={model?.id ?? ''} onChange={(e) => setModelId(e.target.value)} disabled={models.length === 0}>
          {models.length === 0 && <option value="">No encoder loaded</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>

      <div className="grid gap-2 md:grid-cols-2">
        <SetPicker title="Reference set" side="reference" testId="embedding-reference" state={ref} onChange={setRef} saved={saved} series={series} computed={sets.ref} />
        <SetPicker title="Current set" side="current" testId="embedding-current" state={cur} onChange={setCur} saved={saved} series={series} computed={sets.cur} />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-muted">
        <label className="inline-flex items-center gap-1">
          Permutations
          <input
            type="number"
            min={1}
            max={EMBEDDING_DRIFT_DEFAULTS.maxPermutations}
            aria-label="Permutations"
            className={NUMBER}
            value={permutations}
            onChange={(e) => setPermutations(Math.min(EMBEDDING_DRIFT_DEFAULTS.maxPermutations, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
          />
        </label>
        <label className="inline-flex items-center gap-1">
          Seed
          <input type="number" aria-label="Seed" className={NUMBER} value={seed} onChange={(e) => setSeed(Math.floor(Number(e.target.value) || 0))} />
        </label>
        {busy ? (
          <Button size="sm" variant="outline" onClick={() => abort.current?.abort()}>
            <Square className="h-3 w-3" aria-hidden />
            Cancel
          </Button>
        ) : (
          <Button size="sm" disabled={!ready} onClick={() => void onRun()} data-testid="embedding-drift-run">
            <Play className="h-3 w-3" aria-hidden />
            Compare sets
          </Button>
        )}
        {(['ref', 'cur'] as const).map((w) => {
          const s = sets[w];
          const fromSaved = (w === 'ref' ? ref : cur).kind === 'saved';
          if (!s || fromSaved || !profileId || saved.some((x) => x.key === s.key)) return null;
          return (
            <Button key={w} size="sm" variant="outline" onClick={() => void onSave(w)}>
              <Save className="h-3 w-3" aria-hidden />
              Save {w === 'ref' ? 'reference' : 'current'} set
            </Button>
          );
        })}
      </div>
      {progress && (
        <div className="space-y-1">
          <div className="text-caption text-muted">{progress.text}</div>
          <Progress value={progress.fraction === null ? null : progress.fraction * 100} />
        </div>
      )}
      {error && (
        <div role="alert" className="text-danger">
          {error}
        </div>
      )}
      {notice && <div className="text-muted">{notice}</div>}

      {saved.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted">Saved sets in this profile ({saved.length})</summary>
          <ul className="space-y-0.5 pl-1 pt-1 text-caption">
            {saved.map((s) => (
              <li key={s.key} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {s.name} · {s.model.label} · {count(s.n, 'vector')} of width {s.d} · {s.createdAt.slice(0, 10)}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void onDelete(s.key)} title={`Delete ${s.name}`}>
                  <Trash2 className="h-3 w-3" aria-hidden />
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {result && (
        <div data-testid="embedding-drift-result" className="space-y-2">
          <div className="text-caption text-subtle">
            {result.current} ({result.nCurrent}
            {result.nCurrent < result.totalCurrent ? ` of ${result.totalCurrent}` : ''} images) against {result.reference} ({result.nReference}
            {result.nReference < result.totalReference ? ` of ${result.totalReference}` : ''}), {result.model}, width {result.d}. Seed{' '}
            {result.parameters.seed}; alarm at p below {result.parameters.alpha}.
          </div>
          <table className="w-full border-collapse text-left text-caption">
            <thead>
              <tr className="text-muted">
                <th className="py-1 pr-2">Test</th>
                <th className="py-1 pr-2">Result</th>
                <th className="py-1 pr-2">p</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t border-line">
                <td className="py-0.5 pr-2">MMD² (RBF kernel, bandwidth {f3(result.mmd.sigma)})</td>
                <td className="py-0.5 pr-2 tabular-nums">
                  {f3(result.mmd.mmd2, 4)}; 95th percentile with no change {f3(result.mmd.nullQuantile95, 4)}
                </td>
                <td className="py-0.5 pr-2 tabular-nums">
                  {formatP(result.mmd.pValue)} ({count(result.mmd.permutations, 'permutation')})
                </td>
              </tr>
              <tr className="border-t border-line">
                <td className="py-0.5 pr-2">
                  Domain classifier ({result.classifier.components} principal components, {result.classifier.folds}-fold)
                </td>
                <td className="py-0.5 pr-2 tabular-nums">
                  AUC {f3(result.classifier.auc)} ({f3(result.classifier.low)}–{f3(result.classifier.high)})
                </td>
                <td className="py-0.5 pr-2 tabular-nums">{formatP(result.classifier.pValue)}</td>
              </tr>
              <tr className="border-t border-line">
                <td className="py-0.5 pr-2">KS per principal component (Bonferroni over {result.ks.components.length})</td>
                <td className="py-0.5 pr-2 tabular-nums">largest D {f3(Math.max(...result.ks.components.map((c) => c.d)))}</td>
                <td className="py-0.5 pr-2 tabular-nums">{formatP(result.ks.minPAdjusted)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-caption text-subtle">
            Each dot is one image, placed by its first two principal components. Clouds that separate mean the inputs changed.
          </p>
          <Scatter
            width={420}
            height={300}
            points={points}
            xLabel={`PC1 (${f3(100 * result.projection.varianceShare[0], 1)}%)`}
            yLabel={`PC2 (${f3(100 * result.projection.varianceShare[1], 1)}%)`}
            groups={[
              { label: result.reference, color: 1 },
              { label: result.current, color: 2 },
            ]}
          />
          <details>
            <summary className="cursor-pointer text-muted">KS by principal component</summary>
            <table className="w-full border-collapse text-left text-caption">
              <thead>
                <tr className="text-muted">
                  <th className="py-1 pr-2">Component</th>
                  <th className="py-1 pr-2">Variance</th>
                  <th className="py-1 pr-2">D</th>
                  <th className="py-1 pr-2">p (adjusted)</th>
                </tr>
              </thead>
              <tbody>
                {result.ks.components.map((c) => (
                  <tr key={c.component} className="border-t border-line">
                    <td className="py-0.5 pr-2">PC{c.component}</td>
                    <td className="py-0.5 pr-2 tabular-nums">{f3(100 * c.varianceShare, 1)}%</td>
                    <td className="py-0.5 pr-2 tabular-nums">{f3(c.d)}</td>
                    <td className="py-0.5 pr-2 tabular-nums">
                      {formatP(c.p)} ({formatP(c.pAdjusted)})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          {showAlarms &&
            (result.alarms.length === 0 ? (
              <div className="text-subtle">No embedding drift alarms.</div>
            ) : (
              <ul className="space-y-0.5">
                {result.alarms.map((a, i) => (
                  <li key={i} className="flex items-start gap-1">
                    {a.severity === 'alarm' ? (
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-danger" aria-label="Alarm" />
                    ) : (
                      <Info className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-label="Warning" />
                    )}
                    <span className="break-words">{a.message}</span>
                  </li>
                ))}
              </ul>
            ))}
          <div className="text-caption text-subtle">
            With hundreds of images even a small shift is significant: read the AUC and MMD² as effect sizes, and check the
            images behind a change before acting on it.
          </div>
        </div>
      )}
    </div>
  );
}
