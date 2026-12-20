/**
 * Evaluate's front page (`#/evaluate`): the profile's saved comparisons, one
 * row each, newest first, with the verdict at the default settings. Before
 * the first one, the empty state (UX spec §8) offers a new comparison or the
 * two example models, and says so when the Leaderboard already has results.
 */

import { useEffect, useId, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { COMPARISON_TYPE_LABELS, type Comparison } from '../../lib/benchmark/comparisons';
import { IMAGE_EXAMPLE, IMAGE_EXAMPLE_NOTE } from '../../lib/benchmark/image-example';
import { boundResults, pairedAtDefaults } from '../../lib/benchmark/comparison-verdict';
import { frozenCheck, frozenNote } from '../../lib/benchmark/freeze';
import { recordModelKey } from '../../lib/eval/compare-records';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { count, relativeTime } from '../../lib/ui/format';
import { comparisonPath } from '../../lib/ui/evaluate-route';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { PageHeader } from '../ui/Panel';
import { Table, THead, Th, Td, Tr } from '../ui/Table';
import { VerdictChip } from '../ui/VerdictChip';

/** The kind of comparison the stored results would make, for "Save them as a comparison". */
function kindOfResults(records: readonly BenchmarkRecord[]): string | null {
  if (records.some((r) => r.task === 'segmentation')) return 'segmentation';
  if (records.some((r) => r.task === 'classification' && r.classificationCases?.length)) return 'classification';
  if (records.some((r) => r.task === 'embedding')) return 'foundation';
  return null;
}

export function ComparisonsList({
  list,
  loaded,
  records,
  recordsRead = true,
  onNew,
  onExample,
  onOpenLeaderboard,
  onSaveResults,
}: {
  list: readonly Comparison[];
  loaded: boolean;
  records: readonly BenchmarkRecord[];
  /** The stored results have been read (until then a frozen comparison is not checked against them). */
  recordsRead?: boolean;
  onNew(): void;
  onExample(): void;
  onOpenLeaderboard(): void;
  /** Start a comparison from results already stored, of this kind. */
  onSaveResults(kind: string): void;
}) {
  const titleId = useId();
  // The verdict at the default settings, or a frozen comparison's, per row (agent work-ups have none here).
  const chips = useMemo(() => {
    const out = new Map<string, { answer: ReturnType<typeof pairedAtDefaults>; changed: boolean }>();
    for (const c of list) {
      const bound = boundResults(c, records);
      out.set(c.id, { answer: pairedAtDefaults(bound.records, c.frozen?.settings), changed: bound.changed });
    }
    return out;
  }, [list, records]);
  // Each frozen comparison against its freeze: results changed, or computed differently now.
  const [frozenNotes, setFrozenNotes] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!recordsRead) return;
    let live = true;
    void Promise.all(
      list.flatMap((c) =>
        c.frozen ? [frozenCheck(c.frozen, records, boundResults(c, records).records).then((x) => [c.id, frozenNote(x)] as const)] : []
      )
    ).then((rows) => {
      if (live) setFrozenNotes(new Map(rows.flatMap(([id, note]) => (note ? [[id, note] as const] : []))));
    });
    return () => {
      live = false;
    };
  }, [list, records, recordsRead]);
  const storedModels = useMemo(() => new Set(records.map(recordModelKey)).size, [records]);
  const kind = kindOfResults(records);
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
        <>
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
          {storedModels >= 2 && (
            <div className="mx-auto flex max-w-[64ch] flex-wrap items-center justify-center gap-x-3 gap-y-1 text-body text-muted">
              <span>You have results for {count(storedModels, 'model')} in the Leaderboard.</span>
              <Button variant="ghost" size="xs" onClick={onOpenLeaderboard}>
                Open Leaderboard
              </Button>
              {kind && (
                <Button variant="ghost" size="xs" onClick={() => onSaveResults(kind)}>
                  Save them as a comparison
                </Button>
              )}
            </div>
          )}
        </>
      ) : (
        <Table aria-label="Saved comparisons" className="table-fixed">
          <THead>
            <tr>
              <Th className="w-[34%] xl:w-[28%]">Name</Th>
              <Th className="w-[160px]">Verdict</Th>
              <Th>Models</Th>
              <Th numeric className="w-[72px]">
                Cases
              </Th>
              <Th className="hidden w-[130px] xl:table-cell">Type</Th>
              <Th className="hidden w-[110px] xl:table-cell">Updated</Th>
            </tr>
          </THead>
          <tbody>
            {list.map((c) => {
              const row = chips.get(c.id);
              const models = c.models.map((m) => m.name).join(' vs ');
              return (
                <Tr key={c.id}>
                  <Td>
                    <a
                      href={`#/evaluate/${comparisonPath(c.id)}`}
                      className="block truncate font-medium text-fg underline-offset-2 hover:text-accent hover:underline"
                      title={c.name}
                    >
                      {c.name}
                    </a>
                    {c.example === IMAGE_EXAMPLE && (
                      <span className="block truncate text-caption text-muted" data-testid="list-example" title={IMAGE_EXAMPLE_NOTE}>
                        Example: reference made by the app, not drawn by a person
                      </span>
                    )}
                    {c.frozen && (
                      <span className="text-caption text-muted" data-testid="list-frozen">
                        Frozen
                        {frozenNotes.get(c.id) && <span className="text-warning"> · {frozenNotes.get(c.id)}</span>}
                      </span>
                    )}
                  </Td>
                  <Td>
                    {row?.changed ? (
                      <span className="text-body-sm text-warning" title="These results changed since the comparison was saved.">
                        Results changed
                      </span>
                    ) : row?.answer ? (
                      <VerdictChip chip={row.answer.verdict.chip} />
                    ) : (
                      <span className="text-subtle">—</span>
                    )}
                  </Td>
                  <Td className="truncate text-muted" title={models}>
                    {models}
                  </Td>
                  <Td numeric>{c.cases}</Td>
                  <Td className="hidden truncate text-muted xl:table-cell">{COMPARISON_TYPE_LABELS[c.type]}</Td>
                  <Td className="hidden whitespace-nowrap text-muted xl:table-cell" title={new Date(c.updatedAt).toLocaleString()}>
                    {relativeTime(c.updatedAt, now)}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
