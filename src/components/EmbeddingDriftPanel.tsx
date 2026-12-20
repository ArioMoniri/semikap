/**
 * The image check on Monitor › Inputs: pick an image encoder, a reference set
 * and a current set (a folder of images, the series open in Radiology, or a
 * set saved earlier in this profile), embed them on this device, and compare
 * the two distributions with MMD², a domain classifier and KS on principal
 * components. Level 1 is encoder, sets and Run, with the expected time said
 * first; permutations and seed sit in an options row. The result leads with
 * one sentence and the classifier's AUC; the rest is under Details. Earlier
 * runs are listed from the audit log. The statistics run in the foundation
 * evaluation worker; the alarms reach Alerts through `onResult`, which also
 * passes the encoder so the alarms open stop-rule events that name it. Saved
 * sets keep the vectors, the model and a name ("Reference", "Current" or what
 * the user types), not file, folder or series names, and no pixels.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { FlaskConical, Play, Save, Square, Trash2 } from 'lucide-react';
import { fileImageSource, imageFiles } from '../lib/foundation/dataset';
import { runInEvalWorker } from '../lib/foundation/eval-client';
import type { ImageSource } from '../lib/foundation/image-source';
import { foundationRuntime } from '../lib/foundation/runtime';
import { modelRef, useFoundationStore, type LoadedFoundationModel } from '../lib/foundation/store';
import { loadToyDemo } from '../lib/foundation/toy-demo';
import type { AuditRecord } from '../lib/monitor/audit-log';
import { TOY_IMAGES_NOTE, durationText, expectedRunSeconds, imageVerdict, toyExampleSets } from '../lib/monitor/input-verdict';
import { EMBEDDING_DRIFT_DEFAULTS, type EmbeddingDriftResult } from '../lib/monitor/embedding-drift';
import { comparableSets, embeddingSet, embeddingSetName, encoderVersion, orientationNote, type EmbeddingModelId, type EmbeddingSet, type EmbeddingSide } from '../lib/monitor/embedding-sets';
import { currentSeriesReordered, useCurrentSeriesSource } from '../lib/ohif/use-current-series';
import { clearEmbeddingSet, loadEmbeddingSets, saveEmbeddingSet } from '../lib/state/profile-data';
import { count, formatDateTime, formatP } from '../lib/ui/format';
import { Scatter } from './plots/Plots';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { FilePicker } from './ui/FilePicker';
import { Progress } from './ui/Progress';
import { OptionsSummary } from './ui/OptionsSummary';
import { Term } from './ui/Term';
import { VerdictLine } from './monitor/InputMix';
import { maxOf } from '../lib/stats/extent';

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

/** Seconds per image measured on this computer, per encoder, for the expected time. */
const MEASURED = new Map<string, number>();

interface RunSummary {
  ts: string;
  encoder: string;
  nReference: number;
  nCurrent: number;
  alarms: number;
  warnings: number;
}

