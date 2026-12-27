import { useEffect, useId, useState } from 'react';
import { ChevronRight, CircleAlert, X } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { Button } from '../ui/Button';
import { InlineMessage } from '../ui/Panel';
import type { SlideProblem } from './slide-problem';

/** A number for each problem shown, so a new problem gets a new message element. */
const problemKeys = new WeakMap<SlideProblem, number>();
let lastKey = 0;
function keyOf(problem: SlideProblem): number {
  let key = problemKeys.get(problem);
  if (key === undefined) problemKeys.set(problem, (key = ++lastKey));
  return key;
}

/**
 * A slide or example that could not be opened, said under the control that
 * was used: the same inline message Radiology's panels use, with the sentence
 * once, the file name once (a long one cut in the middle, whole in its
 * tooltip), the loader's explanation behind a disclosure, and a 24 px dismiss
 * button. The icon keeps it apart from helper text in forced colours. The
 * name is text in a <bdi>, so whatever direction its letters have, the
 * sentence around it reads in order (slideProblem has already replaced
 * direction controls); each new problem is a new element.
 */
export function PathologyError({ problem, onDismiss }: { problem: SlideProblem; onDismiss(): void }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  // A new problem starts closed.
  useEffect(() => setOpen(false), [problem]);
  const cut = problem.name !== null && problem.shownName !== problem.name;

  return (
    <div className="flex items-start gap-1.5" data-testid="pathology-error">
      <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5] text-danger" />
      <div className="min-w-0 flex-1 space-y-1">
        <InlineMessage key={keyOf(problem)} tone="danger">
          {problem.before}
          {problem.name !== null && (
            <bdi title={cut ? problem.name : undefined} className="font-medium">
              {open ? problem.name : problem.shownName}
            </bdi>
          )}
          {problem.after}
        </InlineMessage>
        {(problem.detail || cut) && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={problem.detail ? detailId : undefined}
            onClick={() => setOpen((o) => !o)}
            className="-ml-0.5 flex min-h-6 items-center gap-1 rounded-sm text-caption text-muted hover:text-fg"
          >
            <ChevronRight
              aria-hidden
              className={cn('h-3.5 w-3.5 shrink-0 stroke-[1.5] transition-transform', open && 'rotate-90')}
            />
            {problem.detail ? problem.detailLabel : 'Whole file name'}
          </button>
        )}
        {open && problem.detail && (
          <p id={detailId} className="whitespace-pre-wrap break-words text-caption text-muted">
            {problem.detail}
          </p>
        )}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="Dismiss" title="Dismiss" onClick={onDismiss} className="-mr-1 -mt-0.5">
        <X />
      </Button>
    </div>
  );
}
