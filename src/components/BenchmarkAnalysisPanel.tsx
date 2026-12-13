/**
 * Benchmark analysis sub-panel (Phase 2-3): completeness, subgroup metrics,
 * concordance, and the offline privacy report — all computed locally from the
 * active profile's benchmark records.
 */

import { useMemo, useState } from 'react';
import { completenessSentence, summarizeCompleteness } from '../lib/benchmark/completeness';
import { SUBGROUP_KEYS, subgroupByModel, type SubgroupCell, type SubgroupKey } from '../lib/benchmark/subgroup';
import { newestPerCase } from '../lib/benchmark/result-sets';
import { displayNames } from '../lib/benchmark/verdict';
import { casePairing, recordModelKey } from '../lib/eval/compare-records';
import { concordanceFromRecords } from '../lib/benchmark/concordance';
import { auditNetwork, type NetEntry } from '../lib/benchmark/network-log';
import { caseReviewRows, sortRows, type SortKey } from '../lib/benchmark/case-review';
import { summarizeFailures } from '../lib/benchmark/failure';
import { setAdjudication, getAdjudication, type AdjudicationStatus, type DiscordanceReason } from '../lib/benchmark/adjudication';
import { blandAltman, pearson, volumePairs } from '../lib/plots/agreement';
import { histogram, forestFromGroups } from '../lib/plots/distributions';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { count, fieldLabel } from '../lib/ui/format';
import { Scatter, BarChart, ForestPlot } from './plots/Plots';
import { EmptyState } from './ui/EmptyState';
import { Field, Select } from './ui/Input';
import { Table, THead, Th, Tr, Td } from './ui/Table';
import { Term } from './ui/Term';
import { LabelInsights } from './evaluate/LabelInsights';

const ADJ_STATUSES: AdjudicationStatus[] = ['pending', 'agree-ai', 'agree-reference', 'indeterminate'];
const ADJ_REASONS: DiscordanceReason[] = ['ai-false-positive', 'ai-false-negative', 'labeling-error', 'borderline', 'protocol-difference', 'other'];

const SORT_KEYS: SortKey[] = ['dice', 'iou', 'hd95Mm', 'auroc', 'inferMs', 'caseId'];

const STATUS_LABEL: Record<AdjudicationStatus, string> = {
  pending: 'Pending',
  'agree-ai': 'Agree with AI',
  'agree-reference': 'Agree with reference',
  indeterminate: 'Indeterminate',
};

const REASON_LABEL: Record<DiscordanceReason, string> = {
  'ai-false-positive': 'AI false positive',
  'ai-false-negative': 'AI false negative',
  'labeling-error': 'Labelling error',
  borderline: 'Borderline',
  'protocol-difference': 'Protocol difference',
  other: 'Other',
};

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
}

const H3 = 'text-body font-medium text-fg';

/** Group value for a record under the selected subgroup key (mirrors subgroup.ts). */
function keyOf(r: BenchmarkRecord, key: SubgroupKey): string {
  const m = r.case.meta;
  if (key === 'contrast') return m?.contrast === undefined ? 'unknown' : m.contrast ? 'contrast' : 'non-contrast';
  if (key === 'ageBand') {
    const a = m?.ageYears;
    if (a === undefined) return 'unknown';
    if (a < 30) return '<30';
    if (a < 50) return '30-49';
    if (a < 70) return '50-69';
    return '70+';
  }
  const v = m?.[key];
  return v === undefined || v === null ? 'unknown' : String(v);
}

function macroDice(r: BenchmarkRecord): number {
  const vals = (r.segmentation ?? []).map((s) => s.dice).filter((n) => Number.isFinite(n));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
}

