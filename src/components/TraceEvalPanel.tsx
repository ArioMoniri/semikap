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
import { Trash2 } from 'lucide-react';
import { parseTraceFile, stepKindLabel, stepTypeLabel, TraceParseError, type Trace } from '../lib/eval/trace-schema';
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
import { EmptyState } from './ui/EmptyState';
import { exampleTraceFile, traceTemplate } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { Field, Input, Select } from './ui/Input';
import { count } from '../lib/ui/format';
import { DOCS_BASE } from '../lib/ui/glossary';
import { ExternalLink } from './ExternalLink';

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
  ok: 'text-success',
  'prompt-fixable': 'text-accent',
  'retrieval-fixable': 'text-warning',
  'improved-by-prompt': 'italic text-accent',
  'improved-by-retrieval': 'italic text-warning',
  'capability-bound': 'text-danger',
  untested: 'text-muted',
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

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}

function EncounterCard({ fix }: { fix: EncounterFix }) {
  if (fix.error || !fix.baseline) {
    return (
      <div className="rounded border border-line px-2 py-1 text-warning">
        {fix.caseId} · {fix.modelId}: {fix.error}
      </div>
    );
  }
  const s = fix.baseline;
  const weightById = new Map(s.steps.map((x) => [x.id, x]));
  return (
    <div className="space-y-1 rounded border border-line p-2" data-testid="trace-encounter">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-medium text-fg">
          {fix.caseId} · {fix.modelId}
        </div>
        <div className="tabular-nums text-muted">
          L(τ) {fmt(s.loss)} = steps {fmt(s.components.steps)} · coherence {fmt(s.components.coherence)} · calibration{' '}
          {fmt(s.components.calibration)} · cost {fmt(s.components.cost)}
        </div>
      </div>
      <div className="text-muted">Final diagnosis: {OUTCOME_LABEL[s.final.outcome]}</div>
      <ol className="space-y-1" aria-label={`Steps of ${fix.caseId}`}>
        {fix.steps.map((st) => {
          const sc = weightById.get(st.stepId);
          return (
            <li key={st.stepId} className="border-t border-line pt-1">
              <div className="flex flex-wrap gap-x-2 text-muted">
                <span className="font-medium text-fg" title={`Step type ${st.type}`}>
                  {stepTypeLabel(st.type)}
                </span>
                <span className="text-subtle">step {st.stepId}</span>
                {sc && <span className="text-subtle">{stepKindLabel(sc.kind)}</span>}
                <span className="tabular-nums">loss {fmt(st.baselineLoss)}</span>
                <span className="tabular-nums text-subtle">λ {fmt(sc?.weight ?? NaN, 2)}</span>
              </div>
              {sc?.bestOption && sc.kind === 'acquisition' && (
                <div className="text-subtle">Highest VOI: {sc.bestOption}</div>
              )}
              <div className={VERDICT_CLASS[st.verdict]}>
                {VERDICT_LABEL[st.verdict]}
                {st.fixedBy ? ` (${st.fixedBy})` : ''}
                {ORIGIN_LABEL[st.origin] && <span className="text-subtle"> · {ORIGIN_LABEL[st.origin]}</span>}
              </div>
              {st.oracleVerdict && (
                <div className="text-subtle">With correct upstream: {VERDICT_LABEL[st.oracleVerdict]}</div>
              )}
            </li>
          );
        })}
      </ol>
      {s.coherence.issues.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-warning">
          {s.coherence.issues.map((i, k) => (
            <li key={k}>{i.message}</li>
          ))}
        </ul>
      ) : (
        <div className="text-subtle">No coherence issues in {count(s.coherence.checks, 'check')}.</div>
      )}
    </div>
  );
}

/**
 * Agent traces: import, score and find the cheapest fix. With `bound` (a
 * saved agent work-ups comparison), only that comparison's trace files and
 * models are scored, and nothing is imported or cleared here.
 */
