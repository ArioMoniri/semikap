import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { DOCS_BASE, directionText, term, termLabel, type TermId } from '../../lib/ui/glossary';
import { termOpenReducer } from '../../lib/ui/term-open';
import { cn } from '../../lib/ui/cn';
import { ExternalLink } from '../ExternalLink';

const POPOVER_WIDTH = 288;
const GAP = 4;
const MARGIN = 8;

/**
 * A term with a dotted underline that explains itself (UX spec 9.1.6). The
 * popover opens on hover and on keyboard focus; a click pins it open or
 * closes it (see termOpenReducer). Esc and blur close it. Its text comes from the glossary and is the
 * button's accessible description even while closed.
 *
 * The popover is fixed-positioned so table scroll containers do not clip it,
 * but it stays next to the button in the DOM so Tab reaches its docs link.
 */
export function Term({
  id,
  variant = 'full',
  children,
  className,
}: {
  id: TermId;
  /** 'short' uses the compact label for table headers. */
  variant?: 'full' | 'short';
  /** Visible text; defaults to the glossary label with the technical name in parentheses. */
  children?: ReactNode;
  className?: string;
}) {
  const t = term(id);
  const tipId = useId();
  const [{ open }, dispatch] = useReducer(termOpenReducer, { open: false, pinned: false });
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, []);

  const place = useCallback(() => {
    const b = buttonRef.current?.getBoundingClientRect();
    if (!b) return;
    const h = popRef.current?.offsetHeight ?? 0;
    const below = b.bottom + GAP;
    const top =
      below + h > window.innerHeight - MARGIN && b.top - GAP - h > MARGIN ? b.top - GAP - h : below;
    const left = Math.max(MARGIN, Math.min(b.left, window.innerWidth - POPOVER_WIDTH - MARGIN));
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, place]);

  // Esc also closes a popover opened by hover while focus is elsewhere.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') dispatch('escape');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => cancelClose, [cancelClose]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      dispatch('escape');
      buttonRef.current?.focus();
    }
  }

  const meta = [directionText(t.direction), t.range].filter(Boolean).join(' · ');

  return (
    <span
      ref={wrapRef}
      className={cn('inline', className)}
      onMouseEnter={() => {
        cancelClose();
        dispatch('enter');
      }}
      onMouseLeave={() => {
        cancelClose();
        closeTimer.current = window.setTimeout(() => {
          if (!wrapRef.current?.contains(document.activeElement)) dispatch('leave');
        }, 120);
      }}
      onFocus={() => {
        cancelClose();
        dispatch('focus');
      }}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) dispatch('blur');
      }}
      onKeyDown={onKeyDown}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-describedby={tipId}
        aria-expanded={open}
        onClick={() => dispatch('click')}
        className="cursor-help rounded-sm text-left underline decoration-muted decoration-dotted decoration-1 underline-offset-[3px] hover:text-fg"
      >
        {children ?? termLabel(t, variant)}
      </button>
      <span
        ref={popRef}
        hidden={!open}
        style={
          pos ? { top: pos.top, left: pos.left, width: POPOVER_WIDTH } : { width: POPOVER_WIDTH }
        }
        className="fixed z-50 whitespace-normal rounded-md border border-line bg-panel p-2 text-left text-body-sm font-normal text-fg shadow-overlay"
      >
        <span role="tooltip" id={tipId}>
          <span className="block font-medium">{termLabel(t)}</span>
          <span className="block text-muted">{t.definition}</span>
          {meta && <span className="block text-muted">{meta}.</span>}
          {t.whenToUse && <span className="mt-1 block text-muted">{t.whenToUse}</span>}
        </span>
        {t.docs && (
          <ExternalLink
            href={`${DOCS_BASE}${t.docs}`}
            className="mt-1 inline-block text-accent hover:underline"
          >
            Learn more
          </ExternalLink>
        )}
      </span>
    </span>
  );
}
