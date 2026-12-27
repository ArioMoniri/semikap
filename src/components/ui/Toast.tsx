import { memo, forwardRef, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes } from 'react';
import { Check, CircleAlert, Info, X } from 'lucide-react';
import { useAppStore, type AppError } from '../../lib/state/store';
import { cn } from '../../lib/ui/cn';
import { closeNewestNotice, useNotices, type ToastItem, type ToastOptions } from '../../lib/ui/notice-store';
import { errorAnnouncer, isOutOfDateError, mergeProblems, plainError, safeText, shortenMiddle, timesLabel } from '../../lib/ui/notices';
import { Button } from './Button';
import { StatusPopover } from './StatusPopover';

/** Announce something that finished (spec 5.9), with an optional action such as Undo. Errors go through pushError. */
// eslint-disable-next-line react-refresh/only-export-components
export function toast(message: string, tone: ToastItem['tone'] = 'neutral', opts: ToastOptions = {}): void {
  useNotices.getState().pushToast(message, tone, opts);
}

/** How long the newest error is spelled out in the status bar before it is only one of the "N problems". */
const ERROR_SHOWN_MS = 8000;

function ToastTimer({ item, held }: { item: ToastItem; held: boolean }) {
  useEffect(() => {
    if (held) return;
    const t = window.setTimeout(() => useNotices.getState().dismissToast(item.id), item.durationMs ?? 5000);
    return () => window.clearTimeout(t);
  }, [item.id, item.durationMs, held]);
  return null;
}

/**
 * The part of the notices that is not on screen (issue #138). Nothing floats
 * over the page any more: messages and errors are shown in the status bar by
 * {@link NoticeSlot}. This keeps their clocks (a message closes after 5 s or
 * its own time, an error is spelled out for 8 s; both wait while the pointer
 * or the focus is on them), picks up each new error from the app store,
 * folds the error line when the user goes to another workspace, and lets Esc
 * close the newest one.
 */
// Memoised: the shell's own renders need not render it (#240).
export const Toaster = memo(function Toaster({ view }: { view?: string }) {
  const toasts = useNotices((s) => s.toasts);
  const fresh = useNotices((s) => s.fresh);
  const held = useNotices((s) => s.held);

  useEffect(() => {
    const { setFresh } = useNotices.getState();
    // The alert speaks at most once every 2 s; a burst is summed up ("4 more problems", M5).
    const announce = errorAnnouncer((spoken) => useNotices.setState({ spoken }));
    const arrived = (e: AppError) => {
      setFresh(e);
      // A part of the app could not be loaded: this tab runs a version whose files are gone (M2).
      if (isOutOfDateError(e.message)) useNotices.setState({ outOfDate: true });
      announce(`Error: ${safeText(plainError(e.message))}`);
    };
    const now = useAppStore.getState().errors;
    if (now.length > 0) arrived(now[now.length - 1]!);
    return useAppStore.subscribe((s, prev) => {
      if (s.errors === prev.errors) return;
      const last = s.errors[s.errors.length - 1];
      const shown = useNotices.getState().fresh;
      // pushError appends a new entry (a repeat too); anything else only removes.
      if (last && !prev.errors.includes(last)) arrived(last);
      else if (shown && !s.errors.includes(shown)) setFresh(null);
    });
  }, []);

  // A line that is gone says nothing more; the next one starts quiet unless it is said at once.
  useEffect(() => {
    if (!fresh) useNotices.setState({ spoken: '' });
  }, [fresh]);

  // Another workspace: the error belongs to the one left, so its line folds into "N problems" (F-08).
  const seenView = useRef(view);
  useEffect(() => {
    if (view === seenView.current) return;
    seenView.current = view;
    useNotices.getState().setFresh(null);
  }, [view]);

  useEffect(() => {
    if (!fresh || held) return;
    const t = window.setTimeout(() => useNotices.getState().setFresh(null), ERROR_SHOWN_MS);
    return () => window.clearTimeout(t);
  }, [fresh, held]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // A dialog, sheet, menu or list that is open owns Esc.
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      const fromLine = focusInErrorLine();
      if (closeNewestNotice()) {
        e.preventDefault();
        if (fromLine) focusAfterErrorLine();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      {toasts.map((t) => (
        <ToastTimer key={t.id} item={t} held={held} />
      ))}
    </>
  );
});

const SEGMENT =
  'flex h-full shrink-0 items-center border-l border-line px-2 font-medium text-fg hover:bg-hover focus-visible:-outline-offset-2 [&_svg]:h-3.5 [&_svg]:w-3.5';

const SlotButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function SlotButton(
  { className, ...props },
  ref
) {
  return <button ref={ref} type="button" className={cn(SEGMENT, className)} {...props} />;
});

