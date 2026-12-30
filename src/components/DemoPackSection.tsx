import { useEffect, useRef, type MutableRefObject, type ReactNode } from 'react';
import { Check, Download } from 'lucide-react';
import { useOfflineAvailability } from '../lib/offline/useOfflineAvailability';
import { loadDemoPlan, startDemo, stopDemo, useDemoPack } from '../lib/offline/useDemoPack';
import { DEMO_READY, DEMO_STOPPED, demoHelper, demoReady, demoRemaining, demoSummary, itemStatusText, type DemoItem } from '../lib/offline/demo-pack';
import { useNotices } from '../lib/ui/notice-store';
import { useOnline } from '../lib/ui/useOnline';
import { cn } from '../lib/ui/cn';
import { Button } from './ui/Button';
import { InlineMessage } from './ui/Panel';
import { Progress } from './ui/Progress';

/**
 * "Save everything for a demo" (issue #142), in Settings › Storage › Offline
 * use and under the examples' "Manage downloads": one button that saves the
 * viewer, the model runtime and every example, one list with a bar per item,
 * Cancel, and "Try again" on an item that could not be saved. Both places
 * show the same run (lib/offline/useDemoPack.ts).
 *
 * In Settings, `beside` ("Make available offline") shares the start
 * button's row, `besideHelp` is its description (for screen readers), and
 * `sharedLine` is the one short line both buttons show, given what the demo
 * still downloads; the demo's full sentence is then its description only.
 * So the row adds no block of its own (Settings › This computer fits one
 * screen). "Manage downloads" shows the full sentence.
 */
export function DemoPackSection({
  disabled = false,
  className,
  beside,
  besideHelp,
  sharedLine,
}: {
  disabled?: boolean;
  className?: string;
  beside?: ReactNode;
  besideHelp?: ReactNode;
  sharedLine?: (demoLeft: number) => string;
}) {
  const [availability] = useOfflineAvailability();
  const { items, desktop, running, outcome, warning } = useDemoPack();
  // "Make available offline" is running (its own bar): this waits for it.
  const otherSaving = useNotices((s) => s.offlineSaving !== null) && !running;
  const online = useOnline();

  // Read again whenever the offline check has a new answer (a download finished elsewhere, say).
  useEffect(() => {
    if (availability.kind === 'ready' || availability.kind === 'desktop') void loadDemoPlan();
  }, [availability]);

  // The start button and Cancel replace each other: focus follows the one that comes.
  const startRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const endRef = useRef<HTMLParagraphElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  /** Cancel has focus (it goes when the run ends, and focus with it, so it is given on). */
  const cancelFocused = useRef(false);
  useEffect(() => {
    if (running ? !hadFocus.current : !hadFocus.current && !cancelFocused.current) return;
    hadFocus.current = false;
    cancelFocused.current = false;
    // After a run where something failed, the first "Try again" is the next thing to press.
    const retry = useDemoPack.getState().outcome === 'partial' ? rootRef.current?.querySelector<HTMLElement>('[data-demo-retry]') : null;
    (running ? cancelRef.current : (retry ?? startRef.current ?? endRef.current))?.focus();
  }, [running]);

  const loaded = (availability.kind === 'ready' || availability.kind === 'desktop') && !!items;
  if (!loaded && !beside && !besideHelp) return null;

  const ready = loaded && demoReady(items) && !running;
  const showList = loaded && (running || (outcome !== null && !ready));
  const summary = loaded && !running && outcome === 'partial' ? demoSummary(items) : null;
  // The demo's own button and lines, when it is neither saved nor saving.
  const offer = loaded && !ready && !running;

  // `beside` ("Make available offline") keeps one place in the tree whatever the demo's state:
  // while the demo list loads, and when it arrives, it is the same element, so its focus stays.
  // (It used to move into a new row when the list arrived, a moment after the page showed: a
  // keyboard user's focus fell to the page, and Stop never got it, #190 review.)
  return (
    <div
      ref={rootRef}
      className={cn('space-y-2', loaded && className)}
      data-testid={loaded ? 'demo-pack' : undefined}
    >
      {(beside || besideHelp || offer) && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-2">
            {beside}
            {offer && (
              <Button
                ref={startRef}
                onClick={() => {
                  hadFocus.current = document.activeElement === startRef.current;
                  void startDemo();
                }}
                disabled={disabled || otherSaving || !online}
                aria-describedby="demo-pack-help"
              >
                <Download />
                Save everything for a demo
              </Button>
            )}
          </div>
          {besideHelp}
          {offer &&
            (sharedLine && online ? (
              <>
                <p className="text-body-sm text-muted" data-testid="offline-sizes">
                  {sharedLine(demoRemaining(items))}
                </p>
                <span id="demo-pack-help" className="sr-only">
                  {demoHelper({ items, desktop })}
                </span>
              </>
            ) : (
              <p id="demo-pack-help" className="text-body-sm text-muted">
                {online ? demoHelper({ items, desktop }) : 'Needs a network connection.'}
              </p>
            ))}
        </div>
      )}
      {ready ? (
        // Said when a run has just ended, not each time the page shows it.
        <p ref={endRef} tabIndex={-1} role={outcome === 'ready' ? 'status' : undefined} className="flex items-center gap-1.5 text-body text-fg outline-none" data-testid="demo-status">
          <Check className="size-4 shrink-0 text-success" aria-hidden="true" />
          {DEMO_READY}
        </p>
      ) : loaded && running ? (
        <div className="flex items-center justify-between gap-2">
          <p role="status" className="text-body-sm text-muted" data-testid="demo-status">
            Saving everything for a demo…
          </p>
          <Button
            ref={cancelRef}
            size="sm"
            className="shrink-0"
            onFocus={() => (cancelFocused.current = true)}
            onBlur={() => (cancelFocused.current = false)}
            onClick={stopDemo}
          >
            Cancel
          </Button>
        </div>
      ) : null}
      {showList && items && <DemoList items={items} running={running} online={online} hadFocus={hadFocus} />}
      {loaded && !running && outcome === 'stopped' && !ready && (
        <p role="status" className="text-body-sm text-muted">
          {DEMO_STOPPED}
        </p>
      )}
      {summary && <InlineMessage tone="danger">{summary}</InlineMessage>}
      {loaded && warning && running && (
        <InlineMessage tone="warning" role="status">
          {warning}
        </InlineMessage>
      )}
    </div>
  );
}

