import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNotices, type PopoverId } from '../../lib/ui/notice-store';
import { cn } from '../../lib/ui/cn';
import { StatusPopover } from './StatusPopover';
import { StatusDot, type Status } from './Tag';

/** A 2 s highlight when the label appears (if asked) or changes; the change is said once, politely. */
function useFlash(label: string, onAppear: boolean, say: string | undefined): boolean {
  const [shown, setShown] = useState(label);
  const [flash, setFlash] = useState(onAppear);
  if (shown !== label) {
    setShown(label);
    setFlash(true);
  }
  useEffect(() => {
    if (!flash) return;
    if (say) useNotices.getState().announce(say);
    const t = window.setTimeout(() => setFlash(false), 2000);
    return () => window.clearTimeout(t);
  }, [flash, label, say]);
  return flash;
}

const ITEM =
  'flex h-full shrink-0 items-center whitespace-nowrap border-l border-line px-2.5 text-caption text-muted no-underline transition-colors ' +
  'hover:bg-hover hover:text-fg focus-visible:-outline-offset-2 data-[flash=true]:bg-accent-soft data-[flash=true]:text-fg ' +
  'forced-colors:data-[flash=true]:outline forced-colors:data-[flash=true]:outline-1 forced-colors:data-[flash=true]:-outline-offset-2';

interface Common {
  /** Names the item for tests and for the layout rule (`data-notice`). */
  id: string;
  /** At most 24 characters. The dot's colour repeats what the words say. */
  label: string;
  status: Status;
  /** One sentence, as a tooltip. */
  help?: string;
  /** Highlight (and say) the item when it first shows, not only when its label changes. */
  flashOnAppear?: boolean;
  /** What the polite live region says for the change; nothing when omitted. */
  say?: string;
}

/**
 * A status-bar item that opens a small dialog above itself (issue #138,
 * pattern P1): a 24px button with a status dot and a short label. Nothing is
 * laid over the page until the user presses it.
 */
export function StatusItem({
  id,
  label,
  status,
  help,
  flashOnAppear = false,
  say,
  title,
  titleTooltip,
  children,
}: Common & {
  id: PopoverId;
  /** The dialog's heading. */
  title: string;
  titleTooltip?: string | undefined;
  /** The dialog's content; `close` also gives focus back to the item. */
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const open = useNotices((s) => s.popover === id);
  const flash = useFlash(label, flashOnAppear, say);
  // The item is leaving (its state ended): its dialog goes with it.
  useEffect(
    () => () => {
      const s = useNotices.getState();
      if (s.popover === id) s.closePopover();
    },
    [id]
  );
  const close = () => {
    useNotices.getState().closePopover();
    ref.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        data-notice={id}
        data-status-item={id}
        data-flash={flash}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={open ? undefined : help}
        onClick={() => {
          const s = useNotices.getState();
          if (open) s.closePopover();
          else s.openPopover(id);
        }}
        className={cn(ITEM, open && 'bg-hover text-fg')}
      >
        <StatusDot status={status}>{label}</StatusDot>
      </button>
      {open && (
        <StatusPopover
          anchor={() => ref.current}
          title={title}
          titleTooltip={titleTooltip}
          onClose={() => useNotices.getState().closePopover()}
        >
          {children(close)}
        </StatusPopover>
      )}
    </>
  );
}

/** A status-bar item that goes somewhere instead of opening a dialog. */
export function StatusLink({
  id,
  label,
  status,
  help,
  flashOnAppear = false,
  say,
  href,
  onClick,
}: Common & { href: string; onClick?: () => void }) {
  const flash = useFlash(label, flashOnAppear, say);
  return (
    <a href={href} data-notice={id} data-status-item={id} data-flash={flash} title={help} onClick={onClick} className={ITEM}>
      <StatusDot status={status}>{label}</StatusDot>
    </a>
  );
}