/** Is the element's text cut short by its box? Checked again when the window changes size. */
function useCut(text: string) {
  const ref = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const look = () => {
      const el = ref.current;
      if (el) setCut(el.scrollWidth > el.clientWidth + 1);
    };
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [text]);
  return [ref, cut] as const;
}

/** The pointer or the focus on a message holds its clock. */
const hold = {
  onMouseEnter: () => useNotices.getState().setHeld(true),
  onMouseLeave: () => useNotices.getState().setHeld(false),
  onFocus: () => useNotices.getState().setHeld(true),
  onBlur: () => useNotices.getState().setHeld(false),
};

/**
 * A message line in the bar is a grid whose text column is
 * `minmax(0, max-content)`: its smallest width is its fixed parts (the icon,
 * the word "Error", its buttons), so only the text gives way, cut with "…".
 * It never overlaps its neighbours, and its buttons are never cut (H2).
 */
const MESSAGE = 'grid h-full grid-flow-col auto-cols-auto items-stretch border-l border-line text-fg';
const TEXT = 'flex items-center whitespace-nowrap [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0';

/** Is keyboard focus on the error line (its Details or Dismiss button)? */
function focusInErrorLine(): boolean {
  return !!document.activeElement?.closest('[data-notice="error"]');
}

/**
 * The line has gone with focus on it: move focus to the "N problems" item, or
 * to the page when there is no problem left (M6), as "Dismiss all" does.
 */
function focusAfterErrorLine(): void {
  requestAnimationFrame(() => {
    const target =
      document.querySelector<HTMLElement>('[data-status-item="problems"]') ??
      document.querySelector<HTMLElement>('main[data-view]:not([hidden])');
    target?.focus({ preventScroll: true });
  });
}

function ErrorMessage({ error, count }: { error: AppError; count: number }) {
  const times = timesLabel(count);
  const spoken = useNotices((s) => s.spoken);
  // What came from a file is shown as written: bidirectional controls are made visible (L1).
  const text = safeText(plainError(error.message));
  // The pointer may be on the line when it goes: do not leave the clock held.
  useEffect(() => () => useNotices.getState().setHeld(false), []);
  return (
    <div
      role="alert"
      aria-label="Errors"
      data-notice="error"
      className={cn(MESSAGE, 'grid-cols-[auto_minmax(0,max-content)_auto] bg-danger/10')}
      {...hold}
    >
      {/* The visible line is not read out each time it changes: the alert says `spoken`, at most once every 2 s (M5). */}
      <span aria-hidden="true" data-status-text="" className={cn(TEXT, 'gap-1.5 pl-2.5')}>
        <CircleAlert className="text-danger" />
        <span className="font-semibold">Error</span>
      </span>
      <span aria-hidden="true" data-status-text="" className={cn(TEXT, 'min-w-0 overflow-hidden')}>
        <span className="min-w-0 truncate pl-1.5" title={text}>
          <bdi>{shortenMiddle(text)}</bdi>
        </span>
      </span>
      <span aria-hidden="true" className={cn(TEXT, 'pr-2 text-muted', times && 'pl-1.5')}>
        {times}
      </span>
      <span data-spoken="" className="sr-only">
        {spoken}
      </span>
      <SlotButton
        onClick={() => {
          // The list has the whole text; the line here has done its job.
          useNotices.getState().setFresh(null);
          useNotices.getState().openPopover('problems');
        }}
      >
        Details
      </SlotButton>
      <SlotButton
        aria-label="Dismiss error"
        title="Dismiss"
        onClick={() => {
          const fromLine = focusInErrorLine();
          // Every copy of this message goes; other problems stay in the list (and with none left, the earlier ones go too).
          const rest = useAppStore.getState().errors.filter((e) => plainError(e.message) !== plainError(error.message));
          if (rest.length === 0) useAppStore.getState().clearErrors();
          else useAppStore.setState({ errors: rest });
          if (fromLine) focusAfterErrorLine();
        }}
      >
        <X aria-hidden="true" />
      </SlotButton>
    </div>
  );
}

