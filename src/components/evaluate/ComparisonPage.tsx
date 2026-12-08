/**
 * One saved comparison (`#/evaluate/<id>`): its name, what it compares and
 * the existing results view bound to its own results: the Leaderboard's
 * answer, runs and statistics for scored records, the trace scoring for
 * agent work-ups. Rename and delete are here; the full comparison page
 * (UX spec §3.3, compare-results mockup) follows.
 */

import { useId, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { COMPARISON_TYPE_LABELS, MAX_NAME, type Comparison } from '../../lib/benchmark/comparisons';
import { boundResults } from '../../lib/benchmark/comparison-verdict';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Input } from '../ui/Input';
import { InlineMessage, PageHeader } from '../ui/Panel';
import { ConfirmDialog } from '../ui/Dialog';
import { TraceEvalPanel } from '../TraceEvalPanel';

function Shell({ titleId, children }: { titleId: string; children: ReactNode }) {
  return (
    <div role="region" aria-labelledby={titleId} className="mx-auto max-w-[1280px] space-y-4 px-6 py-5">
      {children}
    </div>
  );
}

function BackLink({ onBack }: { onBack(): void }) {
  return (
    <Button variant="ghost" size="xs" className="-ml-2" onClick={onBack}>
      <ArrowLeft /> Comparisons
    </Button>
  );
}

export function ComparisonPage({
  id,
  records,
  onBack,
  renderResults,
}: {
  id: string;
  records: readonly BenchmarkRecord[];
  /** Back to the list (also after a delete). */
  onBack(): void;
  /** The Leaderboard's results view for the given records. */
  renderResults(records: BenchmarkRecord[]): ReactNode;
}) {
  const titleId = useId();
  const comparison = useComparisonStore((s) => s.list.find((c) => c.id === id));
  const loaded = useComparisonStore((s) => s.loaded);

  if (!comparison) {
    return (
      <Shell titleId={titleId}>
        <BackLink onBack={onBack} />
        <PageHeader title="Comparison" titleId={titleId} />
        {loaded ? (
          <EmptyState
            title="This comparison is not in this profile"
            actions={
              <Button variant="primary" onClick={onBack}>
                Show comparisons
              </Button>
            }
          >
            It may have been deleted, or saved in another profile.
          </EmptyState>
        ) : (
          <p className="text-body text-muted" role="status">
            Reading the comparison…
          </p>
        )}
      </Shell>
    );
  }
  return <Loaded key={comparison.id} comparison={comparison} records={records} onBack={onBack} renderResults={renderResults} titleId={titleId} />;
}

function Loaded({
  comparison: c,
  records,
  onBack,
  renderResults,
  titleId,
}: {
  comparison: Comparison;
  records: readonly BenchmarkRecord[];
  onBack(): void;
  renderResults(records: BenchmarkRecord[]): ReactNode;
  titleId: string;
}) {
  const rename = useComparisonStore((s) => s.rename);
  const remove = useComparisonStore((s) => s.remove);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bound = boundResults(c, records);

  const traceBinding = useMemo(
    () => (c.results.store === 'traces' ? { files: c.results.traceFiles, models: c.models.map((m) => m.id) } : undefined),
    [c]
  );

  async function saveName() {
    if (editing === null) return;
    try {
      await rename(c.id, editing);
      setEditing(null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const description = [
    COMPARISON_TYPE_LABELS[c.type],
    // The models, unless the name already says them.
    c.name === c.models.map((m) => m.name).join(' vs ') ? null : c.models.map((m) => m.name).join(' vs '),
    count(c.cases, 'case'),
    c.dataset,
    `saved ${new Date(c.createdAt).toLocaleDateString()}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Shell titleId={titleId}>
      <BackLink onBack={onBack} />
      {editing !== null ? (
        <form
          className="flex flex-wrap items-center gap-2 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void saveName();
          }}
        >
          <h1 id={titleId} className="sr-only">
            {c.name}
          </h1>
          <Input
            autoFocus
            aria-label="Comparison name"
            value={editing}
            maxLength={MAX_NAME}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(null);
            }}
            className="w-[360px]"
          />
          <Button type="submit" variant="primary">
            Save name
          </Button>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
        </form>
      ) : (
        <PageHeader
          title={c.name}
          titleId={titleId}
          description={description}
          actions={
            <>
              <Button onClick={() => setEditing(c.name)}>Rename</Button>
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Delete
              </Button>
            </>
          }
        />
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {confirming && (
        <ConfirmDialog
          title="Delete this comparison?"
          description="Its results stay in the Leaderboard."
          confirmLabel="Delete comparison"
          cancelLabel="Keep it"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            void remove(c.id).then(onBack);
          }}
        />
      )}
      {bound.changed && (
        <InlineMessage tone="warning">
          These results changed since the comparison was saved. Some of its scores were removed or replaced.
        </InlineMessage>
      )}
      {c.results.store === 'traces' ? (
        <section className="rounded-sm border border-line bg-panel p-3" aria-label="Trace scores">
          <TraceEvalPanel key={`traces-${c.id}`} bound={traceBinding} />
        </section>
      ) : bound.records.length === 0 ? (
        <EmptyState
          title="This comparison's results were cleared"
          actions={
            <Button variant="primary" onClick={() => setConfirming(true)}>
              Delete comparison
            </Button>
          }
        >
          Its scores were removed from this profile. Delete it, or set up a new comparison.
        </EmptyState>
      ) : (
        // Every bound result: the results view counts the newest per model and
        // case (as bound.records does) and says how many repeated ones it left out.
        renderResults(bound.all)
      )}
    </Shell>
  );
}
