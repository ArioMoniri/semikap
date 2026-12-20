import { useEffect, useState } from 'react';

/** The browser asks for less data ("Data Saver"): the viewer then waits for first use. */
function savesData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return c?.saveData === true;
}

/**
 * True once the page has loaded and the browser is idle (#160). Radiology,
 * and so the viewer document, mounts then rather than with the first page:
 * Home renders and answers first, and the viewer is still warm by the time a
 * study is opened. Until then (and with Data Saver on, until first use) it
 * mounts when Review is shown.
 */
/** Marked on the page's performance timeline when the pre-warm starts (e2e/control-budget.spec.ts reads it). */
export const PREWARM_MARK = 'tamias:viewer-prewarm';

export function useViewerPrewarm(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (savesData()) return;
    let idle: number | undefined;
    let timer: number | undefined;
    const warm = () => {
      performance.mark(PREWARM_MARK);
      setOn(true);
    };
    const start = () => {
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(warm, { timeout: 3000 });
      } else {
        timer = window.setTimeout(warm, 500);
      }
    };
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
    return () => {
      window.removeEventListener('load', start);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      window.clearTimeout(timer);
    };
  }, []);
  return on;
}