function ToastMessage({ item }: { item: ToastItem }) {
  const [ref, cut] = useCut(item.message);
  const more = useRef<HTMLButtonElement>(null);
  const open = useNotices((s) => s.popover === 'message');
  const dismiss = () => useNotices.getState().dismissToast(item.id);
  const run = () => {
    dismiss();
    item.action!.run();
  };
  // The message is leaving: release its clock and close its full text.
  useEffect(
    () => () => {
      const s = useNotices.getState();
      s.setHeld(false);
      if (s.popover === 'message') s.closePopover();
    },
    []
  );
  return (
    <div data-notice="message" className={cn(MESSAGE, 'grid-cols-[minmax(0,max-content)] bg-raised')} {...hold}>
      <span data-status-text="" className={cn(TEXT, 'min-w-0 gap-1.5 overflow-hidden pl-2.5 pr-2')}>
        {item.tone === 'success' ? <Check aria-hidden="true" className="text-success" /> : <Info aria-hidden="true" className="text-muted" />}
        <span ref={ref} className="min-w-0 truncate" title={cut ? item.message : undefined}>
          {item.message}
        </span>
      </span>
      {(cut || open) && (
        <SlotButton
          ref={more}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            const s = useNotices.getState();
            if (open) s.closePopover();
            else s.openPopover('message');
          }}
        >
          Show all
        </SlotButton>
      )}
      {item.action && <SlotButton onClick={run}>{item.action.label}</SlotButton>}
      <SlotButton aria-label="Dismiss" title="Dismiss" onClick={dismiss}>
        <X aria-hidden="true" />
      </SlotButton>
      {open && (
        <StatusPopover anchor={() => more.current} title="Message" onClose={() => useNotices.getState().closePopover()}>
          <p className="whitespace-pre-wrap break-words">{item.message}</p>
          <div className="mt-3 flex gap-2">
            {item.action && (
              <Button size="xs" variant="primary" onClick={run}>
                {item.action.label}
              </Button>
            )}
            <Button size="xs" variant={item.action ? 'ghost' : 'secondary'} onClick={dismiss}>
              Dismiss
            </Button>
          </div>
        </StatusPopover>
      )}
    </div>
  );
}

/**
 * Where messages and the newest error are shown: one line in the status bar,
 * left of the status items (issue #138, pattern P2). It never lies on the
 * viewer or on a control; a long text is cut with "…" and the whole of it is
 * one press away ("Show all", or "Details" for an error).
 *
 * The polite live region is this element and is always there, so a screen
 * reader hears a message that arrives; an error is the page's one `alert`.
 */
export function NoticeSlot() {
  const toasts = useNotices((s) => s.toasts);
  const fresh = useNotices((s) => s.fresh);
  const announcement = useNotices((s) => s.announcement);
  const errors = useAppStore((s) => s.errors);
  const newest = toasts[toasts.length - 1];
  const count = fresh ? (mergeProblems(errors).find((p) => p.message === plainError(fresh.message))?.count ?? 1) : 0;

  // What was said stays in the page for a moment only.
  useEffect(() => {
    if (!announcement) return;
    const t = window.setTimeout(() => useNotices.getState().announce(''), 5000);
    return () => window.clearTimeout(t);
  }, [announcement]);

  return (
    <>
      {fresh && <ErrorMessage error={fresh} count={count} />}
      <div role="status" className="flex h-full shrink items-stretch">
        {!fresh && newest && <ToastMessage key={newest.id} item={newest} />}
        <span className="sr-only">{announcement}</span>
      </div>
    </>
  );
}
