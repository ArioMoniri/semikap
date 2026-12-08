/**
 * A saved comparison's Subgroups tab: the comparison's two models within each
 * group, with the same paired test and verdict rules as the comparison, on the
 * group's shared cases. Exploratory: groups are not corrected for testing
 * many of them. The rest of Analysis is behind "More analysis".
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { subgroupPairs } from '../../lib/benchmark/subgroup-pairs';
import { SUBGROUP_KEYS, type SubgroupKey } from '../../lib/benchmark/subgroup';
import { metricInfo, signed } from '../../lib/benchmark/verdict';
import { fieldLabel } from '../../lib/ui/format';
import { CollapsibleSection } from '../ui/Collapsible';
import { EmptyState } from '../ui/EmptyState';
import { Field, Select } from '../ui/Input';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { VerdictChip } from '../ui/VerdictChip';
import { useComparisonAnswer, type PairedComparison } from '../usePairedComparison';

const H2 = 'text-title font-semibold text-fg';

export function SubgroupsTab({ paired, more }: { paired: PairedComparison; more: ReactNode }) {
  const titleId = useId();
  const [groupBy, setGroupBy] = useState<SubgroupKey>('modality');
  const answer = useComparisonAnswer(paired, true);
  const { records, meta, alpha, adjust, margin } = paired;
  const pair = answer?.pair;
  const names = answer?.names;
  const rows = useMemo(
    () =>
      pair && names
        ? subgroupPairs(records, groupBy, {
            pair,
            metric: meta,
            alpha,
            adjust,
            margin,
            nameOf: (id) => (id === pair.a ? names.a : names.b),
          })
        : [],
    [records, groupBy, pair, names, meta, alpha, adjust, margin],
  );
  const info = metricInfo(meta.key, meta.label, meta.higherIsBetter);
  const d = info.range ? Math.max(3, info.decimals) : info.decimals;
  const value = (v: number) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  return (
    <>
      <section aria-labelledby={titleId} className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="space-y-1">
            <h2 id={titleId} className={H2}>
              Subgroups
            </h2>
            <p className="text-body text-muted">
              Exploratory: each group is tested on its own, with no correction for testing many groups.
            </p>
          </div>
          <Field label="Group by" className="w-44">
            <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as SubgroupKey)}>
              {SUBGROUP_KEYS.map((k) => (
                <option key={k} value={k}>
                  {fieldLabel(k)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {!pair || !names ? (
          <EmptyState compact title="No pair to compare in subgroups">
            Subgroups compare the comparison&apos;s two models, which needs a verdict on the Summary.
          </EmptyState>
        ) : rows.length === 0 ? (
          <p className="text-body text-muted">These results have no cases both models scored.</p>
        ) : (
          <Table aria-label={`${names.a} against ${names.b} by ${fieldLabel(groupBy).toLowerCase()}`}>
            <THead>
              <tr>
                <Th>{fieldLabel(groupBy)}</Th>
                <Th numeric>Shared cases</Th>
                <Th numeric>{names.a}</Th>
                <Th numeric>{names.b}</Th>
                <Th numeric>Difference</Th>
                <Th numeric>95% CI</Th>
                <Th>Verdict</Th>
              </tr>
            </THead>
            <tbody>
              {rows.map((r) => {
                const e = r.verdict?.evidence;
                const chip = r.verdict?.chip ?? 'too-few';
                const judged = chip !== 'too-few' && e && Number.isFinite(e.ciLow);
                return (
                  <Tr key={r.key} data-group={r.key}>
                    <Td>{r.key === 'unknown' ? 'Not recorded' : r.key}</Td>
                    <Td numeric>{r.n}</Td>
                    <Td numeric>{value(e?.meanA ?? NaN)}</Td>
                    <Td numeric>{value(e?.meanB ?? NaN)}</Td>
                    <Td numeric>{e && Number.isFinite(e.meanDiff) ? signed(e.meanDiff, d) : '—'}</Td>
                    <Td numeric>{judged ? `${signed(e.ciLow, d)} to ${signed(e.ciHigh, d)}` : '—'}</Td>
                    <Td>
                      <VerdictChip chip={chip} />
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {pair && names && rows.length > 0 && (
          <p className="text-caption text-subtle">
            Difference is {names.a} − {names.b} on {info.plain}, by the same paired test as the verdict.
          </p>
        )}
      </section>
      <CollapsibleSection title="More analysis">{more}</CollapsibleSection>
    </>
  );
}
