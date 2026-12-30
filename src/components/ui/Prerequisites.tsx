import { useId, type ReactNode } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import {
  prerequisiteStatus,
  summarizePrerequisites,
  type Prerequisite,
} from '../../lib/ui/prerequisites';

export interface PrerequisiteItem extends Prerequisite {
  /** One link or button that does the step ("Open Radiology"). Shown while the item is to do. */
  action?: ReactNode;
}

/**
 * Prerequisite checklist (UX spec §5, rule 3): one short list of what is
 * missing, each with its status in words and an optional action, in place
 * of several disabled buttons. Hidden once everything is done, unless
 * `keepWhenReady`. `children` (the region's one primary action) follow the list.
 */
export function Prerequisites({
  title,
  items,
  children,
  keepWhenReady,
  className,
}: {
  /** Says what the list unlocks ("Before you can score"). */
  title: ReactNode;
  items: readonly PrerequisiteItem[];
  children?: ReactNode;
  keepWhenReady?: boolean;
  className?: string;
}) {
  const id = useId();
  const s = summarizePrerequisites(items);
  const show = !s.ready || keepWhenReady;
  return (
    <div className={cn('space-y-2', className)}>
      {/* Always mounted, so ticking an item off (or the last one) is announced. */}
      <span role="status" aria-live="polite" className="sr-only">
        {s.ready ? 'Everything is ready.' : s.progress}
      </span>
      {show && (
        <div className="space-y-1">
          <p id={id} className="text-body-sm text-muted">
            {title} <span className="text-subtle tabular-nums">({s.progress})</span>
          </p>
          <ul aria-labelledby={id} className="space-y-1">
            {items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
                {item.done ? (
                  <CheckCircle2
                    aria-hidden
                    className="h-4 w-4 shrink-0 stroke-[1.5] text-success"
                  />
                ) : (
                  <Circle aria-hidden className="h-4 w-4 shrink-0 stroke-[1.5] text-subtle" />
                )}
                <span className={item.done ? 'text-muted' : 'text-fg'}>{item.label}</span>
                <span className="text-caption text-subtle">{prerequisiteStatus(item.done)}</span>
                {!item.done && item.action}
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </div>
  );
}

/** An in-app link for a checklist item: a hash route such as `#/review/radiology/run`. */
export function PrerequisiteLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="inline-flex min-h-6 items-center rounded-sm text-body-sm text-accent underline-offset-2 hover:underline focus-visible:underline"
    >
      {children}
    </a>
  );
}
