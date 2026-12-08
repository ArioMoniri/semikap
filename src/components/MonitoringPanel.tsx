/**
 * Real-world monitoring panel (G5): import monitoring records (CSV or NDJSON)
 * or build them from local benchmark runs, then review AI-versus-reader
 * agreement over time, drift alarms, subgroup performance, and export the
 * reporting checklist and an HTML report. Everything is computed on this
 * device; files are read locally and exports are local downloads. Ids are
 * hashed with the profile's salt, which stays in this browser profile.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clearMonitoring, loadMonitorRecords, loadMonitorSettings, saveMonitorSettings, saveMonitoring } from '../lib/state/profile-data';
import { AlertTriangle, Database, Download, FileJson, FileText, Info, Shield } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { generateHtmlReport } from '../lib/benchmark/report';
import { checklistCounts, checklistToJson } from '../lib/monitor/checklist';
import type { PeriodPoint, PeriodUnit, Proportion, ReferenceKind } from '../lib/monitor/concordance';
import { DRIFT_DEFAULTS, type DriftAlarm, type DriftLayer, type DriftParameters } from '../lib/monitor/drift';
import { auditLogToNdjson, importFileAudit, sha256Hex, type AuditEvent, type ImportFileAudit } from '../lib/monitor/audit-log';
import {
  alarmRaisedEvents,
  decisionEvent,
  embeddingDriftRunEvent,
  embeddingStopRuleAlarms,
  stopRuleTriggers,
  stopRulesFromLog,
  type ModelVersion,
  type StopDecision,
  type StopRuleEntry,
  type StopRuleTrigger,
} from '../lib/monitor/stop-rules';
import { useMonitorAudit } from '../lib/monitor/useMonitorAudit';
import { monitorAuditStore } from '../lib/state/audit-store';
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
import { LineChart } from './plots/Plots';
import { ReportLabelsPanel } from './ReportLabelsPanel';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { exampleMonitoringFile, monitoringTemplate } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { count, fieldLabel } from '../lib/ui/format';
import { AuditLogSection, StopRuleList } from './MonitoringAudit';
import { MonitoringRegistry } from './MonitoringRegistry';
import { parseMonitorImport } from '../lib/monitor/assess-ai-io';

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
  { key: 'cusumH', label: 'CUSUM h', valid: (v) => v > 0 && v <= 100, hint: 'above 0' },
  { key: 'psiAlarm', label: 'PSI alarm', valid: (v) => v > 0 && v <= 10, hint: 'above 0' },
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
          { label: 'Upper 95% limit (Wilson)', color: 'ref', dash: true, points: pts((e) => e.high) },
          { label: 'Lower 95% limit (Wilson)', color: 'ref', dash: true, points: pts((e) => e.low) },
        ]}
      />
      <div className="text-caption text-subtle">
        {series[0]!.period} to {series[series.length - 1]!.period}
        {skipped > 0 ? `; ${skipped} period${skipped === 1 ? '' : 's'} with no exams for this metric not plotted` : ''}.
      </div>
    </>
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

function AlarmGroups({ alarms, embedding }: { alarms: DriftAlarm[]; embedding: boolean }) {
  return (
    <div className="space-y-1">
      {LAYERS.filter((l) => embedding || l.key !== 'embedding').map(({ key, label }) => {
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
                    <span className="break-words">{a.message}</span>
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

export function MonitoringPanel({ records, profileId }: { records: BenchmarkRecord[]; profileId: string | null }) {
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
  // The records whose import is in the log (restored records were logged when imported).
  const [loggedRecords, setLoggedRecords] = useState<MonitorRecord[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadMonitorSettings(pid).then((saved) => {
      if (cancelled) return;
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
        setRestored((n) => n + 1);
      }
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
    if (!before) return;
    const changes = settingChanges(before, now);
    loggedRef.current = now;
    if (changes.length > 0) {
      void saveMonitorSettings(pid, { ...now });
      await appendAudit([{ kind: 'settings.change', actor, data: { changes } }]);
    }
    setLoggedSettings(now);
  }, [pid, actor, appendAudit]);

  // Log each change once typing has paused (not every keystroke); exports and decisions flush first.
  useEffect(() => {
    latestRef.current = settings;
    if (!settingsReady) return;
    if (loggedRef.current === null) {
      loggedRef.current = settings;
      setLoggedSettings(settings);
      return;
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flushSettings(), 800);
  }, [settings, settingsReady, flushSettings]);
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

  function onForget() {
    // Same pattern as deleting a profile: say what goes and ask first.
    const sure =
      monitor.length === 0 ||
      typeof window.confirm !== 'function' ||
      window.confirm(
        `Forget ${count(monitor.length, 'record')} on this device? The audit log keeps a record that they were removed (count and hash, no content). Import the file again to get them back.`
      );
    if (!sure) return;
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
  useEffect(() => {
    if (loggedSettings !== settings || audit.log === null) return;
    if (monitor.length > 0 && loggedRecords !== monitor) return;
    const emb = embedding ? embeddingStopRuleAlarms(embedding.result.alarms, embedding.encoder) : [];
    let triggers: StopRuleTrigger[];
    if (report?.drift) {
      const own = report.drift.alarms.filter((a) => a.layer !== 'embedding');
      triggers = stopRuleTriggers(monitor, { ...report.drift, alarms: [...own, ...emb] });
    } else if (emb.length > 0) {
      triggers = stopRuleTriggers(monitor, { alarms: emb, windows: { config: {} } });
    } else {
      return;
    }
    const known = new Set(audit.log.filter((r) => r.kind === 'alarm.raised').map((r) => r.data.key));
    if (triggers.every((t) => known.has(t.key))) return;
    void appendAudit((log) => alarmRaisedEvents(log, triggers, actor));
  }, [loggedSettings, settings, loggedRecords, report, monitor, embedding, audit.log, appendAudit, actor]);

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

  async function onDecide(rule: StopRuleEntry, decision: StopDecision, reason: string, identifiersConfirmed = false) {
    // Throws ReasonNeedsConfirmation before anything is logged; the form asks.
    const event = decisionEvent(rule, { decision, reason, decidedBy: actor, identifiersConfirmed });
    await flushSettings();
    await appendAudit([event]);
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

  const c = report?.concordance;
  const series = report?.series ?? [];
  const metricOf = (p: PeriodPoint): Proportion => p[seriesMetric];
  const seriesLabel = SERIES_METRICS.find((m) => m.key === seriesMetric)!.label;
  const periodWord = period === 'month' ? 'month' : 'ISO week';
  const counts = report ? checklistCounts(report.checklist) : null;
  const idErrors = errors.filter(isIdError).length;

  return (
    <section data-testid="monitoring-panel" className="space-y-3">
      <p className="text-muted">
        One record per exam: scanner fields from the DICOM header, the AI output, and the radiologist read. Agreement with
        a report-derived read is not clinical accuracy.
      </p>

      {/* Inputs */}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <FilePicker
          label="Import monitoring records"
          inputLabel="Import monitoring records (CSV or NDJSON)"
          help="CSV or NDJSON, one exam per row. Assess-AI AI Results CSV files are read too."
          accept=".csv,.tsv,.txt,.ndjson,.jsonl,.json"
          onFiles={(f) => void onFile(f[0])}
        />
        {records.length > 0 && (
          <Button onClick={() => void onFromBenchmark()}>
            <Database aria-hidden />
            Build from local benchmark runs
          </Button>
        )}
      </div>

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

      {!report || !c ? (
        <EmptyState
          compact
          title="Track a model after it goes live"
          example={{ label: 'Use the sample records', onLoad: onExample, focusTarget: () => loadedHeading.current }}
          template={{ file: monitoringTemplate }}
        >
          Import exam records exported from your systems, or build them from benchmark runs that carry an AI result.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
            <span ref={loadedHeading} tabIndex={-1} className="font-medium text-fg">
              {count(report.nRecords, 'exam')}
            </span>
            <span>
              {report.firstExam?.slice(0, 10)} to {report.lastExam?.slice(0, 10)}
            </span>
            <span>from {source}</span>
            <Button size="sm" variant="ghost" onClick={onForget} title="Remove these records from this profile on this device">
              Forget records
            </Button>
            <label className="inline-flex items-center gap-1">
              Compare AI with
              <select aria-label="Reference" value={reference} onChange={(e) => setReference(e.target.value as ReferenceKind)} className={SELECT}>
                <option value="read">radiologist read</option>
                <option value="truth">adjudicated truth</option>
              </select>
            </label>
          </div>

          {/* Summary */}
          <div data-testid="monitoring-summary" className="overflow-x-auto">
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
                    ['Overall agreement (95% CI)', withCi(c.agreement)],
                    ['PPA (95% CI)', withCi(c.ppa)],
                    ['NPA (95% CI)', withCi(c.npa)],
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
                      'Excluded',
                      `AI indeterminate ${c.excluded.aiIndeterminate}, failed ${c.excluded.aiFailed}; reference uncertain ${c.excluded.referenceUncertain}, missing ${c.excluded.referenceMissing}`,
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

          {/* Time series */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-muted">
              <span className="font-medium text-fg">Over time</span>
              <select aria-label="Series metric" value={seriesMetric} onChange={(e) => setSeriesMetric(e.target.value as typeof seriesMetric)} className={SELECT}>
                {SERIES_METRICS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as PeriodUnit)} className={SELECT}>
                <option value="month">by month</option>
                <option value="week">by ISO week</option>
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
          </div>

          {/* Drift */}
          <div data-testid="monitoring-alarms" className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-muted">
              <span>Drift alarms</span>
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
            {report.drift && (
              <div className="text-caption text-subtle">
                Baseline {count(report.drift.windows.baseline, 'exam')}
                {report.drift.windows.baselineEnd ? ` to ${report.drift.windows.baselineEnd.slice(0, 10)}` : ''}
                {baselineEnd ? '' : ' (earliest third)'}; monitoring {count(report.drift.windows.monitoring, 'exam')}. Bernoulli CUSUM h{' '}
                {report.drift.parameters.cusumH}, shift ×{report.drift.parameters.shiftRatio}, one alarm per excursion;
                chi-square and KS at alpha {report.drift.parameters.alpha} after Holm adjustment across fields; PSI alarm{' '}
                {report.drift.parameters.psiAlarm}.
              </div>
            )}
            {!report.drift ? (
              <div className="text-subtle">Not enough exams to compare a baseline with a monitoring window.</div>
            ) : (
              <AlarmGroups alarms={report.drift.alarms} embedding={embedding !== null} />
            )}
            <StopRuleList rules={stopRules} decidedBy={actor} onDecide={onDecide} />
          </div>
        </>
      )}

      {/* Embedding drift sits next to the drift alarms and stays mounted when records change. */}
      <EmbeddingDriftPanel profileId={profileId} onResult={onEmbedding} showAlarms={!report?.drift} />

      {report && (
        <>

          {/* Subgroups */}
          {subgroups && (
            <div data-testid="monitoring-subgroups" className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-muted">
                <span>Subgroups</span>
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
                  min n
                  <input
                    type="number"
                    min={1}
                    aria-label="Minimum subgroup size"
                    value={minN}
                    onChange={(e) => setMinN(Math.max(1, Number(e.target.value) || 1))}
                    className={`${SELECT} w-12`}
                  />
                </label>
              </div>
              <div className="text-caption text-subtle">
                Overall {withCi(subgroups.overall)}, n {subgroups.overall.n} (grey line). Flagged when the subgroup's 95% CI
                excludes the overall estimate; {count(subgroups.tested, 'subgroup')} estimated, so some flags are expected by chance.
              </div>
              <SubgroupRows table={subgroups} field={subField} />
            </div>
          )}

          <MonitoringRegistry records={monitor} onExport={(file, what, text, mime) => void exportFile(file, what, text, mime)} />

          {/* Exports */}
          <div className="space-y-1">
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
          </div>
        </>
      )}

      <ReportLabelsPanel recordCount={monitor.length} resultIndicators={resultIndicators} onApply={onApplyLabels} />
      {!report && stopRules.length > 0 && <StopRuleList rules={stopRules} decidedBy={actor} onDecide={onDecide} />}
      <AuditLogSection log={audit.log} verification={audit.verification} persistent={audit.persistent} onExport={() => void onExportAudit()} />
    </section>
  );
}
