/**
 * Which results files count (issue #87): a dialog listing each import, run or
 * dataset with what it holds, one checkbox each. The Leaderboard opens it from
 * "Counting results from …"; files are paired only when more than one is
 * chosen, which the dialog says. New comparison step 2 picks one file from the
 * same list (lib/benchmark/result-sets.ts) and labels it the same way.
 */

import { useId, useRef, useState } from 'react';
import type { ResultSet } from '../../lib/benchmark/result-sets';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Checkbox } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Tag } from '../ui/Tag';

const TASK_LABELS: Record<string, string> = {
  segmentation: 'Segmentation',
  classification: 'Classification',
  embedding: 'Encoder',
  'world-model': 'World model',
  vlm: 'Vision-language',
};

/** "24 cases · 2 models · Segmentation". */
function detail(s: ResultSet): string {
  return [count(s.cases, 'case'), count(s.models, 'model'), ...s.tasks.map((t) => TASK_LABELS[t] ?? t)].join(' · ');
}

export function ResultFilesChooser({
  sets,
  chosen,
  defaults,
  onChoose,
  onClose,
}: {
  /** Every file, newest first. */
  sets: readonly ResultSet[];
  chosen: readonly string[];
  /** What is counted before any choice (marked "Default"). */
  defaults: readonly string[];
  onChoose(keys: string[]): void;
  onClose(): void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(chosen));
  const [issue, setIssue] = useState<string | null>(null);
  const first = useRef<HTMLDivElement>(null);
  const descId = useId();
  // Two files of the same task are paired by case id: said only when it happens.
  const pairs = sets.some((s) => s.tasks.some((t) => sets.some((o) => o !== s && picked.has(o.key) && picked.has(s.key) && o.tasks.includes(t))));

  function apply() {
    if (picked.size === 0) {
      setIssue('Choose at least one file.');
      return;
    }
    onChoose(sets.filter((s) => picked.has(s.key)).map((s) => s.key));
  }

  return (
    <Dialog
      title="Results to count"
      description="The Leaderboard, its verdict and its exports use only the files chosen here."
      onClose={onClose}
      initialFocus={() => first.current?.querySelector('input')}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={apply}>
            Count {count(picked.size, 'file')}
          </Button>
        </>
      }
    >
      <fieldset className="space-y-1.5" aria-describedby={descId}>
        <legend className="sr-only">Results files</legend>
        {sets.map((s, i) => {
          const on = picked.has(s.key);
          return (
            <div
              key={s.key}
              ref={i === 0 ? first : undefined}
              className={on ? 'rounded-sm border border-accent bg-raised px-2.5 py-2' : 'rounded-sm border border-line-control bg-raised px-2.5 py-2'}
            >
              <Checkbox
                checked={on}
                onChange={(e) => {
                  setIssue(null);
                  setPicked((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(s.key);
                    else next.delete(s.key);
                    return next;
                  });
                }}
                label={
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <span className="break-all font-medium">{s.label}</span>
                    {defaults.includes(s.key) && <Tag>Default</Tag>}
                  </span>
                }
              />
              <p className="ml-6 text-body-sm text-muted">{detail(s)}</p>
            </div>
          );
        })}
      </fieldset>
      <p id={descId} className="text-body-sm text-muted">
        {pairs
          ? 'Results from the chosen files are paired by case id. Where a model has a result in two files, the newer one counts.'
          : 'The default is the newest file with two or more models. Results from two files are paired only if you choose both.'}
      </p>
      {issue && <InlineMessage tone="danger">{issue}</InlineMessage>}
    </Dialog>
  );
}
