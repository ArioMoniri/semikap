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

import { useMemo, useRef, useState } from 'react';
import { ListChecks, Trash2 } from 'lucide-react';
import { parseTraceFile, type Trace } from '../lib/eval/trace-schema';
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
  'capability-bound': 'Capability-bound',
  untested: 'Not enough runs',
};
const VERDICT_CLASS: Record<Verdict, string> = {
  ok: 'text-emerald-700 dark:text-emerald-400',
  'prompt-fixable': 'text-sky-700 dark:text-sky-400',
  'retrieval-fixable': 'text-amber-700 dark:text-amber-400',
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
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400">
              <th className="py-1 pr-2">Step</th>
              <th className="py-1 pr-2">Type</th>
              <th className="py-1 pr-2">Kind</th>
              <th className="py-1 pr-2">Loss</th>
              <th className="py-1 pr-2">λ</th>
              <th className="py-1 pr-2">Cheapest fix</th>
              <th className="py-1 pr-2">With correct upstream</th>
            </tr>
          </thead>
          <tbody>
            {fix.steps.map((st) => {
              const sc = weightById.get(st.stepId);
              return (
                <tr key={st.stepId} className="border-t border-slate-100 align-top dark:border-slate-800">
                  <td className="py-1 pr-2">{st.stepId}</td>
                  <td className="py-1 pr-2">{st.type}</td>
                  <td className="py-1 pr-2">
                    {sc?.kind}
                    {sc?.bestOption && sc.kind === 'acquisition' && (
                      <div className="text-slate-400">highest VOI: {sc.bestOption}</div>
                    )}
                  </td>
                  <td className="py-1 pr-2 tabular-nums">{fmt(st.baselineLoss)}</td>
                  <td className="py-1 pr-2 tabular-nums">{fmt(sc?.weight ?? NaN, 2)}</td>
                  <td className={`py-1 pr-2 ${VERDICT_CLASS[st.verdict]}`}>
                    {VERDICT_LABEL[st.verdict]}
                    {st.fixedBy ? ` (${st.fixedBy})` : ''}
                    {ORIGIN_LABEL[st.origin] && <div className="text-slate-400">{ORIGIN_LABEL[st.origin]}</div>}
                  </td>
                  <td className="py-1 pr-2">{st.oracleVerdict ? VERDICT_LABEL[st.oracleVerdict] : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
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
  const [files, setFiles] = useState<{ name: string; traces: Trace[] }[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [beta, setBeta] = useState(0.25);
  const [gamma, setGamma] = useState(0.25);
  const [eta, setEta] = useState(0.1);
  const [decay, setDecay] = useState(0.85);
  const inputRef = useRef<HTMLInputElement>(null);

  async function onFiles(list: FileList | null) {
    if (!list) return;
    const errs: string[] = [];
    const next = new Map(files.map((f) => [f.name, f]));
    for (const file of Array.from(list)) {
      try {
        next.set(file.name, { name: file.name, traces: parseTraceFile(await file.text()) });
      } catch (e) {
        errs.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    setFiles([...next.values()]);
    setErrors(errs);
    if (inputRef.current) inputRef.current.value = '';
  }

  const traces = useMemo(() => files.flatMap((f) => f.traces), [files]);
  const models = useMemo(() => [...new Set(traces.map((t) => t.modelId))].sort(), [traces]);
  const fixes = useMemo(
    () => cheapestFix(traces, { beta, gamma, eta, positionDecay: decay }),
    [traces, beta, gamma, eta, decay],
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
      {errors.map((e, i) => (
        <div key={i} className="text-red-500">
          {e}
        </div>
      ))}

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
            <Button size="sm" variant="ghost" onClick={() => setFiles([])}>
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
          </div>

          <div className="space-y-1">
            <div className="font-medium text-tamias-ink dark:text-slate-100">
              Fix map ({map.encounters} encounter{map.encounters === 1 ? '' : 's'})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[11px]" aria-label="Fix map">
                <thead>
                  <tr className="text-slate-500 dark:text-slate-400">
                    <th className="py-1 pr-2">Step type</th>
                    {VERDICTS.map((v) => (
                      <th key={v} className="py-1 pr-2">
                        {VERDICT_LABEL[v]}
                      </th>
                    ))}
                    <th className="py-1 pr-2">Inherited</th>
                  </tr>
                </thead>
                <tbody>
                  {map.stepTypes.map((t) => (
                    <tr key={t} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="py-1 pr-2 font-medium text-tamias-ink dark:text-slate-100">{t}</td>
                      {VERDICTS.map((v) => (
                        <td key={v} className={`py-1 pr-2 tabular-nums ${map.counts[t]![v] > 0 ? VERDICT_CLASS[v] : 'text-slate-300 dark:text-slate-600'}`}>
                          {map.counts[t]![v]}
                        </td>
                      ))}
                      <td className="py-1 pr-2 tabular-nums">{map.origins[t]!.inherited}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