export function BenchmarkAnalysisPanel({
  records: given,
  profileId,
  subgroups = true,
}: {
  records: BenchmarkRecord[];
  profileId: string | null;
  /**
   * Show the per-model subgroup table and forest plot. A comparison's
   * Subgroups tab has its own paired table and leaves them out.
   */
  subgroups?: boolean;
}) {
  // The results that count: each model's newest per case, keyed as the paired
  // tests key cases (siteA's and siteB's case001 are two), as every other view.
  const records = useMemo(() => newestPerCase(given).records, [given]);
  const [subKey, setSubKey] = useState<SubgroupKey>('modality');
  const [sortKey, setSortKey] = useState<SortKey>('dice');
  const [adjTick, setAdjTick] = useState(0);

  if (records.length === 0) {
    return (
      <EmptyState title="Nothing to analyse yet">
        Score cases or import results first. Completeness, subgroups, concordance and case review appear here.
      </EmptyState>
    );
  }

  const completeness = summarizeCompleteness(records);
  const caseKey = casePairing(records);
  const nameOf = displayNames([...new Set(records.map(recordModelKey))]);
  // Subgroups per model, then per group: models are never pooled, each case
  // counts once per model (a re-run replaces the earlier record), and each
  // cell has its n of distinct cases and a 95% CI.
  const byMetric = {
    dice: subgroupByModel(records, subKey, 'dice', { caseKey }),
    iou: subgroupByModel(records, subKey, 'iou', { caseKey }),
    hd95: subgroupByModel(records, subKey, 'hd95Mm', { caseKey }),
  };
  const cell = (m: keyof typeof byMetric, model: string, key: string): SubgroupCell | undefined =>
    byMetric[m].find((g) => g.model === model)?.rows.find((r) => r.key === key);
  const subgroupRows = byMetric.dice.flatMap((g) =>
    g.rows.map((r) => ({ model: g.model, key: r.key, dice: r, iou: cell('iou', g.model, r.key), hd95: cell('hd95', g.model, r.key) }))
  );
  const severalModels = completeness.summary.models > 1;
  const concordance = concordanceFromRecords(records);
  // Network audit from the page's own resource timings (doc §4.10).
  const selfOrigin = typeof location !== 'undefined' ? location.origin : 'app://local';
  const netEntries: NetEntry[] =
    typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('resource').map((e) => ({ url: (e as PerformanceResourceTiming).name, method: 'GET' }))
      : [];
  const netAudit = auditNetwork(netEntries, selfOrigin);

  // Volume agreement (Bland-Altman + correlation) per scored label: in mL when
  // every label carries volumes, otherwise voxel counts. Imported (metric-only)
  // records carry NaN voxel counts and are left out.
  const volume = volumePairs(records.flatMap((r) => r.segmentation ?? []));
  const volPairs = volume.pairs;
  const ba = volPairs.length >= 2 ? blandAltman(volPairs) : null;
  const corr = volPairs.length >= 2 ? pearson(volPairs) : NaN;

  const runtimeBins = histogram(
    records.map((r) => r.runtime.inferMs).filter((n) => Number.isFinite(n)),
    8
  );

  // Subgroup forest (mean Dice and 95% CI per model and group).
  const groupMap = new Map<string, number[]>();
  for (const r of records) {
    if (r.task !== 'segmentation' || !r.segmentation) continue;
    const d = macroDice(r);
    if (!Number.isFinite(d)) continue;
    const k = severalModels ? `${nameOf(recordModelKey(r))}: ${keyOf(r, subKey)}` : keyOf(r, subKey);
    groupMap.set(k, [...(groupMap.get(k) ?? []), d]);
  }
  const forestRows = forestFromGroups([...groupMap].map(([label, values]) => ({ label, values })));

  // Case-level review (doc §4.6) + failure-mode summary (doc §4.5).
  const reviewRows = sortRows(caseReviewRows(records), sortKey);
  const failures = summarizeFailures(records);
  const failureKinds = Object.entries(failures.byKind).filter(([k, n]) => k !== 'none' && n > 0);

  function onAdjudicate(caseId: string, patch: { status?: AdjudicationStatus; reason?: DiscordanceReason }) {
    if (!profileId) return;
    const prev = getAdjudication(profileId, caseId);
    setAdjudication(profileId, {
      caseId,
      status: patch.status ?? prev?.status ?? 'pending',
      ...(patch.reason ?? prev?.reason ? { reason: patch.reason ?? prev?.reason } : {}),
      updatedAt: new Date().toISOString(),
    });
    setAdjTick((t) => t + 1);
  }

  const { summary } = completeness;
  return (
    <section className="space-y-5 text-body">
      {/* Completeness (Assess-AI accrual) */}
      <div className="space-y-1">
        <h3 className={H3}>Data completeness</h3>
        <p className="text-muted">
          {count(summary.cases, 'distinct case')} in {count(summary.records, 'record')}
          {severalModels ? ` from ${count(summary.models, 'model')}` : ''}. Of the cases, {completenessSentence(summary)};{' '}
          <span className="font-medium text-fg">{(summary.completeFraction * 100).toFixed(0)}% are complete</span>.
        </p>
      </div>

      {/* Subgroup metrics */}
      {subgroups && (
      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 className={H3}>Subgroups</h3>
          <Field label="Group by" className="w-44">
            <Select value={subKey} onChange={(e) => setSubKey(e.target.value as SubgroupKey)}>
              {SUBGROUP_KEYS.map((k) => (
                <option key={k} value={k}>
                  {fieldLabel(k)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {subgroupRows.length === 0 ? (
          <p className="text-muted">Subgroups need scored segmentation runs.</p>
        ) : (
          <Table aria-label={`Segmentation metrics by ${fieldLabel(subKey).toLowerCase()}`}>
            <THead>
              <tr>
                <Th>Model</Th>
                <Th>{fieldLabel(subKey)}</Th>
                <Th numeric>Cases</Th>
                <Th numeric>
                  <Term id="dice" variant="short" />
                </Th>
                <Th numeric>95% CI</Th>
                <Th numeric>
                  <Term id="hd95" variant="short" />
                </Th>
                <Th numeric>
                  <Term id="iou" variant="short" />
                </Th>
              </tr>
            </THead>
            <tbody>
              {subgroupRows.map((g) => (
                <Tr key={`${g.model}|${g.key}`}>
                  <Td>{nameOf(g.model)}</Td>
                  <Td>{g.key === 'unknown' ? 'Not recorded' : g.key}</Td>
                  <Td numeric>{g.dice.n}</Td>
                  <Td numeric>{fmt(g.dice.mean)}</Td>
                  <Td numeric title={g.dice.ciMethod}>
                    {g.dice.n < 2 ? 'n < 2' : `${fmt(g.dice.ciLow)} to ${fmt(g.dice.ciHigh)}`}
                  </Td>
                  <Td numeric>{fmt(g.hd95?.mean ?? NaN, 2)}</Td>
                  <Td numeric>{fmt(g.iou?.mean ?? NaN)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </div>
      )}

      {/* Concordance (Assess-AI) */}
      <div className="space-y-1">
        <h3 className={H3}>Concordance with the reference</h3>
        {concordance.total === 0 ? (
          <p className="text-muted">
            No AI or reference findings recorded. Import results with AI result and reference result columns to
            measure concordance.
          </p>
        ) : (
          <p className="text-muted">
            <span className="font-medium text-fg">{(concordance.rate * 100).toFixed(1)}%</span> concordant (95% CI{' '}
            {(concordance.ciLow * 100).toFixed(1)} to {(concordance.ciHigh * 100).toFixed(1)}%),{' '}
            {count(concordance.discordant, 'discordant case')}.
          </p>
        )}
        {concordance.discordant > 0 && (
          <div className="space-y-1 pt-1" data-adj-tick={adjTick}>
            <p className="text-body-sm text-muted">Adjudicate the discordant cases:</p>
            {concordance.discordantCaseIds.slice(0, 12).map((cid) => {
              const adj = profileId ? getAdjudication(profileId, cid) : null;
              return (
                <div key={cid} className="flex flex-wrap items-center gap-2">
                  <span className="w-28 shrink-0 truncate" title={cid}>
                    {cid}
                  </span>
                  <Select
                    aria-label={`Decision for ${cid}`}
                    className="w-48"
                    value={adj?.status ?? 'pending'}
                    onChange={(e) => onAdjudicate(cid, { status: e.target.value as AdjudicationStatus })}
                  >
                    {ADJ_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {STATUS_LABEL[st]}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label={`Reason for ${cid}`}
                    className="w-48"
                    value={adj?.reason ?? ''}
                    onChange={(e) => onAdjudicate(cid, { reason: e.target.value as DiscordanceReason })}
                  >
                    <option value="">Choose a reason</option>
                    {ADJ_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {REASON_LABEL[r]}
                      </option>
                    ))}
                  </Select>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Failure-mode summary (doc §4.5) */}
      <div className="space-y-1">
        <h3 className={H3}>Failures</h3>
        <p className="text-muted">
          {failures.failed === 0
            ? `No failed cases among ${count(failures.total, 'record')}.`
            : `${count(failures.failed, 'record')} of ${failures.total} failed (${(failures.failureRate * 100).toFixed(0)}%)` +
              (failureKinds.length
                ? `: ${failureKinds.map(([k, n]) => `${n} ${fieldLabel(k).toLowerCase()}`).join(', ')}.`
                : '.')}
        </p>
      </div>

      {/* Case-level review (doc §4.6) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h3 className={H3}>Case review</h3>
          <Field label="Sort by" className="w-44">
            <Select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
              {SORT_KEYS.map((k) => (
                <option key={k} value={k}>
                  {fieldLabel(k)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="max-h-72 overflow-auto">
          <Table aria-label="Case review">
            <THead>
              <tr>
                <Th>Case</Th>
                <Th>Model</Th>
                <Th numeric>
                  <Term id="dice" variant="short" />
                </Th>
                <Th numeric>
                  <Term id="hd95" variant="short" />
                </Th>
                <Th numeric>
                  <Term id="auroc" variant="short" />
                </Th>
                <Th numeric>
                  <Term id="inference-time" variant="short" />
                </Th>
              </tr>
            </THead>
            <tbody>
              {reviewRows.slice(0, 100).map((r) => (
                <Tr key={r.recordId}>
                  <Td className="max-w-[10rem] truncate" title={r.caseId}>
                    {r.caseId}
                  </Td>
                  <Td className="max-w-[10rem] truncate" title={r.model}>
                    {r.model}
                  </Td>
                  <Td numeric>{r.dice === undefined ? 'n/a' : fmt(r.dice)}</Td>
                  <Td numeric>{r.hd95Mm === undefined ? 'n/a' : fmt(r.hd95Mm, 2)}</Td>
                  <Td numeric>{r.auroc === undefined ? 'n/a' : fmt(r.auroc)}</Td>
                  <Td numeric>{fmt(r.inferMs, 0)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
        {reviewRows.length > 100 && (
          <p className="text-caption text-subtle">Showing the first 100 of {count(reviewRows.length, 'row')}.</p>
        )}
      </div>

      {/* Plots (doc §5): volume agreement, runtime distribution, subgroup forest */}
      <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
        {ba && (
          <figure className="min-w-0 space-y-1">
            <figcaption className="text-body-sm font-medium text-fg">
              Volume agreement (Bland-Altman): bias {fmt(ba.bias, volume.unit === 'mL' ? 2 : 0)} {volume.unit}, r ={' '}
              {fmt(corr, 2)}
            </figcaption>
            <Scatter
              points={ba.points.map((p) => ({ x: p.mean, y: p.diff }))}
              xLabel={`Mean of model and reference (${volume.unit})`}
              yLabel={`Model minus reference (${volume.unit})`}
              refLines={[
                { y: ba.bias, color: 2, label: 'Bias' },
                { y: ba.loaLow, color: 'ref', dash: true, label: '95% limits of agreement' },
                { y: ba.loaHigh, color: 'ref', dash: true },
              ]}
            />
          </figure>
        )}
        {runtimeBins.length > 0 && (
          <figure className="min-w-0 space-y-1">
            <figcaption className="text-body-sm font-medium text-fg">Inference time</figcaption>
            <BarChart bars={runtimeBins.map((b) => ({ label: `${Math.round(b.x0)} ms`, value: b.count }))} />
          </figure>
        )}
        {subgroups && forestRows.length > 0 && (
          <figure className="min-w-0 space-y-1">
            <figcaption className="text-body-sm font-medium text-fg">Dice by {fieldLabel(subKey)} (95% CI)</figcaption>
            <ForestPlot rows={forestRows} />
          </figure>
        )}
      </div>

      <LabelInsights records={records} />

      {/* Network audit from this session's resource timings (doc §4.10). */}
      <p className={netAudit.uploadedExternally ? 'text-body-sm text-danger' : 'text-body-sm text-muted'}>
        Network this session: {count(netAudit.total, 'request')},{' '}
        {netAudit.external.length === 0 ? 'none external' : `${netAudit.external.length} external`}.{' '}
        {netAudit.uploadedExternally ? 'An external upload was detected.' : 'No images or results were uploaded.'}
        {netAudit.externalHosts.length > 0 ? ` External hosts: ${netAudit.externalHosts.slice(0, 5).join(', ')}.` : ''}
      </p>
    </section>
  );
}
