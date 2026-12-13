import { useEffect, useMemo, useState } from 'react';
import { CircleAlert, HardDriveDownload } from 'lucide-react';
import { useAppStore } from '../../lib/state/store';
import { useOfflineAvailability } from '../../lib/offline/useOfflineAvailability';
import { settingAnchorId } from '../../lib/ui/commands';
import { useNotices } from '../../lib/ui/notice-store';
import { mergeProblems, offlineUseItem, plainError, problemText, problemsLabel, safeText, timesLabel, type Problem } from '../../lib/ui/notices';
import { StorageItem } from '../StorageNotice';
import { UpdateItem } from '../UpdatePrompt';
import { Button } from '../ui/Button';
import { StatusItem, StatusLink, type Compact } from '../ui/StatusItem';
import { StatusDot } from '../ui/Tag';
import { useOnline } from '../../lib/ui/useOnline';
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
      <p className="select-text whitespace-pre-wrap break-words text-body-sm text-fg">
        {/* As written, with bidirectional controls made visible (L1). */}
        <bdi>{safeText(problem.message)}</bdi>
      </p>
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
  // The store keeps the latest 10 different problems; the count is of all of them (M5).
  const earlier = useAppStore((s) => s.errorsEarlier);
  const problems = useMemo(() => mergeProblems(errors), [errors]);
  if (problems.length === 0) return null;
  const label = problemsLabel(problems.length + earlier);
  const dismiss = (message: string) => {
    // The last one shown takes the earlier ones it stood for with it.
    if (problems.length === 1) useAppStore.getState().clearErrors();
    else useAppStore.setState((s) => ({ errors: s.errors.filter((e) => plainError(e.message) !== message) }));
  };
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
          {earlier > 0 && <p className="mt-2 text-body-sm text-muted">and {earlier} earlier</p>}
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
const offlineIcon = <HardDriveDownload aria-hidden="true" />;
const compacts = new Map<string, Compact>();
/** One object per short label, so the link measures its forms only when they change. */
function compact(short: string): Compact {
  let c = compacts.get(short);
  if (!c) compacts.set(short, (c = { short, icon: offlineIcon }));
  return c;
}

function OfflineItem() {
  const [state, refresh] = useOfflineAvailability();
  const saving = useNotices((s) => s.offlineSaving);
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
  const item = offlineUseItem(state, saving);
  if (!item) return null;
  return (
    <StatusLink
      id="offline"
      label={item.label}
      status={item.ready ? 'success' : 'neutral'}
      help={item.help}
      // "saving 42%" changes with each file: say only where it ends up.
      say={saving === null ? item.label : undefined}
      href="#/settings/storage"
      // In a narrow bar it gives way first: "Saving 42%", then its icon alone (N4).
      compact={compact(item.short)}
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
      data-status-text=""
      title={hint}
      className="flex min-w-0 shrink items-center border-r border-line bg-raised px-2.5 text-caption text-fg"
    >
      <span className="truncate">{hint}</span>
    </span>
  );
}

/** No network: said in the status bar whatever else is shown, since nothing else says it (L4). */
function NetworkItem() {
  const online = useOnline();
  if (online) return null;
  return (
    <span data-status-text="" title="This computer is offline. Nothing is uploaded either way." className="flex h-full shrink-0 items-center border-l border-line px-2.5">
      <StatusDot status="neutral">Offline</StatusDot>
    </span>
  );
}


/**
 * Every notice the app has, in the status bar (issue #138): the message line,
 * then problems, a waiting update, blocked storage and offline use. Nothing
 * here is laid over the page; a dialog opens only when an item is pressed.
 */
export function StatusNotices() {
  // No wrapper: each is an item of the bar itself, so the bar decides what gives way first (H2).
  return (
    <>
      <NoticeSlot />
      <ProblemsItem />
      <UpdateItem />
      <StorageItem />
      <NetworkItem />
      <OfflineItem />
    </>
  );
}
