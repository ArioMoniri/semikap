/**
 * Move focus to an element that is about to render (the next step after an
 * example loads). Opening a study puts focus inside the OHIF viewer's iframe,
 * which the empty-state focus hand-off leaves alone, so the panel that opened
 * it asks for its next control here. Tries for about a second of frames and
 * gives up quietly if the element never appears.
 */
export function focusSoon(target: () => HTMLElement | null | undefined, frames = 60): void {
  const el = target();
  if (el?.isConnected && el.getClientRects().length > 0) {
    el.focus();
    return;
  }
  if (frames > 0) requestAnimationFrame(() => focusSoon(target, frames - 1));
}