export function TraceEvalPanel({ bound }: { bound?: { files: readonly string[]; models: readonly string[] } } = {}) {
  const [allFiles, setFiles] = useState<LoadedFile[]>([]);
  const files = useMemo(() => {
    if (!bound) return allFiles;
    const keep = new Set(bound.models);
    return allFiles
      .filter((f) => bound.files.includes(f.key))
      .map((f) => ({ ...f, traces: f.traces.filter((t) => keep.has(t.modelId)) }));
  }, [allFiles, bound]);
  const [errors, setErrors] = useState<FileError[]>([]);
  const [model, setModel] = useState('');
  const [beta, setBeta] = useState(0.25);
  const [gamma, setGamma] = useState(0.25);
  const [eta, setEta] = useState(0.1);
  const [decay, setDecay] = useState(0.85);
  const [ratio, setRatio] = useState(0);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const [restored, setRestored] = useState(false);
  // Restore this profile's imported traces (IndexedDB); an import made meanwhile wins.
  useEffect(() => {
    let cancelled = false;
    if (profileId) {
      void loadTraceFiles<Trace>(profileId).then((saved) => {
        if (!cancelled && saved.length > 0) setFiles((cur) => (cur.length ? cur : saved));
        if (!cancelled) setRestored(true);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  async function onFiles(list: File[]) {
    if (list.length === 0) return;
    const errs: FileError[] = [];
    const next = new Map(allFiles.map((f) => [f.key, f]));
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
  }

  /** "8 traces from 1 file": focus lands here after the example loads. */
  const loadedHeading = useRef<HTMLSpanElement>(null);
  async function onExample() {
    const ex = await exampleTraceFile();
    await onFiles([new File([ex.text], ex.name, { type: 'application/json' })]);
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
    <section className="space-y-2 text-body-sm" aria-label="Diagnostic trace evaluation">
      <div className="text-muted">
        Score each step of a model&apos;s work-up against its acceptable answer and find the cheapest fix.{' '}
        <ExternalLink href={`${DOCS_BASE}EVALUATION.md#3-step-level-scoring-of-diagnostic-traces`} className="text-accent hover:underline">
          Learn more
        </ExternalLink>
      </div>
      {!bound && (
        <FilePicker
          label="Trace files (.json)"
          inputLabel="Trace files"
          multiple
          accept=".json,application/json"
          onFiles={(f) => void onFiles(f)}
        />
      )}
      {errors.length > 0 && (
        <ul className="space-y-0.5 text-danger" aria-label="Trace import errors">
          {errors.map((e, i) => (
            <li key={i}>
              {e.file}
              {e.path && (
                <>
                  {' '}
                  at <code className="rounded px-0.5">{e.path}</code>
                </>
              )}
              : {e.detail}
            </li>
          ))}
        </ul>
      )}

      {bound && traces.length === 0 ? (
        restored ? (
          <EmptyState compact title="This comparison's traces were removed">
            Its trace files are no longer in this profile. Import them again under Agent traces, or delete the comparison.
          </EmptyState>
        ) : (
          <p className="text-body text-muted" role="status">
            Reading the traces…
          </p>
        )
      ) : files.length === 0 ? (
        <EmptyState
          compact
          title="Score an agent's step-by-step work-up"
          example={{ label: 'Use the example work-up', onLoad: onExample, focusTarget: () => loadedHeading.current }}
          template={{ file: traceTemplate }}
        >
          No traces loaded. Import trace files to score each step and find the cheapest fix for each failure.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-muted">
            <span ref={loadedHeading} tabIndex={-1}>
              {count(traces.length, 'trace')} from {count(files.length, 'file')}
            </span>
            {!bound && (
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
            )}
          </div>
          <div
            className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(10rem,1fr))]"
            role="group"
            aria-label="Trace scoring settings"
          >
            <Field label="Model">
              <Select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">All models</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="β coherence" help="Weight of the coherence loss.">
              <Input type="number" min={0} step={0.05} value={beta} onChange={(e) => setBeta(Number(e.target.value))} className="tabular-nums" />
            </Field>
            <Field label="γ calibration" help="Weight of the calibration loss.">
              <Input type="number" min={0} step={0.05} value={gamma} onChange={(e) => setGamma(Number(e.target.value))} className="tabular-nums" />
            </Field>
            <Field label="η cost" help="Weight of the test cost.">
              <Input type="number" min={0} step={0.05} value={eta} onChange={(e) => setEta(Number(e.target.value))} className="tabular-nums" />
            </Field>
            <Field label="Step decay" help="Each later step weighs this fraction of the one before.">
              <Input
                type="number"
                min={0.1}
                max={1}
                step={0.05}
                value={decay}
                onChange={(e) => setDecay(Number(e.target.value))}
                className="tabular-nums"
              />
            </Field>
            <Field
              label="Partial improvement"
              help="0: only full repairs count. Above 0, a fix that cuts a step's loss to at most this fraction is listed as improved."
            >
              <Input
                type="number"
                min={0}
                max={0.99}
                step={0.05}
                value={ratio}
                onChange={(e) => setRatio(Math.min(0.99, Math.max(0, Number(e.target.value) || 0)))}
                className="tabular-nums"
              />
            </Field>
          </div>

          <div className="space-y-1">
            <div className="font-medium text-fg">Fix map ({count(map.encounters, 'encounter')})</div>
            <ul className="space-y-1" aria-label="Fix map">
              {map.stepTypes.map((t) => (
                <li key={t} className="border-t border-line pt-1">
                  <div className="font-medium text-fg" title={`Step type ${t}`}>
                    {stepTypeLabel(t)}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {VERDICTS.filter((v) => map.counts[t]![v] > 0).map((v) => (
                      <span
                        key={v}
                        className={`rounded border border-line px-1 tabular-nums ${VERDICT_CLASS[v]}`}
                      >
                        {VERDICT_LABEL[v]} {map.counts[t]![v]}
                      </span>
                    ))}
                    {map.origins[t]!.inherited > 0 && (
                      <span className="rounded border border-line px-1 tabular-nums text-muted">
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
