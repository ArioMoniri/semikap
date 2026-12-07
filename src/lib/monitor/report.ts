/**
 * Assemble everything the monitoring section of the HTML report (and the
 * Monitoring panel) shows from one set of records: concordance, the period
 * series, drift alarms, subgroup tables and the reporting checklist. Pure.
 */

import type { BenchmarkRecord } from '../benchmark/types';
import { buildChecklist, type Checklist } from './checklist';
import {
  concordanceSeries,
  monitorConcordance,
  ordinalAgreement,
  type ConcordanceSummary,
  type OrdinalAgreement,
  type PeriodPoint,
  type PeriodUnit,
  type ReferenceKind,
} from './concordance';
import { monitorDrift, type DriftParameters, type MonitorDriftResult, type WindowConfig } from './drift';
import type { EmbeddingDriftResult } from './embedding-drift';
import type { AuditHead } from './audit-log';
import type { StopRuleEntry } from './stop-rules';
import type { MonitorRecord } from './schema';
import { monitorSubgroups, type MonitorMetric, type SubgroupField, type SubgroupTable } from './subgroups';

export interface SubgroupSection {
  field: SubgroupField;
  metric: MonitorMetric;
  table: SubgroupTable;
}

export interface MonitoringReport {
  generatedAt: string;
  nRecords: number;
  firstExam: string | null;
  lastExam: string | null;
  models: string[];
  reference: ReferenceKind;
  period: PeriodUnit;
  concordance: ConcordanceSummary;
  /** Weighted kappa between AI and read grades; null when no exam has both grades. */
  ordinal: OrdinalAgreement | null;
  series: PeriodPoint[];
  drift: MonitorDriftResult | null;
  /** Image-embedding drift run in the panel; its alarms are also in `drift.alarms`. */
  embeddingDrift: EmbeddingDriftResult | null;
  subgroups: SubgroupSection[];
  checklist: Checklist;
  /**
   * Stop-rule events from the profile's audit log, added by the caller at
   * export time. Absent: the report has no stop-rule section.
   */
  stopRules?: StopRuleEntry[];
  /** Head of the profile's audit log when the report was made. */
  auditHead?: AuditHead | null;
}

export interface MonitoringReportOptions {
  generatedAt?: string;
  reference?: ReferenceKind;
  period?: PeriodUnit;
  windows?: WindowConfig;
  /** Field for per-stratum output-drift detectors (e.g. modelName). */
  stratifyBy?: 'modelName' | 'site' | 'manufacturer' | 'stationName' | 'softwareVersion';
  /** Subgroup tables to include; defaults cover scanner, site, age band and sex. */
  subgroups?: { field: SubgroupField; metric: MonitorMetric }[];
  minN?: number;
  benchmarkRecords?: readonly BenchmarkRecord[];
  /** Embedding drift result to include; its alarms join the other drift alarms. */
  embeddingDrift?: EmbeddingDriftResult | null;
  /** Alarm limits that replace the defaults in `DRIFT_DEFAULTS` (CUSUM h, PSI alarm, alpha, ...). */
  params?: Partial<DriftParameters>;
}

const DEFAULT_REPORT_SUBGROUPS: { field: SubgroupField; metric: MonitorMetric }[] = [
  { field: 'modelName', metric: 'agreement' },
  { field: 'modelName', metric: 'npa' },
  { field: 'modelName', metric: 'ppa' },
  { field: 'site', metric: 'agreement' },
  { field: 'ageBand', metric: 'agreement' },
  { field: 'sex', metric: 'agreement' },
];

export function buildMonitoringReport(records: readonly MonitorRecord[], opts: MonitoringReportOptions = {}): MonitoringReport {
  const reference = opts.reference ?? 'read';
  const period = opts.period ?? 'month';
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const times = records.map((r) => r.examDate).sort((a, b) => Date.parse(a) - Date.parse(b));
  const ordinal = ordinalAgreement(records);
  const embeddingDrift = opts.embeddingDrift ?? null;
  const base =
    records.length >= 2
      ? monitorDrift(records, {
          reference,
          ...(opts.windows ? { windows: opts.windows } : {}),
          ...(opts.stratifyBy ? { stratifyBy: opts.stratifyBy } : {}),
          ...(opts.params ? { params: opts.params } : {}),
        })
      : null;
  // Embedding alarms join the same list, alarms before warnings as in monitorDrift.
  const drift =
    base && embeddingDrift && embeddingDrift.alarms.length > 0
      ? {
          ...base,
          alarms: [...base.alarms, ...embeddingDrift.alarms].sort((a, b) =>
            a.severity === b.severity ? 0 : a.severity === 'alarm' ? -1 : 1,
          ),
        }
      : base;
  return {
    generatedAt,
    nRecords: records.length,
    firstExam: times[0] ?? null,
    lastExam: times[times.length - 1] ?? null,
    models: [...new Set(records.map((r) => `${r.aiResult.model} ${r.aiResult.swVersion}`))].sort(),
    reference,
    period,
    concordance: monitorConcordance(records, { reference }),
    ordinal: ordinal.n > 0 ? ordinal : null,
    series: concordanceSeries(records, { period, reference }),
    drift,
    embeddingDrift,
    subgroups: (opts.subgroups ?? DEFAULT_REPORT_SUBGROUPS).map(({ field, metric }) => ({
      field,
      metric,
      table: monitorSubgroups(records, field, metric, { reference, ...(opts.minN !== undefined ? { minN: opts.minN } : {}) }),
    })),
    checklist: buildChecklist({
      monitorRecords: records,
      reference,
      drift,
      ...(opts.benchmarkRecords ? { benchmarkRecords: opts.benchmarkRecords } : {}),
      generatedAt,
    }),
  };
}
