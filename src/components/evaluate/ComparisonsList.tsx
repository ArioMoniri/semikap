/**
 * Evaluate's front page (`#/evaluate`): the profile's saved comparisons, one
 * row each, newest first, with the verdict at the default settings. Before
 * the first one, the empty state (UX spec §8) offers a new comparison or the
 * two example models.
 */

import { useId, useMemo } from 'react';
import { Plus } from 'lucide-react';
import { COMPARISON_TYPE_LABELS, comparisonRecords, type Comparison } from '../../lib/benchmark/comparisons';
import { defaultAnswer } from '../../lib/benchmark/comparison-verdict';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { relativeTime } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { PageHeader } from '../ui/Panel';
import { Table, THead, Th, Td, Tr } from '../ui/Table';
import { VerdictChip } from '../ui/VerdictChip';

export function ComparisonsList({
  list,
  loaded,
  records,
  onNew,
  onExample,
}: {
  list: readonly Comparison[];
  loaded: boolean;
  records: readonly BenchmarkRecord[];
  onNew(): void;
  onExample(): void;
}) {
  const titleId = useId();
  // The verdict at the default settings, per row (agent work-ups have none here).
  const chips = useMemo(() => {
    const out = new Map<string, ReturnType<typeof defaultAnswer>>();
    for (const c of list) out.set(c.id, defaultAnswer(comparisonRecords(c, records)));
    return out;
  }, [list, records]);
  const now = Date.now();

  return (
    <div role="region" aria-labelledby={titleId} className="mx-auto max-w-[1280px] space-y-4 px-6 py-5">
      <PageHeader
        title="Comparisons"
        titleId={titleId}
        description="Models scored on the same cases, saved with their results. Open one to see its verdict and statistics."
        actions={
          list.length > 0 && (
            <Button variant="primary" onClick={onNew}>
              <Plus /> New comparison
            </Button>
          )
        }
      />
      {!loaded ? (
        <p className="text-body text-muted" role="status">
          Reading your comparisons…
        </p>
      ) : list.length === 0 ? (
        <EmptyState
          title="Your comparisons will appear here"
          actions={
            <Button variant="primary" onClick={onNew}>
              Compare two models
            </Button>
          }
          example={{ label: 'Use the two example models', onLoad: onExample }}
        >
          Choose what to compare, bring in the cases and pick the models. The example works offline.
        </EmptyState>
      ) : (
        <Table>
          <THead>
            <tr>
              <Th>Name</Th>
              <Th>Type</Th>
              <Th>Models</Th>
              <Th numeric>Cases</Th>
              <Th>Updated</Th>
              <Th>Verdict</Th>
            </tr>
          </THead>
          <tbody>
            {list.map((c) => {
              const answer = chips.get(c.id);
              return (
                <Tr key={c.id}>
                  <Td className="max-w-[320px]">
                    <a
                      href={`#/evaluate/${c.id}`}
                      className="block truncate font-medium text-fg underline-offset-2 hover:text-accent hover:underline"
                    >
                      {c.name}
                    </a>
                  </Td>
                  <Td className="text-muted">{COMPARISON_TYPE_LABELS[c.type]}</Td>
                  <Td className="max-w-[320px] truncate text-muted" title={c.models.map((m) => m.name).join(', ')}>
                    {c.models.map((m) => m.name).join(' vs ')}
                  </Td>
                  <Td numeric>{c.cases}</Td>
                  <Td className="whitespace-nowrap text-muted" title={new Date(c.updatedAt).toLocaleString()}>
                    {relativeTime(c.updatedAt, now)}
                  </Td>
                  <Td>{answer ? <VerdictChip chip={answer.verdict.chip} /> : <span className="text-subtle">—</span>}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