/** Earlier image checks, newest first, from the audit log's run records (which hold no set names). */
function runSummaries(runs: readonly AuditRecord[]): RunSummary[] {
  return runs
    .map((r) => {
      const d = r.data as { encoder?: { model?: string; swVersion?: string }; nReference?: number; nCurrent?: number; alarms?: number; warnings?: number };
      return {
        ts: r.ts,
        encoder: [d.encoder?.model, d.encoder?.swVersion].filter(Boolean).join(' '),
        nReference: d.nReference ?? 0,
        nCurrent: d.nCurrent ?? 0,
        alarms: d.alarms ?? 0,
        warnings: d.warnings ?? 0,
      };
    })
    .reverse();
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
  runs,
}: {
  profileId: string | null;
  /** A finished run with the encoder (model id and revision) both sets were embedded with; null when cleared. */
  onResult(r: EmbeddingDriftResult | null, encoder?: { model: string; swVersion: string }): void;
  /** The audit log's `embedding-drift.run` records, oldest first. */
  runs: readonly AuditRecord[];
}) {
  const models = useFoundationStore((s) => s.models).filter((m) => m.manifest.task === 'embedding');
  const device = useFoundationStore((s) => s.settings.device);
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
  const [example, setExample] = useState(false);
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

  /** Images in a set, and how many of them need embedding (none for a saved set). */
  const sizeOf = (s: SideState) => {
    if (s.kind === 'saved') return { n: saved.find((x) => x.key === s.savedKey)?.n ?? 0, embed: 0 };
    const n = s.kind === 'folder' ? s.files.length : (series?.count ?? 0);
    return { n, embed: n };
  };
  const expected = (() => {
    if (!ready) return null;
    const a = sizeOf(ref);
    const b = sizeOf(cur);
    const measured = model ? MEASURED.get(model.id) : undefined;
    const seconds = expectedRunSeconds({ toEmbed: a.embed + b.embed, nReference: a.n, nCurrent: b.n, permutations, secondsPerImage: measured });
    const what = a.embed + b.embed > 0 ? `${count(a.embed + b.embed, 'image')} to embed` : 'saved sets, nothing to embed';
    return `Expected time: ${durationText(seconds)} (${what})${measured === undefined && a.embed + b.embed > 0 ? ', a guess until the first run here' : ''}.`;
  })();

  async function embedSide(s: SideState, side: EmbeddingSide, m: LoadedFoundationModel | undefined, signal: AbortSignal): Promise<EmbeddingSet> {
    const label = embeddingSetName('', side);
    if (s.kind === 'saved') {
      const hit = saved.find((x) => x.key === s.savedKey);
      if (!hit) throw new Error(`${label}: choose a saved set.`);
      return hit;
    }
    if (!m) throw new Error('Load an image encoder first.');
    const name = embeddingSetName(s.name, side);
    const source = s.kind === 'series' ? series : fileImageSource(name, s.files);
    if (!source) throw new Error(`${label}: no series is open in Radiology.`);
    const started = performance.now();
    const r = await foundationRuntime().embedSource(m.id, source, {
      signal,
      onProgress: (p) => setProgress({ text: `${label}: embedding image ${Math.min(p.done + 1, p.total)} of ${p.total}`, fraction: p.done / Math.max(1, p.total) }),
    });
    if (r.n > 0) MEASURED.set(m.id, (performance.now() - started) / 1000 / r.n);
    return embeddingSet({ name, source: s.kind, model: modelIdOf(m), n: r.n, d: r.d, data: r.data, appVersion: __APP_VERSION__ });
  }

  /**
   * `input` runs the example before its picks have reached state. The example is a demonstration:
   * it is shown here only, never written to the audit log and never checked against stop rules.
   */
  async function onRun(input?: { ref: SideState; cur: SideState; model: LoadedFoundationModel; example?: boolean }) {
    const pick = input ?? { ref, cur, model };
    const isExample = input?.example === true;
    setExample(isExample);
    const ctl = new AbortController();
    abort.current = ctl;
    setBusy(true);
    setError(null);
    setNotice(null);
    setResult(null);
    onResult(null);
    try {
      const a = await embedSide(pick.ref, 'reference', pick.model, ctl.signal);
      const b = await embedSide(pick.cur, 'current', pick.model, ctl.signal);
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
            Comlink.proxy((done: number, total: number) => setProgress({ text: `Comparing the sets: permutation ${done} of ${total}`, fraction: done / total })),
          ),
        ctl.signal,
      );
      setResult(r);
      setNotice(orientationNote(a, b, currentSeriesReordered()));
      if (!isExample) onResult(r, encoderVersion(a.model));
    } catch (e) {
      if (ctl.signal.aborted) setNotice('Cancelled.');
      else setError((e as Error).message);
    } finally {
      abort.current = null;
      setBusy(false);
      setProgress(null);
    }
  }

  /** Load the bundled toy encoder and images, and run the check on them. */
  async function onExample() {
    setError(null);
    setBusy(true);
    setProgress({ text: 'Loading the example encoder', fraction: null });
    let demo;
    try {
      demo = await loadToyDemo(1, device);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      setProgress(null);
      return;
    }
    const m = demo.models[0]!;
    let picks;
    try {
      picks = toyExampleSets(demo.images);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      setProgress(null);
      return;
    }
    const { reference, current } = picks;
    const a: SideState = { kind: 'folder', files: reference, savedKey: '', name: 'Example reference' };
    const b: SideState = { kind: 'folder', files: current, savedKey: '', name: 'Example current' };
    setModelId(m.id);
    setRef(a);
    setCur(b);
    await onRun({ ref: a, cur: b, model: m, example: true });
  }

  // A new encoder or set ends the example: what shows next is a real check.
  function pickEncoder(id: string) {
    setExample(false);
    setModelId(id);
  }
  function pickReference(s: SideState) {
    setExample(false);
    setRef(s);
  }
  function pickCurrent(s: SideState) {
    setExample(false);
    setCur(s);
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

  const earlier = useMemo(() => runSummaries(runs), [runs]);
  const earlierList = earlier.length > 0 && (
    <details data-testid="image-runs">
      <summary className="cursor-pointer text-muted">Earlier image checks ({earlier.length})</summary>
      <ul className="space-y-0.5 pl-1 pt-1 text-caption">
        {earlier.slice(0, 10).map((r) => (
          <li key={r.ts} className="text-muted">
            <span className="text-fg">{formatDateTime(r.ts)}</span> · {r.encoder || 'Encoder not recorded'} · {r.nCurrent} against {count(r.nReference, 'image')} ·{' '}
            {imageVerdict(r).text}
          </li>
        ))}
      </ul>
      {earlier.length > 10 && <div className="pl-1 text-caption text-subtle">and {earlier.length - 10} more in the audit log.</div>}
    </details>
  );

  // Nothing to compare with yet: say what is needed, no form (UX spec §5 rule 1).
  if (models.length === 0 && saved.length === 0 && !result && !busy) {
    return (
      <div data-testid="monitoring-embedding-drift" className="space-y-2">
        <EmptyState
          compact
          title="Load an image encoder to compare images"
          actions={
            <>
              <Button size="sm" variant="primary" onClick={() => void onExample()} data-testid="embedding-example">
                <FlaskConical className="h-3 w-3" aria-hidden />
                Use the example encoder and images
              </Button>
              <a
                href="#/library/models?kind=foundation"
                className="inline-flex h-7 items-center rounded-sm border border-line-control px-2.5 text-body-sm text-fg hover:border-muted"
              >
                Open encoders in Library
              </a>
            </>
          }
        >
          The images are embedded on this device and compared with a reference set you choose.
        </EmptyState>
        {error && (
          <div role="alert" className="text-danger">
            {error}
          </div>
        )}
        {earlierList}
      </div>
    );
  }

  const options = (
    <OptionsSummary
      id="monitor.image-check"
      onReset={() => {
        setPermutations(EMBEDDING_DRIFT_DEFAULTS.permutations);
        setSeed(EMBEDDING_DRIFT_DEFAULTS.seed);
      }}
      settings={[
        { label: 'Permutations', value: permutations, defaultValue: EMBEDDING_DRIFT_DEFAULTS.permutations, text: count(permutations, 'permutation') },
        { label: 'Seed', value: seed, defaultValue: EMBEDDING_DRIFT_DEFAULTS.seed, text: `seed ${seed}` },
      ]}
    >
      <div className="flex flex-wrap items-center gap-3 p-2 text-muted">
        <label className="inline-flex items-center gap-1">
          Permutations
          <input
            type="number"
            min={1}
            max={EMBEDDING_DRIFT_DEFAULTS.maxPermutations}
            aria-label="Permutations"
            title="How often the images are reshuffled between the sets to judge the distance; more is slower and steadier"
            className={NUMBER}
            value={permutations}
            onChange={(e) => setPermutations(Math.min(EMBEDDING_DRIFT_DEFAULTS.maxPermutations, Math.max(1, Math.floor(Number(e.target.value) || 1))))}
          />
        </label>
        <label className="inline-flex items-center gap-1">
          Seed
          <input
            type="number"
            aria-label="Seed"
            title="The same sets and seed give the same result"
            className={NUMBER}
            value={seed}
            onChange={(e) => setSeed(Math.floor(Number(e.target.value) || 0))}
          />
        </label>
      </div>
    </OptionsSummary>
  );

  const counts = result ? { alarms: result.alarms.filter((a) => a.severity === 'alarm').length, warnings: result.alarms.filter((a) => a.severity === 'warning').length } : null;

  return (
    <div data-testid="monitoring-embedding-drift" className="space-y-2">
      <label className="flex flex-wrap items-center gap-2 text-muted">
        Image encoder
        <select aria-label="Image encoder" className={SELECT} value={model?.id ?? ''} onChange={(e) => pickEncoder(e.target.value)} disabled={models.length === 0}>
          {models.length === 0 && <option value="">No encoder loaded</option>}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>

      <div className="grid gap-2 md:grid-cols-2">
        <SetPicker title="Reference set" side="reference" testId="embedding-reference" state={ref} onChange={pickReference} saved={saved} series={series} computed={sets.ref} />
        <SetPicker title="Current set" side="current" testId="embedding-current" state={cur} onChange={pickCurrent} saved={saved} series={series} computed={sets.cur} />
      </div>

      {expected && !busy && (
        <p className="text-caption text-muted" data-testid="embedding-expected">
          {expected}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 text-muted">
        {busy ? (
          <Button size="sm" variant="outline" onClick={() => abort.current?.abort()}>
            <Square className="h-3 w-3" aria-hidden />
            Cancel
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!ready} onClick={() => void onRun()} data-testid="embedding-drift-run">
            <Play className="h-3 w-3" aria-hidden />
            Compare sets
          </Button>
        )}
        {(['ref', 'cur'] as const).map((w) => {
          const s = sets[w];
          const fromSaved = (w === 'ref' ? ref : cur).kind === 'saved';
          if (!s || example || fromSaved || !profileId || saved.some((x) => x.key === s.key)) return null;
          return (
            <Button key={w} size="sm" variant="outline" onClick={() => void onSave(w)}>
              <Save className="h-3 w-3" aria-hidden />
              Save {w === 'ref' ? 'reference' : 'current'} set
            </Button>
          );
        })}
      </div>
      {options}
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

      {result && counts && (
        <div data-testid="embedding-drift-result" className="space-y-2">
          <VerdictLine verdict={imageVerdict(counts)} testId="image-verdict" />
          <p className="text-body-sm text-fg">
            <Term id="domain-classifier-auc">How well a classifier tells the two sets apart (AUC)</Term>:{' '}
            <span className="tabular-nums">
              {f3(result.classifier.auc)} ({f3(result.classifier.low)}–{f3(result.classifier.high)}, 95% range)
            </span>
          </p>
          <div className="text-caption text-subtle">
            {result.current} ({result.nCurrent}
            {result.nCurrent < result.totalCurrent ? ` of ${result.totalCurrent}` : ''} images) against {result.reference} ({result.nReference}
            {result.nReference < result.totalReference ? ` of ${result.totalReference}` : ''}), {result.model}.
          </div>
          {example && (
            <div className="text-caption text-subtle" data-testid="embedding-example-note">
              <p>{TOY_IMAGES_NOTE}</p>
              <p>Example only: not saved to the audit log or checked against stop rules.</p>
            </div>
          )}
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
          <details data-testid="embedding-details">
            <summary className="cursor-pointer text-muted">Details</summary>
            <div className="space-y-2 pt-1">
              <div className="text-caption text-subtle">
                Width {result.d}; seed {result.parameters.seed}; a change when p is below {result.parameters.alpha}.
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
                    <td className="py-0.5 pr-2">
                      <Term id="mmd" /> (bandwidth {f3(result.mmd.sigma)})
                    </td>
                    <td className="py-0.5 pr-2 tabular-nums">
                      {f3(result.mmd.mmd2, 4)}; 95th percentile with no change {f3(result.mmd.nullQuantile95, 4)}
                    </td>
                    <td className="py-0.5 pr-2 tabular-nums">
                      {formatP(result.mmd.pValue)} ({count(result.mmd.permutations, 'permutation')})
                    </td>
                  </tr>
                  <tr className="border-t border-line">
                    <td className="py-0.5 pr-2">
                      <Term id="domain-classifier-auc" /> ({result.classifier.components} principal components, {result.classifier.folds}-fold)
                    </td>
                    <td className="py-0.5 pr-2 tabular-nums">
                      {f3(result.classifier.auc)} ({f3(result.classifier.low)}–{f3(result.classifier.high)})
                    </td>
                    <td className="py-0.5 pr-2 tabular-nums">{formatP(result.classifier.pValue)}</td>
                  </tr>
                  <tr className="border-t border-line">
                    <td className="py-0.5 pr-2">
                      <Term id="ks" /> per principal component (Bonferroni over {result.ks.components.length})
                    </td>
                    <td className="py-0.5 pr-2 tabular-nums">largest D {f3(maxOf(result.ks.components.map((c) => c.d)))}</td>
                    <td className="py-0.5 pr-2 tabular-nums">{formatP(result.ks.minPAdjusted)}</td>
                  </tr>
                </tbody>
              </table>
              <table className="w-full border-collapse text-left text-caption" aria-label="Spread test by principal component">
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
              <div className="text-caption text-subtle">
                With hundreds of images even a small shift is significant: read the classifier result and the distance as sizes of
                the change, and check the images behind it before acting.
              </div>
            </div>
          </details>
        </div>
      )}

      {earlierList}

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
    </div>
  );
}
