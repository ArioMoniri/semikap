import { useEffect, useMemo, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { useOfflineAvailability } from '../../lib/offline/useOfflineAvailability';
import { settingAnchorId } from '../../lib/ui/commands';
import { useNotices } from '../../lib/ui/notice-store';
import { mergeProblems, offlineUseItem, problemText, problemsLabel, timesLabel, type Problem } from '../../lib/ui/notices';
import { StorageItem } from '../StorageNotice';
import { UpdateItem } from '../UpdatePrompt';
import { Button } from '../ui/Button';
import { StatusItem, StatusLink } from '../ui/StatusItem';
import { NoticeSlot } from '../ui/Toast';

function ProblemRow({ problem, onDismiss }: { problem: Problem; onDismiss(): void }) {
  const [copied, setCopied] = useState(false);
  const times = timesLabel(problem.count);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(problemText(problem));
      setCopied(true);
      useNotices.getState().announce('Copied.');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the text stays selectable */
    }
  };
  return (
    <li className="space-y-1.5 border-t border-line py-2.5 first:border-t-0 first:pt-1 last:pb-0">
      <div className="flex items-center gap-1.5 text-caption">
        <CircleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-danger" />
        <span className="font-semibold text-fg">Error</span>
        {times && <span className="text-muted">{times}</span>}
      </div>
      <p className="select-text whitespace-pre-wrap break-words text-body-sm text-fg">{problem.message}</p>
      {problem.stack && (
        <details className="text-body-sm">
          <summary className="cursor-pointer select-none text-muted hover:text-fg">Technical details</summary>
          <pre className="mt-1 max-h-32 select-text overflow-auto whitespace-pre-wrap break-all rounded-sm bg-panel p-1.5 font-mono text-caption text-muted">
            {problem.stack}
          </pre>
        </details>
      )}
      <div className="flex gap-1.5">
        <Button size="xs" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button size="xs" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </li>
  );
}

/**
 * "3 problems": every error since the last dismissal, identical ones merged
 * with a count. It stays until each is dismissed; nothing here is on a clock.
 */
function ProblemsItem() {
  const errors = useAppStore((s) => s.errors);
  const problems = useMemo(() => mergeProblems(errors), [errors]);
  if (problems.length === 0) return null;
  const label = problemsLabel(problems.length);
  const dismiss = (message: string) => useAppStore.setState((s) => ({ errors: s.errors.filter((e) => e.message !== message) }));
  return (
    <StatusItem id="problems" label={label} status="danger" help="Show what went wrong" flashOnAppear title="Problems">
      {(close) => (
        <>
          <ul aria-label="Problems" className="min-h-0 overflow-y-auto" style={{ flexShrink: 1 }}>
            {problems.map((p) => (
              <ProblemRow
                key={p.message}
                problem={p}
                onDismiss={() => {
                  // The last one takes the item with it: focus must not be left on nothing.
                  if (problems.length === 1) leaveStatusItem();
                  dismiss(p.message);
                }}
              />
            ))}
          </ul>
          <div className="mt-3 flex justify-between gap-2 border-t border-line pt-2.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                leaveStatusItem();
                useAppStore.getState().clearErrors();
              }}
            >
              Dismiss all
            </Button>
            <Button size="xs" variant="ghost" onClick={close}>
              Close
            </Button>
          </div>
        </>
      )}
    </StatusItem>
  );
}

/** Before an item removes itself: put focus on the page it belongs to. */
function leaveStatusItem(): void {
  document.querySelector<HTMLElement>('main[data-view]:not([hidden])')?.focus({ preventScroll: true });
}

/** Focus a Settings row once the page shows it, and mark it for 2 s as the palette does. */
function focusSetting(selector: string, frames = 90): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (el && el.getClientRects().length > 0) {
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    el.dataset.highlight = 'true';
    window.setTimeout(() => delete el.dataset.highlight, 2000);
    return;
  }
  if (frames > 0) requestAnimationFrame(() => focusSetting(selector, frames - 1));
}

/**
 * What works without a connection, from the check Settings › Storage makes
 * (B-04). It goes there: that is where the rest is saved.
 */
function OfflineItem() {
  const [state, refresh] = useOfflineAvailability();
  useEffect(() => {
    // Going offline or coming back, and returning to the tab, are when this matters.
    const again = () => void refresh();
    const seen = () => {
      if (document.visibilityState === 'visible') again();
    };
    // A first visit: the service worker may take control after the first check gave up waiting.
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    window.addEventListener('online', again);
    window.addEventListener('offline', again);
    document.addEventListener('visibilitychange', seen);
    sw?.addEventListener('controllerchange', again);
    return () => {
      window.removeEventListener('online', again);
      window.removeEventListener('offline', again);
      document.removeEventListener('visibilitychange', seen);
      sw?.removeEventListener('controllerchange', again);
    };
  }, [refresh]);
  const item = offlineUseItem(state);
  if (!item) return null;
  return (
    <StatusLink
      id="offline"
      label={item.label}
      status={item.ready ? 'success' : 'neutral'}
      help={item.help}
      say={item.label}
      href="#/settings/storage"
      onClick={() => requestAnimationFrame(() => focusSetting(`#${settingAnchorId('offline')}`))}
    />
  );
}

/**
 * A rail item's keyboard shortcut, while the pointer or keyboard focus is on
 * it: at the left end of the status bar, under the rail, in place of the
 * "where models run" fact. Beside the rail it lay on the side panel's first
 * rows (F-23); here it covers nothing being read and no control: it takes
 * its own room in the bar, and the plain facts at the right give way.
 */
export function RailHint({ hint }: { hint: string }) {
  return (
    <span
      role="tooltip"
      data-rail-hint=""
      className="flex shrink-0 items-center whitespace-nowrap border-r border-line bg-raised px-2.5 text-caption text-fg"
    >
      {hint}
    </span>
  );
}

/**
 * Every notice the app has, in the status bar (issue #138): the message line,
 * then problems, a waiting update, blocked storage and offline use. Nothing
 * here is laid over the page; a dialog opens only when an item is pressed.
 */
export function StatusNotices() {
  return (
    <div className="flex h-full min-w-0 items-stretch">
      <NoticeSlot />
      <ProblemsItem />
      <UpdateItem />
      <StorageItem />
      <OfflineItem />
    </div>
  );
}
