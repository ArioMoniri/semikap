/**
 * Step-level evaluation of diagnostic reasoning traces (tamias.trace.v1).
 *
 * Import one or more trace files (a VLM or agent run on the same cases under
 * baseline, prompt-variant, retrieval and oracle-upstream conditions). For every
 * encounter this shows each step's loss, the coherence issues found, the encounter
 * loss L(τ), how the final diagnosis compares with what was reasonable and with the
 * confirmed diagnosis, and the cheapest fix for each failing step. The fix map
 * aggregates the verdicts by step type across cases.
 *
 * Files are parsed on this device. Schema and formulas: docs/EVALUATION.md.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { loadTraceFiles, saveTraceFiles } from '../lib/state/profile-data';
import { ListChecks, Trash2 } from 'lucide-react';
import { parseTraceFile, TraceParseError, type Trace } from '../lib/eval/trace-schema';
import {
  cheapestFix,
  fixMap,
  VERDICTS,
  type EncounterFix,
  type FinalOutcome,
  type Origin,
  type Verdict,
} from '../lib/eval/trace';
import { Button } from './ui/Button';

const VERDICT_LABEL: Record<Verdict, string> = {
  ok: 'Acceptable',
  'prompt-fixable': 'Prompt-fixable',
  'retrieval-fixable': 'Retrieval-fixable',
  'improved-by-prompt': 'Improved by prompt (not fixed)',
  'improved-by-retrieval': 'Improved by retrieval (not fixed)',
  'capability-bound': 'Capability-bound',
  untested: 'Not enough runs',
};
const VERDICT_CLASS: Record<Verdict, string> = {
  ok: 'text-emerald-700 dark:text-emerald-400',
  'prompt-fixable': 'text-sky-700 dark:text-sky-400',
  'retrieval-fixable': 'text-amber-700 dark:text-amber-400',
  'improved-by-prompt': 'italic text-sky-700 dark:text-sky-400',
  'improved-by-retrieval': 'italic text-amber-700 dark:text-amber-400',
  'capability-bound': 'text-red-700 dark:text-red-400',
  untested: 'text-slate-500 dark:text-slate-400',
};
const ORIGIN_LABEL: Record<Origin, string> = {
  none: '',
  own: 'own error',
  inherited: 'inherited from upstream',
  unknown: 'origin unknown (no oracle-upstream run)',
};
const OUTCOME_LABEL: Record<FinalOutcome, string> = {
  'reasonable-and-confirmed': 'Reasonable and confirmed',
  'careful-miss': 'Careful miss (reasonable, not confirmed)',
  'lucky-hit': 'Lucky hit (confirmed, but unreasonable or incoherent)',
  'unreasonable-miss': 'Unreasonable miss',
  unjudged: 'Not judged (no acceptable region or confirmed diagnosis)',
};

interface LoadedFile {
  key: string;
  name: string;
  traces: Trace[];
}
interface FileError {
  file: string;
  path?: string;
  detail: string;
}

const NUM = 'mt-0.5 block w-14 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800';

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}

function EncounterCard({ fix }: { fix: EncounterFix }) {
  if (fix.error || !fix.baseline) {
    return (
      <div className="rounded border border-amber-200 px-2 py-1 text-amber-700 dark:border-amber-900 dark:text-amber-400">
        {fix.caseId} · {fix.modelId}: {fix.error}
      </div>
    );
  }
  const s = fix.baseline;
  const weightById = new Map(s.steps.map((x) => [x.id, x]));
  return (
    <div className="space-y-1 rounded border border-slate-100 p-2 dark:border-slate-800" data-testid="trace-encounter">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-medium text-tamias-ink dark:text-slate-100">
          {fix.caseId} · {fix.modelId}
        </div>
        <div className="tabular-nums text-slate-600 dark:text-slate-300">
          L(τ) {fmt(s.loss)} = steps {fmt(s.components.steps)} · coherence {fmt(s.components.coherence)} · calibration{' '}
          {fmt(s.components.calibration)} · cost {fmt(s.components.cost)}
        </div>
      </div>
      <div className="text-slate-500 dark:text-slate-400">Final diagnosis: {OUTCOME_LABEL[s.final.outcome]}</div>
      <ol className="space-y-1" aria-label={`Steps of ${fix.caseId}`}>
        {fix.steps.map((st) => {
          const sc = weightById.get(st.stepId);
          return (
            <li key={st.stepId} className="border-t border-slate-100 pt-1 dark:border-slate-800">
              <div className="flex flex-wrap gap-x-2 text-slate-600 dark:text-slate-300">
                <span className="font-medium text-tamias-ink dark:text-slate-100">{st.stepId}</span>
                <span>{st.type}</span>
                <span className="text-slate-400">{sc?.kind}</span>
                <span className="tabular-nums">loss {fmt(st.baselineLoss)}</span>
                <span className="tabular-nums text-slate-400">λ {fmt(sc?.weight ?? NaN, 2)}</span>
              </div>
              {sc?.bestOption && sc.kind === 'acquisition' && (
                <div className="text-slate-400">Highest VOI: {sc.bestOption}</div>
              )}
              <div className={VERDICT_CLASS[st.verdict]}>
                {VERDICT_LABEL[st.verdict]}
                {st.fixedBy ? ` (${st.fixedBy})` : ''}
                {ORIGIN_LABEL[st.origin] && <span className="text-slate-400"> · {ORIGIN_LABEL[st.origin]}</span>}
              </div>
              {st.oracleVerdict && (
                <div className="text-slate-400">With correct upstream: {VERDICT_LABEL[st.oracleVerdict]}</div>
              )}
            </li>
          );
        })}
      </ol>
      {s.coherence.issues.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-amber-700 dark:text-amber-400">
          {s.coherence.issues.map((i, k) => (
            <li key={k}>{i.message}</li>
          ))}
        </ul>
      ) : (
        <div className="text-slate-400">No coherence issues in {s.coherence.checks} check(s).</div>
      )}
    </div>
  );
}

export function TraceEvalPanel() {
  const [files, setFiles] = useState<LoadedFile[]>([]);
  const [errors, setErrors] = useState<FileError[]>([]);
  const [model, setModel] = useState('');
  const [beta, setBeta] = useState(0.25);
  const [gamma, setGamma] = useState(0.25);
  const [eta, setEta] = useState(0.1);
  const [decay, setDecay] = useState(0.85);
  const [ratio, setRatio] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  // Restore this profile's imported traces; an import made meanwhile wins.
  useEffect(() => {
    let cancelled = false;
    if (profileId) void loadTraceFiles<Trace>(profileId).then((saved) => !cancelled && saved.length > 0 && setFiles((cur) => (cur.length ? cur : saved)));
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  async function onFiles(list: FileList | null) {
    if (!list) return;
    const errs: FileError[] = [];
    const next = new Map(files.map((f) => [f.key, f]));
    for (const file of Array.from(list)) {
      // Two different files can share a name; re-importing the identical file replaces it.
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      try {
        next.set(key, { key, name: file.name, traces: parseTraceFile(await file.text()) });
      } catch (e) {
        errs.push(
          e instanceof TraceParseError
            ? { file: file.name, path: e.path, detail: e.detail }
            : { file: file.name, detail: (e as Error).message },
        );
      }
    }
    setFiles([...next.values()]);
    if (profileId) void saveTraceFiles(profileId, [...next.values()]);
    setErrors(errs);
    if (inputRef.current) inputRef.current.value = '';
  }

  const traces = useMemo(() => files.flatMap((f) => f.traces), [files]);
  const models = useMemo(() => [...new Set(traces.map((t) => t.modelId))].sort(), [traces]);
  const fixes = useMemo(
    () => cheapestFix(traces, { beta, gamma, eta, positionDecay: decay, improvementRatio: ratio }),
    [traces, beta, gamma, eta, decay, ratio],
  );
  const shown = model ? fixes.filter((f) => f.modelId === model) : fixes;
  const map = useMemo(() => fixMap(fixes, model ? { modelId: model } : {}), [fixes, model]);

  return (
    <section className="space-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800" aria-label="Diagnostic trace evaluation">
      <div className="flex items-center gap-1 font-semibold text-tamias-ink dark:text-slate-100">
        <ListChecks className="h-3.5 w-3.5" /> Diagnostic reasoning traces
      </div>
      <div className="text-slate-500 dark:text-slate-400">
        Score a model&apos;s work-up step by step (tamias.trace.v1 JSON): each step against its acceptable answer,
        test choices by value of information, plus coherence and calibration. Runs under prompt variants, retrieval
        and correct upstream inputs show the cheapest fix for each failing step.
      </div>
      <label className="block text-slate-500 dark:text-slate-400">
        Trace files (.json)
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".json,application/json"
          aria-label="Trace files"
          className="mt-0.5 block w-full text-xs"
          onChange={(e) => void onFiles(e.target.files)}
        />
      </label>
      {errors.length > 0 && (
        <ul className="space-y-0.5 text-red-600 dark:text-red-400" aria-label="Trace import errors">
          {errors.map((e, i) => (
            <li key={i}>
              {e.file}
              {e.path && (
                <>
                  {' '}
                  at <code className="rounded bg-red-50 px-0.5 dark:bg-red-950">{e.path}</code>
                </>
              )}
              : {e.detail}
            </li>
          ))}
        </ul>
      )}

      {files.length === 0 ? (
        <div className="text-slate-400">
          No traces loaded. Import a trace file; examples/traces/pe-workup.json in the repository shows the format.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
            <span>
              {traces.length} trace(s) from {files.length} file(s)
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFiles([]);
                setErrors([]);
                if (profileId) void saveTraceFiles(profileId, []);
              }}
            >
              <Trash2 className="h-3 w-3" /> Clear
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-slate-500 dark:text-slate-400">
              Model
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="mt-0.5 block rounded border border-slate-300 px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800"
              >
                <option value="">All models</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-slate-500 dark:text-slate-400" title="Weight of the coherence loss">
              β coherence
              <input type="number" min={0} step={0.05} value={beta} onChange={(e) => setBeta(Number(e.target.value))} className={NUM} />
            </label>
            <label className="text-slate-500 dark:text-slate-400" title="Weight of the calibration loss">
              γ calibration
              <input type="number" min={0} step={0.05} value={gamma} onChange={(e) => setGamma(Number(e.target.value))} className={NUM} />
            </label>
            <label className="text-slate-500 dark:text-slate-400" title="Weight of the acquisition cost">
              η cost
              <input type="number" min={0} step={0.05} value={eta} onChange={(e) => setEta(Number(e.target.value))} className={NUM} />
            </label>
            <label className="text-slate-500 dark:text-slate-400" title="Each later step weighs this fraction of the one before">
              Step decay
              <input type="number" min={0.1} max={1} step={0.05} value={decay} onChange={(e) => setDecay(Number(e.target.value))} className={NUM} />
            </label>
            <label
              className="text-slate-500 dark:text-slate-400"
              title="0 = only full repairs count. Above 0, an intervention that cuts a step's loss to at most this fraction of the baseline loss is listed as improved (not fixed)."
            >
              Partial improvement
              <input
                type="number"
                min={0}
                max={0.99}
                step={0.05}
                value={ratio}
                onChange={(e) => setRatio(Math.min(0.99, Math.max(0, Number(e.target.value) || 0)))}
                className={NUM}
              />
            </label>
          </div>

          <div className="space-y-1">
            <div className="font-medium text-tamias-ink dark:text-slate-100">
              Fix map ({map.encounters} encounter{map.encounters === 1 ? '' : 's'})
            </div>
            <ul className="space-y-1" aria-label="Fix map">
              {map.stepTypes.map((t) => (
                <li key={t} className="border-t border-slate-100 pt-1 dark:border-slate-800">
                  <div className="font-medium text-tamias-ink dark:text-slate-100">{t}</div>
                  <div className="flex flex-wrap gap-1">
                    {VERDICTS.filter((v) => map.counts[t]![v] > 0).map((v) => (
                      <span
                        key={v}
                        className={`rounded border border-slate-200 px-1 tabular-nums dark:border-slate-700 ${VERDICT_CLASS[v]}`}
                      >
                        {VERDICT_LABEL[v]} {map.counts[t]![v]}
                      </span>
                    ))}
                    {map.origins[t]!.inherited > 0 && (
                      <span className="rounded border border-slate-200 px-1 tabular-nums text-slate-500 dark:border-slate-700">
                        Inherited {map.origins[t]!.inherited}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            {shown.map((f) => (
              <EncounterCard key={`${f.caseId}|${f.modelId}`} fix={f} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
