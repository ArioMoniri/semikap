import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes } from 'react';
import { Check, CircleAlert, Info, X } from 'lucide-react';
import { useAppStore, type AppError } from '../../lib/state/store';
import { cn } from '../../lib/ui/cn';
import { closeNewestNotice, useNotices, type ToastItem, type ToastOptions } from '../../lib/ui/notice-store';
import { mergeProblems, shortenMiddle, timesLabel } from '../../lib/ui/notices';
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
export function Toaster({ view }: { view?: string }) {
  const toasts = useNotices((s) => s.toasts);
  const fresh = useNotices((s) => s.fresh);
  const held = useNotices((s) => s.held);

  useEffect(() => {
    const { setFresh } = useNotices.getState();
    const now = useAppStore.getState().errors;
    if (now.length > 0) setFresh(now[now.length - 1]!);
    return useAppStore.subscribe((s, prev) => {
      if (s.errors === prev.errors) return;
      const last = s.errors[s.errors.length - 1];
      const shown = useNotices.getState().fresh;
      // pushError appends a new entry; anything else only removes.
      if (last && !prev.errors.includes(last)) setFresh(last);
      else if (shown && !s.errors.includes(shown)) setFresh(null);
    });
  }, []);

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
      if (closeNewestNotice()) e.preventDefault();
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
}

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

const MESSAGE = 'flex h-full min-w-0 shrink items-stretch border-l border-line text-fg';
const TEXT = 'flex min-w-0 items-center gap-1.5 pl-2.5 pr-2 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0';

function ErrorMessage({ error, count }: { error: AppError; count: number }) {
  const times = timesLabel(count);
  // The pointer may be on the line when it goes: do not leave the clock held.
  useEffect(() => () => useNotices.getState().setHeld(false), []);
  return (
    <div role="alert" aria-label="Errors" data-notice="error" className={cn(MESSAGE, 'bg-danger/10')} {...hold}>
      <span className={TEXT}>
        <CircleAlert aria-hidden="true" className="text-danger" />
        <span className="shrink-0 font-semibold">Error</span>
        <span className="min-w-0 truncate" title={error.message}>
          {shortenMiddle(error.message)}
        </span>
        {times && <span className="shrink-0 text-muted">{times}</span>}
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
        onClick={() => {
          // Every copy of this message goes; other problems stay in the list.
          useAppStore.setState((s) => ({ errors: s.errors.filter((e) => e.message !== error.message) }));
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
    <div data-notice="message" className={cn(MESSAGE, 'bg-raised')} {...hold}>
      <span className={TEXT}>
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
      <SlotButton aria-label="Dismiss" onClick={dismiss}>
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
  const count = fresh ? (mergeProblems(errors).find((p) => p.message === fresh.message)?.count ?? 1) : 0;

  // What was said stays in the page for a moment only.
  useEffect(() => {
    if (!announcement) return;
    const t = window.setTimeout(() => useNotices.getState().announce(''), 5000);
    return () => window.clearTimeout(t);
  }, [announcement]);

  return (
    <>
      {fresh && <ErrorMessage error={fresh} count={count} />}
      <div role="status" className="flex h-full min-w-0 shrink items-stretch">
        {!fresh && newest && <ToastMessage key={newest.id} item={newest} />}
        <span className="sr-only">{announcement}</span>
      </div>
    </>
  );
}
