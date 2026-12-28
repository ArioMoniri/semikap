/**
 * Real-world monitoring (G5), the content of the Monitor workspace: import
 * monitoring records (CSV or NDJSON) or build them from local benchmark
 * runs, then review AI-versus-reader agreement over time, input change, stop
 * rules and subgroup performance, and export the reporting checklist and an
 * HTML report. Everything is computed on this device; files are read locally
 * and exports are local downloads. Ids are hashed with the profile's salt,
 * which stays in this browser profile.
 *
 * One component holds the state of every Monitor tab (`tab` picks what is
 * shown), so alarms keep opening stop-rule events whichever tab is open and
 * the embedding-drift run survives switching tabs.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { clearMonitoring, loadMonitorRecords, loadMonitorSettings, saveMonitorSettings, saveMonitoring } from '../lib/state/profile-data';
import { AlertTriangle, ArrowRight, Database, Download, FileJson, FileText, Info, Shield } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { generateHtmlReport } from '../lib/benchmark/report';
import { checklistCounts, checklistToJson } from '../lib/monitor/checklist';
import {
  concordanceSeries,
  DEFAULT_FAILURE_HANDLING,
  monitorConcordance,
  type FailureHandling,
  type PeriodPoint,
  type PeriodUnit,
  type Proportion,
  type ReferenceKind,
} from '../lib/monitor/concordance';
import { agreementCautions } from '../lib/monitor/agreement-notes';
import { DRIFT_DEFAULTS, type DriftAlarm, type DriftLayer, type DriftParameters } from '../lib/monitor/drift';
import { auditLogToNdjson, importFileAudit, sha256Hex, type AuditEvent, type ImportFileAudit } from '../lib/monitor/audit-log';
import {
  decisionEvents,
  embeddingDriftRunEvent,
  embeddingStopRuleAlarms,
  newAlarmEvents,
  stopRulesFromLog,
  type ModelVersion,
  type StopDecision,
  type StopRuleEntry,
} from '../lib/monitor/stop-rules';
import { clearAlertsFocus, onAlertsFocus, peekAlertsFocus } from '../lib/monitor/focus-firing';
import { useMonitorAudit } from '../lib/monitor/useMonitorAudit';
import { monitorAuditStore } from '../lib/state/audit-store';
import {
  commitSettingsChange,
  dropPendingSettings,
  keepPendingSettings,
  readPendingSettings,
  type PendingSettingsChange,
} from '../lib/state/monitor-settings-scratch';
import type { EmbeddingDriftResult } from '../lib/monitor/embedding-drift';
import { buildMonitoringReport, type MonitoringReport } from '../lib/monitor/report';
import { applyLabelsToMonitorRecords, type ApplyOptions, type LabelRow } from '../lib/monitor/report-labels';
import {
  MONITOR_SCHEMA,
  benchmarkToMonitorRecords,
  monitorRecordsToCsv,
  monitorRecordsToNdjson,
  pseudonymiseIdColumns,
  type MonitorImportError,
  type MonitorRecord,
} from '../lib/monitor/schema';
import {
  DEFAULT_MIN_N,
  METRIC_LABELS,
  MONITOR_METRICS,
  SUBGROUP_FIELDS,
  monitorSubgroups,
  type MonitorMetric,
  type SubgroupField,
  type SubgroupTable,
} from '../lib/monitor/subgroups';
import { downloadText } from '../lib/ui/download';
import { DEFAULT_PROFILE_ID, getProfile, profileSalt } from '../lib/workspace/profiles';
import { EmbeddingDriftPanel } from './EmbeddingDriftPanel';
import { InputMix, RangeControl, VerdictLine } from './monitor/InputMix';
import { inputsView, rangeNote, readInputRange, writeInputRange, type InputRange } from '../lib/monitor/input-verdict';
import { LineChart } from './plots/Plots';
import { ReportLabelsPanel } from './ReportLabelsPanel';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { InlineMessage } from './ui/Panel';
import { exampleMonitoringFile, monitoringTemplate } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { count, fieldLabel } from '../lib/ui/format';
import { askToForgetRecords } from '../lib/monitor/forget';
import { AuditLogSection, type FiringActions } from './MonitoringAudit';
import { MonitoringRegistry } from './MonitoringRegistry';
import { parseMonitorImport } from '../lib/monitor/assess-ai-io';
import {
  alarmMessageParts,
  alarmTriggers,
  compareWithBefore,
  examPeriods,
  examRange,
  firingTitle,
  historyGroups,
  latestValue,
  monitorOverview,
  parseRules,
  ruleChange,
  ruleFromDraft,
  ruleRows,
  type CustomRule,
  type RuleDraft,
} from '../lib/monitor/alert-rules';
import type { PanelId } from '../lib/ui/workspace';
import { MonitorAlerts, type LatestValue } from './MonitorAlerts';
import { MonitorOverview } from './MonitorOverview';
import { OptionsSummary } from './ui/OptionsSummary';
import { Term } from './ui/Term';
import { TermText } from './monitor/TermText';

/** The Monitor workspace's tabs (lib/ui/workspace.ts). */
export type MonitorTab = PanelId<'monitor'>;

const SELECT =
  'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const SERIES_METRICS: { key: 'agreement' | 'ppa' | 'npa' | 'aiPositiveRate'; label: string }[] = [
  { key: 'agreement', label: 'Agreement' },
  { key: 'ppa', label: 'PPA' },
  { key: 'npa', label: 'NPA' },
  { key: 'aiPositiveRate', label: 'AI positive rate' },
];
const LAYERS: { key: DriftLayer; label: string }[] = [
  { key: 'input', label: 'Input (DICOM fields)' },
  { key: 'output', label: 'Output (AI positive rate, scores)' },
  { key: 'performance', label: 'Performance (agreement with labels)' },
  { key: 'embedding', label: 'Embedding (image distribution)' },
];

function f3(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : '—';
}

function withCi(e: { estimate: number; low: number; high: number }): string {
  return Number.isFinite(e.estimate) ? `${f3(e.estimate)} (${f3(e.low)}–${f3(e.high)})` : '—';
}

function kappaCi(k: { kappa: number; low: number; high: number }): string {
  return withCi({ estimate: k.kappa, low: k.low, high: k.high });
}

/** Alarm limits the panel lets you change, with what counts as a valid value. */
type LimitKey = 'cusumH' | 'psiAlarm' | 'alpha';
const LIMITS: { key: LimitKey; label: string; valid: (v: number) => boolean; hint: string }[] = [
  { key: 'cusumH', label: 'Running-total limit (CUSUM h)', valid: (v) => v > 0 && v <= 100, hint: 'above 0' },
  { key: 'psiAlarm', label: 'Mix-shift limit (PSI)', valid: (v) => v > 0 && v <= 10, hint: 'above 0' },
  { key: 'alpha', label: 'alpha', valid: (v) => v > 0 && v < 0.5, hint: 'between 0 and 0.5' },
];
type Limits = Pick<DriftParameters, LimitKey>;
const DEFAULT_LIMITS: Limits = { cusumH: DRIFT_DEFAULTS.cusumH, psiAlarm: DRIFT_DEFAULTS.psiAlarm, alpha: DRIFT_DEFAULTS.alpha };