/** One row per item: its name, where it is, a bar while it saves, "Try again" when it failed. */
function DemoList({
  items,
  running,
  online,
  hadFocus,
}: {
  items: DemoItem[];
  running: boolean;
  online: boolean;
  /** Set when the button pressed had focus: it is disabled while the item saves, so focus goes on afterwards. */
  hadFocus: MutableRefObject<boolean>;
}) {
  return (
    <ul aria-label="Saving for a demo" className="divide-y divide-line rounded-sm border border-line" data-testid="demo-list">
      {items.map((item) => {
        const pct = item.total > 0 ? Math.round((Math.min(item.done, item.total) / item.total) * 100) : 100;
        const id = `demo-item-${item.id}`;
        return (
          <li key={item.id} data-testid="demo-item" data-item={item.id} data-state={item.state} className="space-y-1 px-2.5 py-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span id={id} className="min-w-0 break-words text-body-sm text-fg">
                {item.label}
              </span>
              {item.state !== 'failed' && (
                <span
                  className={cn('shrink-0 text-caption tabular-nums', item.state === 'saved' ? 'text-subtle' : 'text-muted')}
                  data-testid="demo-item-status"
                >
                  {itemStatusText(item)}
                </span>
              )}
            </div>
            {item.state === 'saving' && (
              <Progress value={pct} aria-labelledby={id} aria-valuetext={`${pct} %, ${itemStatusText(item)}`} />
            )}
            {item.state === 'failed' && (
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-caption text-danger" data-testid="demo-item-status">
                  {itemStatusText(item)}
                </span>
                <Button
                  size="sm"
                  className="shrink-0"
                  disabled={running || !online}
                  id={`${id}-retry`}
                  data-demo-retry=""
                  aria-labelledby={`${id}-retry ${id}`}
                  onClick={(e) => {
                    hadFocus.current = document.activeElement === e.currentTarget;
                    void startDemo([item.id]);
                  }}
                >
                  Try again
                </Button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
