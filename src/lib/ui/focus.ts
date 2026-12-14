/**
 * Move focus to the next step after an example loads, and keep it there while
 * the viewer settles. Opening a study puts focus inside the OHIF viewer's
 * iframe, sometimes a second or more after the study is shown, and the
 * empty-state focus hand-off leaves focus in an iframe alone. So for `ms`
 * the target takes focus back whenever it sits on the page body or in an
 * iframe, until the user presses a key or a pointer anywhere (in the page or
 * in the viewer), which ends the hold at once.
 */
export function holdFocus(target: () => HTMLElement | null | undefined, ms = 4_000): () => void {
  const t0 = performance.now();
  let stopped = false;
  const listening: EventTarget[] = [];
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const t of listening) {
      t.removeEventListener('pointerdown', stop, true);
      t.removeEventListener('keydown', stop, true);
    }
  };
  const listen = (t: EventTarget | null | undefined) => {
    if (!t || listening.includes(t)) return;
    try {
      t.addEventListener('pointerdown', stop, true);
      t.addEventListener('keydown', stop, true);
      listening.push(t);
    } catch {
      /* a cross-origin frame: nothing to listen to */
    }
  };
  listen(document);
  const tick = () => {
    if (stopped) return;
    if (performance.now() - t0 > ms) return stop();
    // The viewer's document can be replaced while it starts: listen to the current one.
    for (const f of document.querySelectorAll('iframe')) listen(f.contentWindow);
    const el = target();
    const active = document.activeElement;
    const lost = !active || active === document.body || active.tagName === 'IFRAME';
    if (el?.isConnected && el.getClientRects().length > 0 && active !== el && lost) el.focus();
    requestAnimationFrame(tick);
  };
  tick();
  return stop;
}
