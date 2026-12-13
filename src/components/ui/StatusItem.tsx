import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

/**
 * The shorter forms of a link's label, for a narrow bar: `short` first, then
 * `icon` alone. The accessible name stays the whole label.
 */
export interface Compact {
  short: string;
  icon: ReactNode;
}

/** The dot, the gap after it and the icon of {@link StatusDot}, in px (h-1.5, gap-1.5, h-3.5). */
const DOT_AND_GAP = 12;
const ICON = 14;
let canvas: HTMLCanvasElement | null = null;
/** The width of `text` in `el`'s font, measured off the page (no second copy of the label in it). */
function textWidth(el: Element, text: string): number {
  canvas ??= document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return 0;
  const s = getComputedStyle(el);
  ctx.font = s.font || `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
  return ctx.measureText(text).width;
}

/**
 * Which form of the label fits (0 whole, 1 short, 2 icon). The link's own
 * width does not depend on the form shown: its flex basis is the whole
 * label's width and its smallest width the icon's, so the bar decides how
 * much room it gets and this only picks what to draw in it (no loop).
 */
function useFit(label: string, compact: Compact | undefined) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [level, setLevel] = useState(0);
  const [size, setSize] = useState<{ basis: number; min: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !compact) return;
    const s = getComputedStyle(el);
    const pad = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight);
    let whole = 0;
    let short = 0;
    const look = () => {
      const room = el.clientWidth - pad + 0.5;
      setLevel(whole <= room ? 0 : short <= room ? 1 : 2);
    };
    const measure = () => {
      whole = DOT_AND_GAP + textWidth(el, label);
      short = DOT_AND_GAP + textWidth(el, compact.short);
      setSize({ basis: Math.ceil(whole + pad + 1), min: Math.ceil(DOT_AND_GAP + ICON + pad) });
      look();
    };
    measure();
    // The app's font may arrive after the first measure.
    let live = true;
    void document.fonts?.ready.then(() => live && measure());
    if (typeof ResizeObserver === 'undefined') return () => void (live = false);
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => {
      live = false;
      watch.disconnect();
    };
  }, [label, compact]);
  return { ref, level, size };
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
  compact,
}: Common & { href: string; onClick?: () => void; compact?: Compact }) {
  const flash = useFlash(label, flashOnAppear, say);
  const { ref, level, size } = useFit(label, compact);
  const forms = compact ? [label, compact.short, null] : [label];
  const shown = forms[level] ?? null;
  return (
    <a
      ref={ref}
      href={href}
      data-notice={id}
      data-status-item={id}
      data-flash={flash}
      title={help}
      // The visible form may be shorter; the name is the whole label (it contains each shorter form).
      aria-label={compact ? label : undefined}
      onClick={onClick}
      className={cn(ITEM, compact && 'shrink-[500] overflow-hidden')}
      style={compact && size ? { flexBasis: size.basis, minWidth: size.min } : undefined}
    >
      <StatusDot status={status}>
        {compact && <span className={cn('flex shrink-0 [&_svg]:h-3.5 [&_svg]:w-3.5', level < 2 && 'hidden')}>{compact.icon}</span>}
        {shown}
      </StatusDot>
    </a>
  );
}
