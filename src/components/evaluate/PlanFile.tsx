/**
 * Saving an analysis plan as a file and loading one (#258). The file is the
 * plan as a draft (`src/lib/plan/plan-file.ts`). A loaded file is checked
 * strictly; the plan is then shown in short lines, with what the lock still
 * needs, before it is used. A loaded plan is a draft: it is locked here,
 * with its data, like any other.
 */
import { useState } from 'react';
import { FileDown } from 'lucide-react';
import { formWords } from '../../lib/plan/form-words';
import { PLAN_FILE_NAME, planFileText, planSummary, readPlanFileBytes, type PlanFileRead } from '../../lib/plan/plan-file';
import type { AnalysisPlan } from '../../lib/plan/plan';
import { downloadText } from '../../lib/ui/download';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/Dialog';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';

export function SavePlanFile({ plan }: { plan: AnalysisPlan }) {
  const [problems, setProblems] = useState<string[]>([]);
  return (
    <div className="space-y-1">
      <Button
        onClick={() => {
          const r = planFileText(plan);
          if (!r.ok) return setProblems(r.problems);
          setProblems([]);
          downloadText(PLAN_FILE_NAME, r.text, 'application/json');
        }}
      >
        <FileDown /> Save plan file
      </Button>
      {problems.length > 0 && (
        <InlineMessage tone="danger" role="alert">
          The plan file was not saved. {problems.join(' ')}
        </InlineMessage>
      )}
    </div>
  );
}

/** The loaded plan in short lines, with what the lock still needs. */
function Summary({ read }: { read: Extract<PlanFileRead, { ok: true }> }) {
  const todo = formWords(read.plan, read.beforeLock);
  return (
    <div className="space-y-3" data-testid="plan-file-summary">
      <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]">
        {planSummary(read.plan).map((w) => (
          <div key={w.label} className="contents" data-field={w.label}>
            <dt className="text-muted">{w.label}</dt>
            <dd className="break-words text-fg">{w.text}</dd>
          </div>
        ))}
      </dl>
      {read.clearedLock && (
        <p className="text-body-sm text-muted" data-testid="plan-file-cleared">
          The file came from a locked plan. Its lock fields are cleared: it loads as a draft, and the lock here records them again.
        </p>
      )}
      {todo.length > 0 ? (
        <div className="space-y-1 text-body-sm" data-testid="plan-file-todo">
          <p className="text-muted">Still needed before the lock:</p>
          <ul className="list-disc space-y-0.5 pl-5 text-muted">
            {todo.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-body-sm text-muted">Nothing in the plan is missing. The lock also needs the data.</p>
      )}
    </div>
  );
}

/**
 * "Load a plan file": strict reading, the summary, then `onPlan` with the
 * draft. `replaces` says the draft on screen is replaced.
 */
export function LoadPlanFile({ onPlan, replaces = false }: { onPlan(plan: AnalysisPlan): void; replaces?: boolean }) {
  const [read, setRead] = useState<PlanFileRead | null>(null);
  async function pick(files: File[]) {
    const f = files[0];
    if (!f) return;
    setRead(readPlanFileBytes(new Uint8Array(await f.arrayBuffer())));
  }
  return (
    <div className="space-y-1">
      <FilePicker label="Plan file" hideLabel inputLabel="Load a plan file" buttonLabel="Load a plan file…" accept=".json,application/json" chosen={null} onFiles={(f) => void pick(f)} testId="plan-file-input" />
      {read && !read.ok && (
        <InlineMessage tone="danger" role="alert">
          <span className="block">This plan file was not loaded:</span>
          <ul className="list-disc pl-5" data-testid="plan-file-problems">
            {read.problems.slice(0, 12).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {read.problems.length > 12 && <span className="block">And {read.problems.length - 12} more.</span>}
        </InlineMessage>
      )}
      {read?.ok && (
        <ConfirmDialog
          title="Use this plan?"
          description={replaces ? 'It replaces the draft on screen. It is a draft: you check it and lock it here.' : 'It starts a draft. You check it and lock it here.'}
          confirmLabel="Use this plan"
          confirmVariant="primary"
          questionId="load-plan-file"
          onClose={() => setRead(null)}
          onConfirm={() => {
            onPlan(read.plan);
            setRead(null);
          }}
        >
          <Summary read={read} />
        </ConfirmDialog>
      )}
    </div>
  );
}
