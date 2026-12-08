import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

/**
 * What a modal layer shares (Sheet, Dialog): the page behind is inert, Tab
 * stays inside, Esc closes, and focus goes back to what opened it.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Makes everything in <body> but `host` inert while mounted, focuses
 * `initialFocus()` (or the first focusable element, or the panel), and on
 * unmount gives focus back to the element that had it when the layer opened.
 */
export function useModalLayer(
  hostRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  initialFocus?: () => HTMLElement | null | undefined
): void {
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const first = useRef(initialFocus);
  useEffect(() => {
    const host = hostRef.current;
    const behind = Array.from(document.body.children).filter((el) => el !== host && !el.hasAttribute('inert'));
    for (const el of behind) el.setAttribute('inert', '');
    const panel = panelRef.current;
    const target = first.current?.() ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? panel)?.focus({ preventScroll: true });
    const from = opener.current;
    return () => {
      for (const el of behind) el.removeAttribute('inert');
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
    // Once, on open: the refs are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Esc closes; Tab and Shift+Tab wrap around inside `panel`. */
export function onModalKey(e: KeyboardEvent<HTMLElement>, panel: HTMLElement | null, close: () => void): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close();
    return;
  }
  if (e.key !== 'Tab') return;
  const els = Array.from(panel?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
    (el) => el.getClientRects().length > 0
  );
  if (!els.length) return;
  const i = els.indexOf(document.activeElement as HTMLElement);
  if (e.shiftKey && i <= 0) {
    e.preventDefault();
    els[els.length - 1]!.focus();
  } else if (!e.shiftKey && i === els.length - 1) {
    e.preventDefault();
    els[0]!.focus();
  }
}
