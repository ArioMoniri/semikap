import { useId, useRef, type ReactNode } from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { summarizeOptions, type OptionSetting } from '../../lib/ui/options-summary';
import { useRememberedOpen } from './useRememberedOpen';
import { Button } from './Button';
import { Tag } from './Tag';

/**
 * Level 2 options row (UX spec §5): collapsed to one line that states the
 * current settings, with a "Defaults" or "Changed" tag and, when changed, a
 * Reset button. The controls (`children`) render only while it is open. The
 * open state is remembered per panel (`id`) and per profile.
 */
export function OptionsSummary({
  id,
  settings,
  onReset,
  title = 'Options',
  stateLabel,
  children,
  className,
}: {
  /** Stable panel id for the remembered open state, e.g. "leaderboard.paired". */
  id: string;
  settings: readonly OptionSetting[];
  onReset(): void;
  title?: string;
  /** Replaces the word "Changed" in the tag when the state needs its own name, e.g. "Out of date". */
  stateLabel?: string;
  children: ReactNode;
  className?: string;
}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const open = useRememberedOpen(id, profileId);
  const contentId = useId();
  const stateId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const { summary, changed, isDefault } = summarizeOptions(settings);

  function reset() {
    onReset();
    // Reset disappears once everything is at its default: keep focus in the row.
    toggleRef.current?.focus();
  }

  return (
    <div className={cn('rounded-sm border border-line', className)}>
      <div className="flex min-h-8 items-center gap-2 px-2">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open.value}
          aria-controls={contentId}
          aria-describedby={stateId}
          onClick={() => open.set(!open.value)}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-body-sm"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'h-3.5 w-3.5 shrink-0 stroke-[1.5] text-subtle transition-transform',
              open.value && 'rotate-90'
            )}
          />
          <span className="shrink-0 font-medium text-fg">{title}</span>
          <span className="min-w-0 truncate text-muted" title={summary}>
            {summary}
          </span>
        </button>
        <Tag
          id={stateId}
          title={isDefault ? 'Every setting is at its default.' : `Changed: ${changed.join(', ')}`}
        >
          {isDefault ? 'Defaults' : (stateLabel ?? 'Changed')}
        </Tag>
        {!isDefault && (
          <Button
            variant="ghost"
            size="xs"
            onClick={reset}
            aria-label={`Reset ${title.toLowerCase()} to defaults`}
          >
            <RotateCcw /> Reset
          </Button>
        )}
      </div>
      <div id={contentId} hidden={!open.value} className="border-t border-line p-2">
        {open.value && children}
      </div>
    </div>
  );
}