/** The settings that change which alarms fire; changes are written to the audit log. */
interface MonitorSettings extends Limits {
  reference: ReferenceKind;
  baselineEnd: string;
  minN: number;
}

function settingChanges(from: MonitorSettings, to: MonitorSettings): { setting: string; from: string | number; to: string | number }[] {
  return (Object.keys(to) as (keyof MonitorSettings)[])
    .filter((k) => from[k] !== to[k])
    .map((k) => ({ setting: k, from: from[k], to: to[k] }));
}

/** A number field that only reports valid values; the text can be mid-edit. */
function LimitField({ label, value, valid, hint, onChange }: { label: string; value: number; valid: (v: number) => boolean; hint: string; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isFinite(n) && valid(n);
  return (
    <label className="inline-flex items-center gap-1" title={ok ? undefined : `Must be ${hint}; ${value} is in force`}>
      {label}
      <input
        inputMode="decimal"
        aria-label={`Alarm limit: ${label}`}
        aria-invalid={!ok}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(v) && valid(v)) onChange(v);
        }}
        className={`${SELECT} w-16 tabular-nums`}
      />
    </label>
  );
}

/** Names one settings change in its audit record, so a commit repeated after a reload logs it once. */
const newChangeId = () => `c${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function recordsHash(recs: readonly MonitorRecord[]): Promise<string> {
  return sha256Hex(monitorRecordsToNdjson([...recs]));
}

/** Whether an import error is the hash-like id check (fixable by pseudonymising). */
function isIdError(e: MonitorImportError): boolean {
  // NDJSON names the record field, CSV its column.
  return /^(accessionNumber|acrId|read\.physicianId|accession_number|acr_id|read_physician_id|Accession Number|Patient Identifier|Physician ID): (must be a pseudonymised hash|looks like a DICOM UID)/.test(e.message);
}

/** At most eight evenly spaced period indices for the x axis. */
function periodTicks(n: number): number[] {
  const step = Math.max(1, Math.ceil(n / 8));
  const out: number[] = [];
  for (let i = 0; i < n; i += step) out.push(i);
  return out;
}

/** Estimate over time with its Wilson band; periods with no denominator are skipped. */
function PeriodChart({ series, metric, label, periodWord }: { series: PeriodPoint[]; metric: (p: PeriodPoint) => Proportion; label: string; periodWord: string }) {
  const last = Math.max(1, series.length - 1);
  const pts = (pick: (e: Proportion) => number) =>
    series.flatMap((p, i) => {
      const e = metric(p);
      const y = pick(e);
      return e.n > 0 && Number.isFinite(y) ? [{ x: i, y }] : [];
    });
  const skipped = series.filter((p) => !(metric(p).n > 0)).length;
  return (
    <>
      <LineChart
        width={560}
        height={260}
        xLabel={periodWord}
        yLabel={label}
        xDomain={[0, last]}
        xTicks={periodTicks(series.length)}
        xTickLabel={(v) => (Number.isInteger(v) && series[v] ? series[v]!.period : '')}
        series={[
          { label: 'Estimate', color: 1, points: pts((e) => e.estimate) },
          { label: 'Upper 95% CI limit (Wilson)', color: 'ref', dash: true, points: pts((e) => e.high) },
          { label: 'Lower 95% CI limit (Wilson)', color: 'ref', dash: true, points: pts((e) => e.low) },
        ]}
      />
      <div className="text-caption text-subtle">
        {series[0]!.period} to {series[series.length - 1]!.period}
        {skipped > 0 ? `; ${skipped} period${skipped === 1 ? '' : 's'} with no exams for this metric not plotted` : ''}.
      </div>
    </>
  );
}

/** A titled section of a Monitor tab, with its one-line plain description. */
function Section({
  title,
  description,
  testId,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  testId?: string;
  /** Top right of the section, beside the title. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section data-testid={testId} aria-labelledby={id} className="space-y-2 rounded-sm border border-line bg-panel p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="text-title font-semibold text-fg">
            {title}
          </h2>
          {description && <p className="text-body-sm text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Subgroup table with an inline CI whisker on a shared 0–1 scale. */
function SubgroupRows({ table, field }: { table: SubgroupTable; field: string }) {
  const pct = (v: number) => `${Math.max(0, Math.min(100, v * 100))}%`;
  return (
    <table className="w-full table-fixed border-collapse text-left text-caption">
      <colgroup>
        <col className="w-[34%]" />
        <col className="w-[10%]" />
        <col className="w-[30%]" />
        <col />
      </colgroup>
      <thead>
        <tr className="text-muted">
          <th className="py-1 pr-2">{fieldLabel(field)}</th>
          <th className="py-1 pr-2">n</th>
          <th className="py-1 pr-2">Estimate (95% CI)</th>
          <th className="py-1">CI on 0–1</th>
        </tr>
      </thead>
      <tbody>
        {table.rows.map((r) => (
          <tr key={r.key} className="border-t border-line align-top">
            <td className="break-words py-0.5 pr-2" title={r.key}>
              {r.key}
            </td>
            <td className="py-0.5 pr-2 tabular-nums">{r.n}</td>
            <td className={`py-0.5 pr-2 tabular-nums ${r.flag ? 'font-medium text-danger' : ''}`}>
              {r.suppressed ? 'n below minimum' : withCi(r)}
              {r.flag && <div className="font-normal">{r.flag === 'below' ? 'CI below overall' : 'CI above overall'}</div>}
            </td>
            <td className="py-1">
              {!r.suppressed && Number.isFinite(r.estimate) && (
                <div
                  className="relative h-3 rounded-sm bg-raised"
                  role="img"
                  aria-label={`${r.key}: ${withCi(r)}`}
                >
                  <div className="absolute top-0 h-3 w-px bg-line-strong" style={{ left: pct(table.overall.estimate) }} />
                  <div
                    className={`absolute top-1.5 h-px ${r.flag ? 'bg-danger' : 'bg-accent-fill'}`}
                    style={{ left: pct(r.low), width: `calc(${pct(r.high)} - ${pct(r.low)})` }}
                  />
                  <div
                    className={`absolute top-0.5 h-2 w-1 -translate-x-1/2 rounded-sm ${r.flag ? 'bg-danger' : 'bg-accent-fill'}`}
                    style={{ left: pct(r.estimate) }}
                  />
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AlarmGroups({ alarms, layers }: { alarms: DriftAlarm[]; layers: readonly DriftLayer[] }) {
  return (
    <div className="space-y-1">
      {LAYERS.filter((l) => layers.includes(l.key)).map(({ key, label }) => {
        const list = alarms.filter((a) => a.layer === key);
        const nAlarm = list.filter((a) => a.severity === 'alarm').length;
        const nWarn = list.length - nAlarm;
        return (
          <details key={key} open={nAlarm > 0} data-testid={`monitoring-alarms-${key}`}>
            <summary className="cursor-pointer">
              {label}: {count(nAlarm, 'alarm')}, {count(nWarn, 'warning')}
            </summary>
            {list.length === 0 ? (
              <div className="pl-3 text-subtle">None.</div>
            ) : (
              <ul className="space-y-0.5 pl-1 pt-0.5">
                {list.map((a, i) => (
                  <li key={i} className="flex items-start gap-1">
                    {a.severity === 'alarm' ? (
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-danger" aria-label="Alarm" />
                    ) : (
                      <Info className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-label="Warning" />
                    )}
                    <span className="break-words">
                      <TermText parts={alarmMessageParts(a.message)} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </details>
        );
      })}
    </div>
  );
}

export function MonitoringPanel({
  records,
  profileId,
  tab,
  onTab,
}: {
  records: BenchmarkRecord[];
  profileId: string | null;
  tab: MonitorTab;
  onTab(tab: MonitorTab): void;
}) {
  const [monitor, setMonitor] = useState<MonitorRecord[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [errors, setErrors] = useState<MonitorImportError[]>([]);
  const [failed, setFailed] = useState<{ name: string; text: string; file: ImportFileAudit } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reference, setReference] = useState<ReferenceKind>('read');
  const [period, setPeriod] = useState<PeriodUnit>('month');
  const [seriesMetric, setSeriesMetric] = useState<(typeof SERIES_METRICS)[number]['key']>('agreement');
  // Typed as ISO YYYY-MM-DD (a native date field shows the browser locale's
  // order, such as mm/dd/yyyy); used once it is a complete date.
  const [baselineText, setBaselineText] = useState('');
  const baselineEnd = ISO_DATE.test(baselineText) ? baselineText : '';
  const [subField, setSubField] = useState<SubgroupField>('scanner');
  const [subMetric, setSubMetric] = useState<MonitorMetric>('agreement');
  const [minN, setMinN] = useState(DEFAULT_MIN_N);
  const [embedding, setEmbedding] = useState<{ result: EmbeddingDriftResult; encoder: ModelVersion } | null>(null);
  const [limits, setLimits] = useState<Limits>(DEFAULT_LIMITS);
  /** Agreement › Measures: failed AI outputs count as negative (default) or are left out; display only. */
  const [failures, setFailures] = useState<FailureHandling>(DEFAULT_FAILURE_HANDLING);
  /** Agreement shows only the exams behind a firing ("Open the exams behind it"); display only. */
  // "Open the exams behind it": kept with the records it was opened on, so an import or the sample drops it.
  const [examFocusState, setExamFocus] = useState<{ from: string; to: string; title: string; data: MonitorRecord[] } | null>(null);
  const examFocus = examFocusState && examFocusState.data === monitor ? examFocusState : null;
  const examFocusRef = useRef<HTMLDivElement>(null);
  /** The audit log's details (export, head, checks) are open; kept across tabs. */
  const [auditOpen, setAuditOpen] = useState(false);
  const auditHeading = useRef<HTMLHeadingElement>(null);
  const rulesHeading = useRef<HTMLHeadingElement>(null);
  // Stop rules a person added (Monitor › Alerts); kept with the settings.
  const [rules, setRules] = useState<CustomRule[]>([]);
  const rulesRef = useRef<CustomRule[]>([]);
  // Saved settings are applied once read; until then nothing is logged and no alarm is raised.
  const [settingsReady, setSettingsReady] = useState(false);
  const [restored, setRestored] = useState(0);
  const pid = profileId ?? DEFAULT_PROFILE_ID;
  const actor = getProfile(pid)?.name ?? 'Local profile';
  const audit = useMonitorAudit(pid);
  const { append: appendAudit } = audit;
  const settings = useMemo<MonitorSettings>(
    () => ({ reference, baselineEnd, minN, ...limits }),
    [reference, baselineEnd, minN, limits],
  );
  // The settings last written to the audit log; alarms are raised only once
  // the settings in force have been logged, so a half-typed limit raises nothing.
  const [loggedSettings, setLoggedSettings] = useState<MonitorSettings | null>(null);
  const loggedRef = useRef<MonitorSettings | null>(null);
  const latestRef = useRef<MonitorSettings>(settings);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The id of the change being typed: kept in the scratch copy at once, committed once typing stops. */
  const openChangeRef = useRef<string | null>(null);
  /** Settings changes are committed one at a time, in the order they were made. */
  const commitsRef = useRef<Promise<unknown>>(Promise.resolve());
  // The records whose import is in the log (restored records were logged when imported).
  const [loggedRecords, setLoggedRecords] = useState<MonitorRecord[] | null>(null);

  /**
   * Commit a settings change kept in the scratch copy: its audit record
   * (once), then the settings (lib/state/monitor-settings-scratch.ts).
   * Rejects if the settings cannot be saved; the copy then stays for the next load.
   */
  const commit = useCallback(
    (change: PendingSettingsChange) => {
      const run = () =>
        commitSettingsChange(pid, change, {
          append: (events) => appendAudit(events),
          save: (s) => saveMonitorSettings(pid, s),
          persistent: () => monitorAuditStore().persistent(pid),
        });
      const done = commitsRef.current.then(run, run);
      commitsRef.current = done.catch((e: unknown) => console.warn('[TAMIAS] Monitor settings: not saved; kept for the next load', e));
      return done;
    },
    [pid, appendAudit],
  );
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    let cancelled = false;
    void loadMonitorSettings(pid).then(async (stored) => {
      if (cancelled) return;
      // Changes kept before a reload (or a closed tab) that were not committed yet: the last one is in force.
      const pending = readPendingSettings(pid);
      const saved = pending.at(-1)?.settings ?? stored;
      if (saved) {
        const next = { ...DEFAULT_LIMITS };
        for (const l of LIMITS) {
          const v = saved[l.key];
          if (typeof v === 'number' && l.valid(v)) next[l.key] = v;
        }
        setLimits(next);
        if (saved.reference === 'read' || saved.reference === 'truth') setReference(saved.reference);
        if (typeof saved.baselineEnd === 'string' && (saved.baselineEnd === '' || ISO_DATE.test(saved.baselineEnd))) setBaselineText(saved.baselineEnd);
        if (typeof saved.minN === 'number' && Number.isInteger(saved.minN) && saved.minN >= 1) setMinN(saved.minN);
        const kept = parseRules(saved.stopRules);
        rulesRef.current = kept;
        setRules(kept);
        setRestored((n) => n + 1);
      }
      // They are committed before anything else is logged, so the log and the settings agree.
      for (const change of pending) await commitRef.current(change).catch(() => undefined);
      if (cancelled) return;
      setSettingsReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [pid]);

  /** Log (and keep) the settings in force if they differ from the last logged ones. */
  const flushSettings = useCallback(async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const before = loggedRef.current;
    const now = latestRef.current;
    const id = openChangeRef.current;
    openChangeRef.current = null;
    if (before) {
      const changes = settingChanges(before, now);
      loggedRef.current = now;
      if (changes.length > 0) {
        const change: PendingSettingsChange = { id: id ?? newChangeId(), actor, settings: { ...now, stopRules: rulesRef.current }, changes };
        keepPendingSettings(pid, change);
        await commit(change).catch(() => undefined);
      }
      setLoggedSettings(now);
    }
    // Exports and decisions come after every change made before them.
    await commitsRef.current;
  }, [pid, actor, commit]);

  // Each change is kept at once in a synchronous scratch copy (a reload or a
  // closed tab can come before an asynchronous write starts), and logged and
  // saved once typing has paused (not every keystroke); exports and decisions
  // flush first. A layout effect, so the copy is written in the same task as
  // the edit.
  useLayoutEffect(() => {
    latestRef.current = settings;
    if (!settingsReady) return;
    if (loggedRef.current === null) {
      loggedRef.current = settings;
      setLoggedSettings(settings);
      return;
    }
    const changes = settingChanges(loggedRef.current, settings);
    if (changes.length === 0) {
      // Typed back to the logged settings: nothing to log.
      if (openChangeRef.current) dropPendingSettings(pid, openChangeRef.current);
      openChangeRef.current = null;
    } else {
      openChangeRef.current ??= newChangeId();
      keepPendingSettings(pid, { id: openChangeRef.current, actor, settings: { ...settings, stopRules: rulesRef.current }, changes });
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flushSettings(), 800);
  }, [settings, settingsReady, flushSettings, pid, actor]);
  const flushOnLeave = useRef(flushSettings);
  flushOnLeave.current = flushSettings;
  useEffect(() => () => void flushOnLeave.current(), []);
  // Restore this profile's last imported records (IndexedDB); an import made meanwhile wins.
  useEffect(() => {
    let cancelled = false;
    if (profileId) {
      void loadMonitorRecords(profileId).then((saved) => {
        if (cancelled || !saved || saved.records.length === 0) return;
        if (saved.migrated > 0 || saved.invalid > 0) {
          const parts = [];
          if (saved.migrated > 0) parts.push(`${saved.migrated} saved records converted to the ${MONITOR_SCHEMA} field names`);
          if (saved.invalid > 0) parts.push(`${saved.invalid} saved records no longer validate and are not shown (they stay saved)`);
          setNotice(`${parts.join('; ')}.`);
        }
        setMonitor((cur) => (cur.length ? cur : saved.records));
        setSource((cur) => cur ?? saved.source);
        setLoggedRecords((cur) => cur ?? saved.records);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  function remember(recs: MonitorRecord[], name: string) {
    if (profileId) void saveMonitoring(profileId, recs, name);
  }

  async function onForget() {
    // Same pattern as deleting a profile: say what goes and ask first, in the app (#234).
    if (!(await askToForgetRecords(monitor.length))) return;
    if (monitor.length) {
      const gone = monitor;
      setLoggedRecords(null);
      void recordsHash(gone).then((h) =>
        // No source: it may be a file name. The records hash ties this to its import.
        appendAudit([{ kind: 'records.clear', actor, data: { records: gone.length, recordsSha256: h } }]),
      );
    }
    setMonitor([]);
    setSource(null);
    setNotice(null);
    if (profileId) void clearMonitoring(profileId);
  }

  const built = useMemo((): { report: MonitoringReport | null; error: string | null } => {
    if (monitor.length === 0) return { report: null, error: null };
    try {
      return {
        report: buildMonitoringReport(monitor, {
          reference,
          period,
          stratifyBy: 'modelName',
          minN,
          benchmarkRecords: records,
          embeddingDrift: embedding?.result ?? null,
          params: limits,
          ...(baselineEnd ? { windows: { baseline: { to: baselineEnd } } } : {}),
        }),
        error: null,
      };
    } catch (e) {
      return { report: null, error: (e as Error).message };
    }
  }, [monitor, reference, period, minN, records, baselineEnd, limits, embedding]);
  const report = built.report;
  const stopRules = useMemo(() => (audit.log ? stopRulesFromLog(audit.log) : []), [audit.log]);

  // Every alarm opens a stop-rule event in the audit log, once, after the
  // import and the settings that produced it are in the log. Embedding-drift
  // alarms do too, naming the encoder, with or without monitoring records.
  // The rule itself is pure: alarmTriggers (alert-rules.ts) and newAlarmEvents (stop-rules.ts).
  useEffect(() => {
    if (loggedSettings !== settings || audit.log === null) return;
    if (monitor.length > 0 && loggedRecords !== monitor) return;
    const triggers = alarmTriggers({
      records: monitor,
      drift: report?.drift ?? null,
      embeddingAlarms: embedding ? embeddingStopRuleAlarms(embedding.result.alarms, embedding.encoder) : [],
      rules,
      reference,
    });
    if (newAlarmEvents(audit.log, triggers, actor).length === 0) return;
    // Read the log again at append time, so a key logged meanwhile is not logged twice.
    void appendAudit((log) => newAlarmEvents(log, triggers, actor));
  }, [loggedSettings, settings, loggedRecords, report, monitor, embedding, audit.log, appendAudit, actor, rules, reference]);

  /** Keep the rules with the settings, and log the change (a plain-words line). */
  async function storeRules(next: CustomRule[], change: ReturnType<typeof ruleChange>) {
    await flushSettings();
    rulesRef.current = next;
    const pending: PendingSettingsChange = { id: newChangeId(), actor, settings: { ...(loggedRef.current ?? latestRef.current), stopRules: next }, changes: [change] };
    keepPendingSettings(pid, pending);
    await commit(pending);
    setRules(next);
  }

  async function onAddRule(d: RuleDraft) {
    const rule = ruleFromDraft(d, `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
    await storeRules([...rulesRef.current, rule], ruleChange(rule, 'added', reference));
  }

  async function onRemoveRule(rule: CustomRule) {
    await storeRules(
      rulesRef.current.filter((r) => r.id !== rule.id),
      ruleChange(rule, 'removed', reference),
    );
  }

  /** A finished embedding-drift run: shown, merged into the report, and logged (without set names). */
  const onEmbedding = useCallback(
    (result: EmbeddingDriftResult | null, encoder?: ModelVersion) => {
      if (!result || !encoder) {
        setEmbedding(null);
        return;
      }
      setEmbedding({ result, encoder });
      void appendAudit([embeddingDriftRunEvent(result, encoder, actor)]);
    },
    [appendAudit, actor],
  );

  /** Log an import. `from` is a generic label and a file hash, never the file name. */
  async function logImport(recs: MonitorRecord[], from: ImportFileAudit | { source: string }, previous: MonitorRecord[]) {
    const event: AuditEvent = {
      kind: 'records.import',
      actor,
      data: {
        ...from,
        records: recs.length,
        recordsSha256: await recordsHash(recs),
        replaced: previous.length ? { records: previous.length, recordsSha256: await recordsHash(previous) } : null,
      },
    };
    await appendAudit([event]);
    setLoggedRecords(recs);
  }

  /** Download a file and record the export (with the file's SHA-256) in the audit log. */
  async function exportFile(file: string, what: string, text: string, mime: string) {
    downloadText(file, text, mime);
    await flushSettings();
    await appendAudit([{ kind: 'export', actor, data: { what, file, sha256: await sha256Hex(text) } }]);
  }

  async function onExportAudit() {
    const file = 'tamias-monitor-audit.ndjson';
    await flushSettings();
    await appendAudit([{ kind: 'export', actor, data: { what: 'audit-log', file } }]);
    const log = await monitorAuditStore().load(pid);
    downloadText(file, auditLogToNdjson(log, { profile: actor }), 'application/x-ndjson');
  }

  async function onDecide(targets: StopRuleEntry[], decision: StopDecision, reason: string, identifiersConfirmed = false) {
    // One record per firing. Throws ReasonNeedsConfirmation before anything is logged; the form asks.
    const events = decisionEvents(targets, { decision, reason, decidedBy: actor, identifiersConfirmed });
    await flushSettings();
    await appendAudit(events);
  }
  const subgroups = useMemo(
    () => (monitor.length === 0 ? null : monitorSubgroups(monitor, subField, subMetric, { reference, minN })),
    [monitor, subField, subMetric, reference, minN],
  );

  function load(
    res: { records: MonitorRecord[]; errors: MonitorImportError[] },
    name: string,
    text: string,
    file: ImportFileAudit,
  ): boolean {
    if (res.errors.length > 0) {
      // Strict: a file with any invalid row is not loaded, so results never
      // silently depend on which rows happened to parse.
      setErrors(res.errors);
      setFailed({ name, text, file });
      return false;
    }
    setErrors([]);
    setFailed(null);
    void logImport(res.records, file, monitor);
    setMonitor(res.records);
    setSource(name);
    remember(res.records, name);
    return true;
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setNotice(null);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    load(parseMonitorImport(file.name, text), file.name, text, await importFileAudit(file.name, bytes));
  }

  /** The loaded records' first line ("200 exams"): focus lands here after the sample loads. */
  const loadedHeading = useRef<HTMLSpanElement>(null);
  async function onExample() {
    setNotice(null);
    const f = await exampleMonitoringFile();
    const bytes = new TextEncoder().encode(f.text);
    load(parseMonitorImport(f.name, f.text), f.name, f.text, await importFileAudit(f.name, bytes));
  }

  async function onPseudonymise() {
    if (!failed) return;
    const out = await pseudonymiseIdColumns(failed.name, failed.text, profileSalt(profileId ?? DEFAULT_PROFILE_ID));
    if (load(parseMonitorImport(failed.name, out.text), failed.name, out.text, failed.file)) {
      setNotice(`${count(out.hashed, 'id')} hashed with this profile's salt before import; the original ids were not kept.`);
    }
  }

  async function onFromBenchmark() {
    setNotice(null);
    const res = await benchmarkToMonitorRecords(records, { salt: profileSalt(profileId ?? DEFAULT_PROFILE_ID) });
    setErrors([]);
    setFailed(null);
    void logImport(res.records, { source: 'local benchmark runs' }, monitor);
    setMonitor(res.records);
    setSource('local benchmark runs');
    remember(res.records, 'local benchmark runs');
    if (res.skipped.length > 0) {
      setNotice(
        `${count(res.records.length, 'run')} converted; ${res.skipped.length} skipped (no binary AI result).`
      );
    }
  }

  async function onApplyLabels(rows: LabelRow[], opts: Omit<ApplyOptions, 'salt'>) {
    const res = await applyLabelsToMonitorRecords(monitor, rows, { ...opts, salt: profileSalt(profileId ?? DEFAULT_PROFILE_ID) });
    if (res.matched > 0) {
      setMonitor(res.records);
      remember(res.records, source ?? 'monitoring records');
    }
    return res;
  }

  const resultIndicators = useMemo(
    () => [...new Set(monitor.flatMap((r) => (r.aiResult.resultIndicator ? [r.aiResult.resultIndicator] : [])))],
    [monitor],
  );

  function onExportChecklist() {
    if (!report) return;
    void exportFile('tamias-checklist.json', 'checklist', checklistToJson(report.checklist), 'application/json');
  }

  function onExportHtml() {
    if (!report) return;
    const html = generateHtmlReport({
      profileName: source ?? 'Monitoring',
      generatedAt: report.generatedAt,
      records: [],
      summary: [],
      monitoring: { ...report, stopRules, auditHead: audit.verification?.head ?? null },
    });
    void exportFile('tamias-monitoring-report.html', 'html-report', html, 'text/html');
  }

  /** The exams Agreement shows: every record, or only those behind a firing. */
  // Whole periods, so the count, the table and the chart describe the same exams.
  const shown = useMemo(() => (examFocus ? examPeriods(monitor, examFocus, period) : null), [monitor, examFocus, period]);
  const shownRecords = shown?.records ?? null;
  // Display only: drift checks and alarms always use every record.
  const c =
    report && (shownRecords || failures !== DEFAULT_FAILURE_HANDLING)
      ? monitorConcordance(shownRecords ?? monitor, { reference, failures })
      : report?.concordance;
  const cautions = useMemo(() => agreementCautions(shownRecords ?? monitor, reference), [shownRecords, monitor, reference]);
  const refWord = reference === 'read' ? 'read' : 'truth';
  const shownPeriods = shown ? new Set(shown.periods) : null;
  const series = (report?.series ?? []).filter((p) => !shownPeriods || shownPeriods.has(p.period));
  const metricOf = (p: PeriodPoint): Proportion => p[seriesMetric];
  const seriesLabel = SERIES_METRICS.find((m) => m.key === seriesMetric)!.label;
  const periodWord = period === 'month' ? 'month' : 'ISO week';

  // Monitor › Inputs: the range picks what the charts show; the checks use every record.
  const [inputRange, setInputRange] = useState<{ profile: string; range: InputRange }>(() => ({ profile: pid, range: readInputRange(pid) }));
  const shownRange = inputRange.profile === pid ? inputRange.range : readInputRange(pid);
  const pickRange = (range: InputRange) => {
    setInputRange({ profile: pid, range });
    writeInputRange(pid, range);
  };
  const inputs = useMemo(
    () => inputsView(monitor, report?.drift ?? null, { range: shownRange, unit: period, params: limits }),
    [monitor, report, shownRange, period, limits],
  );
  const imageRuns = useMemo(() => (audit.log ?? []).filter((r) => r.kind === 'embedding-drift.run'), [audit.log]);
  const counts = report ? checklistCounts(report.checklist) : null;
  const idErrors = errors.filter(isIdError).length;
  const pending = stopRules.filter((r) => r.status === 'pending').length;
  // An image check has run: one finished in this session, or a run recorded in the audit log.
  const imageCheck = embedding !== null || (audit.log ?? []).some((r) => r.kind === 'embedding-drift.run');
  const rows = useMemo(
    () => ruleRows(rules, stopRules, limits, reference, { records: monitor, drift: !!report?.drift, imageCheck }),
    [rules, stopRules, limits, reference, monitor, report, imageCheck],
  );
  const seriesByUnit = useMemo(
    () => ({
      month: monitor.length ? concordanceSeries(monitor, { period: 'month', reference }) : [],
      week: monitor.length ? concordanceSeries(monitor, { period: 'week', reference }) : [],
    }),
    [monitor, reference],
  );
  const latest = useCallback<LatestValue>((metric, unit, n) => latestValue(seriesByUnit[unit], metric, n), [seriesByUnit]);

  /** Next steps after a firing (§8.2): what the history's buttons do. */
  const firingActions: FiringActions = {
    onStep(step, entry) {
      const range = examRange(entry.trigger);
      if (step === 'open-exams' && range) {
        setExamFocus({ ...range, title: firingTitle(entry.trigger), data: monitor });
        onTab('agreement');
      } else onTab('inputs');
    },
    compare: (entry) => compareWithBefore(monitor, entry.trigger, reference),
    records: monitor.length > 0,
  };
  // The range banner takes focus when it opens, so the change of tab is announced.
  useEffect(() => {
    if (examFocus && tab === 'agreement') examFocusRef.current?.focus();
  }, [examFocus, tab]);

  // Settings › Activity log links to the audit log: open it once the log is read.
  const [focusRequests, setFocusRequests] = useState(0);
  useEffect(() => onAlertsFocus(() => setFocusRequests((n) => n + 1)), []);
  useEffect(() => {
    if (tab !== 'alerts' || audit.log === null || peekAlertsFocus()?.kind !== 'audit') return;
    clearAlertsFocus();
    if (audit.log.length === 0) return void rulesHeading.current?.focus();
    setAuditOpen(true);
    requestAnimationFrame(() => {
      auditHeading.current?.scrollIntoView?.({ block: 'start' });
      auditHeading.current?.focus({ preventScroll: true });
    });
  }, [tab, audit.log, focusRequests]);

  const groups = useMemo(() => historyGroups(rules, stopRules, reference), [rules, stopRules, reference]);
  const overview = useMemo(
    () =>
      monitor.length === 0
        ? []
        : monitorOverview({ records: monitor, entries: stopRules, driftAlarms: report?.drift?.alarms ?? [], reference }),
    [monitor, stopRules, report, reference],
  );

  function resetOptions() {
    setReference('read');
    setPeriod('month');
    setBaselineText('');
    setLimits(DEFAULT_LIMITS);
    // The limit fields keep their own text: start them again from the defaults.
    setRestored((n) => n + 1);
  }

  const importPicker = (compact: boolean) => (
    <FilePicker
      label="Import monitoring records"
      inputLabel="Import monitoring records (CSV or NDJSON)"
      hideLabel
      buttonLabel={compact ? 'Import other records…' : 'Import exam records…'}
      // With no records yet, importing them is the one way forward (#270).
      primary={!compact}
      accept=".csv,.tsv,.txt,.ndjson,.jsonl,.json"
      onFiles={(f) => void onFile(f[0])}
    />
  );
  const fromBenchmark = records.length > 0 && (
    <Button onClick={() => void onFromBenchmark()}>
      <Database aria-hidden />
      Build from local benchmark runs
    </Button>
  );

  /** What went wrong with the last import, and what was done to it. */
  const feedback = (
    <>
      {errors.length > 0 && failed && (
        <div role="alert" className="space-y-0.5 rounded border border-line p-2 text-danger">
          <div className="font-medium">
            {failed.name} was not loaded: {count(errors.length, 'problem')}.
          </div>
          {errors.slice(0, 5).map((e, i) => (
            <div key={i} className="break-words">
              line {e.line}: {e.message}
            </div>
          ))}
          {errors.length > 5 && <div>and {errors.length - 5} more.</div>}
          {idErrors > 0 && (
            <div className="space-y-1 pt-1 text-muted">
              <div>
                {idErrors} problem{idErrors === 1 ? ' is a raw id' : 's are raw ids'}. You can replace every accession number,
                patient id and physician id with a salted SHA-256 hash on this device; the salt belongs to this profile and is never exported.
              </div>
              <Button size="sm" variant="outline" onClick={() => void onPseudonymise()}>
                <Shield className="h-3 w-3" aria-hidden />
                Pseudonymise IDs and import
              </Button>
            </div>
          )}
        </div>
      )}
      {notice && <div className="text-muted">{notice}</div>}
      {built.error && (
        <div role="alert" className="text-danger">
          {built.error}
        </div>
      )}
    </>
  );

  /** No records yet: only the empty state, no settings (UX spec §5 rule 1, §8.1). */
  const empty = (title: string, focusTarget: () => HTMLElement | null = () => loadedHeading.current) => (
    <EmptyState
      compact
      title={title}
      actions={
        <>
          {importPicker(false)}
          {fromBenchmark}
        </>
      }
      example={{ label: 'Use the sample records', onLoad: onExample, focusTarget }}
      template={{ file: monitoringTemplate }}
    >
      Import exam records from a spreadsheet file (CSV; Assess-AI files too): the AI result and the radiologist read for each exam.
    </EmptyState>
  );

  /** The loaded records: how many, when, from where; focus lands on the count after the sample loads. */
  const recordsLine = report && (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
      <span ref={loadedHeading} tabIndex={-1} className="font-medium text-fg outline-none">
        {count(report.nRecords, 'exam')}
      </span>
      <span>
        {report.firstExam?.slice(0, 10)} to {report.lastExam?.slice(0, 10)}
      </span>
      <span>from {source}</span>
      {importPicker(true)}
      {fromBenchmark}
      <Button size="sm" variant="danger" onClick={() => void onForget()} title="Remove these records from this profile on this device">
        Forget records
      </Button>
    </div>
  );

  const alertsLink = pending > 0 && (
    <div className="flex flex-wrap items-center gap-2 text-body-sm">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
      <span className="text-fg">{pending === 1 ? '1 alert waits for a decision.' : `${pending} alerts wait for a decision.`}</span>
      <Button variant="ghost" size="xs" onClick={() => onTab('alerts')}>
        Review in Alerts <ArrowRight aria-hidden />
      </Button>
    </div>
  );

  const windowsCaption = report?.drift && (
    <div className="text-caption text-subtle">
      Baseline {count(report.drift.windows.baseline, 'exam')}
      {report.drift.windows.baselineEnd ? ` to ${report.drift.windows.baselineEnd.slice(0, 10)}` : ''}
      {baselineEnd ? '' : ' (earliest third)'}; monitoring {count(report.drift.windows.monitoring, 'exam')}. <Term id="cusum">Running-total limit</Term>{' '}
      {report.drift.parameters.cusumH}, shift ×{report.drift.parameters.shiftRatio}, one alarm per excursion; chi-square and KS at alpha{' '}
      {report.drift.parameters.alpha} after Holm adjustment across fields; <Term id="psi">mix-shift limit</Term> {report.drift.parameters.psiAlarm}. Change them under
      Agreement › Options.
    </div>
  );

  const options = (
    <OptionsSummary
      id="monitor.agreement"
      onReset={resetOptions}
      settings={[
        {
          label: 'Compare AI with',
          value: reference,
          defaultValue: 'read',
          text: reference === 'read' ? 'compared with the radiologist read' : 'compared with adjudicated truth',
        },
        { label: 'Period', value: period, defaultValue: 'month', text: period === 'month' ? 'by month' : 'by ISO week' },
        { label: 'Baseline', value: baselineEnd, defaultValue: '', text: baselineEnd ? `baseline to ${baselineEnd}` : 'baseline: earliest third' },
        { label: 'Running-total limit', value: limits.cusumH, defaultValue: DEFAULT_LIMITS.cusumH, text: `running-total limit ${limits.cusumH}` },
        { label: 'Mix-shift limit', value: limits.psiAlarm, defaultValue: DEFAULT_LIMITS.psiAlarm, text: `mix-shift limit ${limits.psiAlarm}` },
        { label: 'alpha', value: limits.alpha, defaultValue: DEFAULT_LIMITS.alpha, text: `α ${limits.alpha}` },
      ]}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body-sm text-muted">
        <label className="inline-flex items-center gap-1">
          Compare AI with
          <select aria-label="Reference" value={reference} onChange={(e) => setReference(e.target.value as ReferenceKind)} className={SELECT}>
            <option value="read">radiologist read</option>
            <option value="truth">adjudicated truth</option>
          </select>
        </label>
        <label className="inline-flex items-center gap-1">
          Group exams
          <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodUnit)} className={SELECT}>
            <option value="month">by month</option>
            <option value="week">by ISO week</option>
          </select>
        </label>
        <label className="inline-flex items-center gap-1">
          Baseline ends
          <input
            inputMode="numeric"
            aria-label="Baseline window end date"
            aria-invalid={baselineText !== '' && !ISO_DATE.test(baselineText)}
            placeholder="YYYY-MM-DD"
            value={baselineText}
            onChange={(e) => setBaselineText(e.target.value.trim())}
            className={`${SELECT} w-32 tabular-nums`}
          />
        </label>
        {LIMITS.map((l) => (
          <LimitField
            key={`${l.key}-${restored}`}
            label={l.label}
            value={limits[l.key]}
            valid={l.valid}
            hint={l.hint}
            onChange={(v) => setLimits((cur) => (cur[l.key] === v ? cur : { ...cur, [l.key]: v }))}
          />
        ))}
      </div>
      <p className="mt-2 text-caption text-subtle">Changes to these settings are written to the audit log.</p>
    </OptionsSummary>
  );

  return (
    <section data-testid="monitoring-panel" data-tab={tab} className="space-y-4 text-body">
      {tab === 'overview' &&
        (!report ? (
          <>
            {feedback}
            {empty('Track a model after it goes live')}
          </>
        ) : (
          <>
            {feedback}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
              <span ref={loadedHeading} tabIndex={-1} className="font-medium text-fg outline-none">
                {count(report.nRecords, 'exam')}
              </span>
              <span>
                {report.firstExam?.slice(0, 10)} to {report.lastExam?.slice(0, 10)}
              </span>
              <span>from {source}</span>
            </div>
            <MonitorOverview models={overview} reference={reference} onAlerts={() => onTab('alerts')} onAgreement={() => onTab('agreement')} />
            <p className="text-caption text-subtle">
              Alert: an alert waits for a decision. Watch: an alert was decided since the start of the latest 30 days of data, or a
              drift check shows a warning.
            </p>
          </>
        ))}

      {tab === 'agreement' &&
        (!report || !c ? (
          <>
            {feedback}
            {empty('Track a model after it goes live')}
          </>
        ) : (
          <>
            {recordsLine}
            {feedback}
            {alertsLink}
            {examFocus && shown && (
              <div
                ref={examFocusRef}
                tabIndex={-1}
                data-testid="exam-range"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-line bg-raised px-3 py-2 text-body-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="min-w-0 flex-1 break-words">
                  The exams behind {examFocus.title}: {shown.label}, {count(shown.records.length, 'exam')}. Drift checks and alarms still
                  use every exam.
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setExamFocus(null);
                    loadedHeading.current?.focus();
                  }}
                >
                  Show all exams
                </Button>
              </div>
            )}

            <Section title="Measures" description="Each with its 95% CI (Wilson)." testId="monitoring-summary">
              <label className="inline-flex flex-wrap items-center gap-1 text-body-sm text-muted">
                Failed AI outputs
                <select
                  aria-label="Failed AI outputs"
                  value={failures}
                  onChange={(e) => setFailures(e.target.value as FailureHandling)}
                  className={SELECT}
                >
                  <option value="as-miss">count as negative (default)</option>
                  <option value="exclude">exclude failures (sensitivity analysis)</option>
                </select>
              </label>
              {failures === 'exclude' && (
                <InlineMessage tone="warning" role="note">
                  Exclude-failures view: failed AI outputs are left out, so these measures can read higher than in use. The default counts
                  them as negative calls.
                </InlineMessage>
              )}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-caption">
                  <tbody>
                    <tr className="border-t border-line">
                      <td className="py-0.5 pr-2 text-muted">Exams analysed</td>
                      <td className="py-0.5 tabular-nums">
                        {c.n} (AI+/ref+ {c.table.a}, AI+/ref− {c.table.b}, AI−/ref+ {c.table.c}, AI−/ref− {c.table.d})
                      </td>
                    </tr>
                    {(
                      [
                        [`Sensitivity vs ${refWord} (PPA, 95% CI)`, `${withCi(c.ppa)}, ${c.ppa.x} of ${c.ppa.n}`],
                        [`Specificity vs ${refWord} (NPA, 95% CI)`, `${withCi(c.npa)}, ${c.npa.x} of ${c.npa.n}`],
                        ['Overall agreement (95% CI)', `${withCi(c.agreement)}, ${c.agreement.x} of ${c.agreement.n}`],
                        ["Cohen's kappa (95% CI)", kappaCi(c.kappa)],
                        ['PABAK', f3(c.pabak)],
                        ...(report.ordinal
                          ? ([
                              [
                                'Graded outputs',
                                `${count(report.ordinal.n, 'exam')} with AI and read grades, scale 0–${report.ordinal.grades.length - 1}${report.ordinal.declaredLevels ? ' (declared)' : ' (highest grade seen)'}`,
                              ],
                              ['Weighted kappa, linear (95% CI)', kappaCi(report.ordinal.linear)],
                              ['Weighted kappa, quadratic (95% CI)', kappaCi(report.ordinal.quadratic)],
                            ] as const)
                          : []),
                        ['AI / reference positive rate', `${f3(c.aiPositiveRate.estimate)} / ${f3(c.referencePositiveRate.estimate)}`],
                        [
                          'Failed AI outputs',
                          `${c.excluded.aiFailed}, ${c.failures === 'as-miss' ? `counted as negative (a miss when the ${refWord} is positive)` : 'excluded'}`,
                        ],
                        [
                          'Excluded',
                          `AI indeterminate ${c.excluded.aiIndeterminate}${c.failures === 'exclude' ? `, failed ${c.excluded.aiFailed}` : ''}; reference uncertain ${c.excluded.referenceUncertain}, missing ${c.excluded.referenceMissing}`,
                        ],
                      ] as const
                    ).map(([k, v]) => (
                      <tr key={k} className="border-t border-line">
                        <td className="py-0.5 pr-2 text-muted">{k}</td>
                        <td className="py-0.5 tabular-nums">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {cautions.map((t) => (
                <InlineMessage key={t} tone="warning" role="note" className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span data-testid="agreement-caution">{t}</span>
                </InlineMessage>
              ))}
              <p className="text-caption text-subtle">
                Compared with the {reference === 'read' ? 'radiologist read' : 'adjudicated truth'}. Agreement with a report-derived read is
                not clinical accuracy.
              </p>
              <details>
                <summary className="cursor-pointer text-muted">
                  Discordant exams: AI positive / reference negative {c.aiPositiveReferenceNegative.length}, AI negative /
                  reference positive {c.aiNegativeReferencePositive.length}
                </summary>
                <div className="mt-1 grid grid-cols-2 gap-2 font-mono text-caption">
                  <div className="min-w-0">
                    <div className="mb-0.5 font-sans text-muted">AI+ / ref−</div>
                    {c.aiPositiveReferenceNegative.slice(0, 50).map((id) => (
                      <div key={id} className="truncate" title={id}>
                        {id}
                      </div>
                    ))}
                  </div>
                  <div className="min-w-0">
                    <div className="mb-0.5 font-sans text-muted">AI− / ref+</div>
                    {c.aiNegativeReferencePositive.slice(0, 50).map((id) => (
                      <div key={id} className="truncate" title={id}>
                        {id}
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            </Section>

            {options}

            <Section
              title="Over time"
              description={`${seriesLabel} per ${periodWord}; the dashed lines are its 95% CI (Wilson).`}
            >
              <div className="flex flex-wrap items-center gap-2 text-muted">
                <select aria-label="Series metric" value={seriesMetric} onChange={(e) => setSeriesMetric(e.target.value as typeof seriesMetric)} className={SELECT}>
                  {SERIES_METRICS.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              {series.length > 0 && <PeriodChart series={series} metric={metricOf} label={seriesLabel} periodWord={periodWord} />}
              <div data-testid="monitoring-periods" className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-caption">
                  <thead>
                    <tr className="text-muted">
                      <th className="py-1 pr-2">{period === 'month' ? 'Month' : 'Week'}</th>
                      <th className="py-1 pr-2">x/n</th>
                      <th className="py-1 pr-2">{seriesLabel} (95% CI)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {series.map((p) => {
                      const e = metricOf(p);
                      return (
                        <tr key={p.period} className="border-t border-line">
                          <td className="py-0.5 pr-2">{p.period}</td>
                          <td className="py-0.5 pr-2 tabular-nums">
                            {e.x}/{e.n}
                          </td>
                          <td className="py-0.5 pr-2 tabular-nums">{withCi(e)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Section>

            <Section
              title="Drift checks"
              description="Whether agreement or the AI's output moved away from the baseline. Each alarm opens a stop rule in Alerts."
              testId="monitoring-alarms"
            >
              {windowsCaption}
              {!report.drift ? (
                <div className="text-subtle">Not enough exams to compare a baseline with a monitoring window.</div>
              ) : (
                <AlarmGroups alarms={report.drift.alarms} layers={['performance', 'output']} />
              )}
            </Section>

            <ReportLabelsPanel recordCount={monitor.length} resultIndicators={resultIndicators} onApply={onApplyLabels} />

            <MonitoringRegistry records={monitor} onExport={(file, what, text, mime) => void exportFile(file, what, text, mime)} />

            <Section title="Export" description="Reports and records, saved as files on this computer.">
              {counts && (
                <div className="text-muted">
                  Reporting checklist (CLAIM 2024, STARD-AI, TRIPOD+AI): {counts.filled} filled, {counts.partial} partial,{' '}
                  {counts.missing} for the author to complete.
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={onExportChecklist}>
                  <FileJson className="h-3 w-3" aria-hidden />
                  Export checklist (JSON)
                </Button>
                <Button size="sm" variant="outline" onClick={onExportHtml}>
                  <FileText className="h-3 w-3" aria-hidden />
                  Export HTML report
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void exportFile('tamias-monitor.ndjson', 'records-ndjson', monitorRecordsToNdjson(monitor), 'application/x-ndjson')}
                >
                  <Download className="h-3 w-3" aria-hidden />
                  Export records (NDJSON)
                </Button>
                <Button size="sm" variant="outline" onClick={() => void exportFile('tamias-monitor.csv', 'records-csv', monitorRecordsToCsv(monitor), 'text/csv')}>
                  <Download className="h-3 w-3" aria-hidden />
                  Export records (CSV)
                </Button>
              </div>
            </Section>
          </>
        ))}

      {tab === 'inputs' && (
        <>
          {alertsLink}
          <Section
            title="Scanner and protocol mix"
            description="Whether the image headers changed from the reference period: scanner, software, kernel, slice thickness."
            testId="monitoring-inputs"
            actions={report?.drift ? <RangeControl value={shownRange} onChange={pickRange} /> : undefined}
          >
            {!report ? (
              <>
                {feedback}
                {empty('Scanner checks need exam records')}
              </>
            ) : (
              <>
                <VerdictLine verdict={inputs.verdict} testId="input-verdict" />
                <p className="text-caption text-subtle" data-testid="input-range-note">
                  {report.drift ? rangeNote(report.drift.windows.monitoring, inputs.shown) : 'Import more exams to compare a reference period with the exams since.'}
                </p>
                {report.drift && <InputMix view={inputs} params={report.drift.parameters} periodWord={shownRange === 'all' ? periodWord : 'ISO week'} />}
              </>
            )}
          </Section>
        </>
      )}
      {/* Input change from images stays mounted on every tab: its sets and result survive switching. */}
      <div hidden={tab !== 'inputs'}>
        <Section
          title="Input change (images)"
          description="Whether new images look different to an image encoder from a reference set, not only in the image headers."
        >
          <EmbeddingDriftPanel profileId={profileId} onResult={onEmbedding} runs={imageRuns} />
        </Section>
      </div>

      {tab === 'alerts' && (
        <>
          {feedback}
          <MonitorAlerts
            rows={rows}
            groups={groups}
            loaded={audit.log !== null}
            empty={monitor.length === 0 ? empty('Stop rules need exam records', () => rulesHeading.current) : undefined}
            decidedBy={actor}
            unit={period}
            latest={latest}
            actions={firingActions}
            onDecide={onDecide}
            onAddRule={onAddRule}
            onRemoveRule={onRemoveRule}
            headingRef={rulesHeading}
            audit={
              <AuditLogSection
                log={audit.log}
                verification={audit.verification}
                persistent={audit.persistent}
                onExport={() => void onExportAudit()}
                open={auditOpen}
                onOpenChange={setAuditOpen}
                headingRef={auditHeading}
              />
            }
          />
        </>
      )}

      {tab === 'subgroups' &&
        (!subgroups ? (
          <>
            {feedback}
            {empty('Subgroups need exam records')}
          </>
        ) : (
          <Section
            title="Subgroups"
            description="Each row's estimate with its 95% CI; the grey line is the overall value."
            testId="monitoring-subgroups"
          >
            <div className="flex flex-wrap items-center gap-2 text-muted">
              <select aria-label="Subgroup field" value={subField} onChange={(e) => setSubField(e.target.value as SubgroupField)} className={SELECT}>
                {SUBGROUP_FIELDS.map((f) => (
                  <option key={f} value={f}>
                    {fieldLabel(f)}
                  </option>
                ))}
              </select>
              <select aria-label="Subgroup metric" value={subMetric} onChange={(e) => setSubMetric(e.target.value as MonitorMetric)} className={SELECT}>
                {MONITOR_METRICS.map((m) => (
                  <option key={m} value={m}>
                    {METRIC_LABELS[m]}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1">
                Smallest subgroup shown
                <input
                  type="number"
                  min={1}
                  aria-label="Minimum subgroup size"
                  value={minN}
                  onChange={(e) => setMinN(Math.max(1, Number(e.target.value) || 1))}
                  className={`${SELECT} w-14`}
                />
              </label>
            </div>
            <div className="text-caption text-subtle">
              Overall {withCi(subgroups.overall)}, n {subgroups.overall.n} (grey line). Flagged when the subgroup's 95% CI
              excludes the overall estimate; {count(subgroups.tested, 'subgroup')} estimated, so some flags are expected by chance.
            </div>
            <SubgroupRows table={subgroups} field={subField} />
          </Section>
        ))}
    </section>
  );
}
