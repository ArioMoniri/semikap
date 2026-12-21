import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

/**
 * What a modal layer shares (Sheet, Dialog): the page behind is inert, Tab
 * stays inside, Esc closes, and focus goes back to what opened it.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** How many open layers hold each element inert (a lower layer closing first must not free the app). */
const held = new Map<Element, number>();

/**
 * Make `els` inert until the returned function is called. Layers count:
 * an element stays inert while any layer holds it. One made inert by
 * someone else is left alone. Calling the release twice does nothing more.
 */
export function holdInert(els: readonly Element[]): () => void {
  const mine = els.filter((el) => held.has(el) || !el.hasAttribute('inert'));
  for (const el of mine) {
    held.set(el, (held.get(el) ?? 0) + 1);
    el.setAttribute('inert', '');
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const el of mine) {
      const n = (held.get(el) ?? 1) - 1;
      if (n > 0) held.set(el, n);
      else {
        held.delete(el);
        el.removeAttribute('inert');
      }
    }
  };
}

/**
 * A confirm button does nothing this long after its dialog opens: a click
 * (or Enter) meant for the dialog before, as in a double-click, can never
 * confirm the next question (#234 review).
 */
export const CONFIRM_ARM_MS = 400;

/** Whether a confirm button in a dialog opened at `openedAt` acts at `now` (ms). */
export function confirmArmed(openedAt: number, now: number): boolean {
  return now - openedAt >= CONFIRM_ARM_MS;
}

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
    const release = holdInert(Array.from(document.body.children).filter((el) => el !== host));
    const panel = panelRef.current;
    const target = first.current?.() ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? panel)?.focus({ preventScroll: true });
    const from = opener.current;
    return () => {
      release();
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
