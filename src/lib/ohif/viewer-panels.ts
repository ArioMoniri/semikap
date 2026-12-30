/**
 * The viewer's own side panels (OHIF's Studies panel on the left, its
 * segmentation panel on the right), seen from the shell (#158).
 *
 * 1. Their width stays what it was opened or dragged to when the viewer's
 *    frame changes size. OHIF 3.13 keeps a panel's size as a share of the
 *    frame and turns it back into pixels after each resize, with its
 *    minimum in pixels: every time the frame got narrower and wider again
 *    (Details opened and closed, a window resized) the segmentation panel
 *    came back wider, until it took half the viewer. OHIF marks an open
 *    panel with its width in pixels (inline min-width); a style sheet in the
 *    viewer's document holds it at the width it last had while the frame
 *    kept its size, which is the width the reader chose.
 *
 *    This leans on how OHIF 3.13 (ViewerLayout's useResizablePanels and
 *    react-resizable-panels) works: an open panel carries its width as inline
 *    min-width and max-width, a drag of its handle clears them until the drag
 *    ends, and the panels are found by their data-panel-id names below. Check
 *    all three again on an OHIF upgrade (e2e/review-scaling.spec.ts fails if
 *    the panel grows again).
 * 2. How much of the frame they take beside the image (`chrome`), so the
 *    shell can keep the image wide enough (lib/ui/review-layout.ts): the
 *    two collapsed strips and handles, and what an open panel adds.
 */

import { VIEWER_CHROME } from '../ui/review-layout';

const PANELS = ['viewerLayoutResizableLeftPanel', 'viewerLayoutResizableRightPanel'] as const;
const IMAGE_PANEL = 'viewerLayoutResizableViewportGridPanel';
/** A collapsed panel: its strip (VIEWER_CHROME counts two). */
const COLLAPSED = 33;
const STYLE_ID = 'tamias-panel-widths';
/** How often the frame is looked at: panels mount late, and come again when the viewer restarts. */
const EVERY_MS = 250;

/** What the viewer's panels and their handles take beside the image, in CSS px; null before a study is shown. */
let chrome: number | null = null;
const listeners = new Set<() => void>();

export function viewerChrome(): number | null {
  return chrome;
}

export function onViewerChromeChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function setChrome(v: number | null): void {
  if (v === chrome) return;
  chrome = v;
  for (const cb of [...listeners]) cb();
}

/** The inline min-width OHIF gives an open panel, in px; null when it gives none (closed, or being dragged). */
function openWidth(el: HTMLElement): number | null {
  const v = parseFloat(el.style.minWidth);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Watch the viewer document in `win` (the OHIF frame's window). Returns a
 * stop. Safe to call on a document that is not (yet) the viewer's: it only
 * reads what is there.
 */
export function watchViewerPanels(win: Window): () => void {
  /** Width each open panel is held at. */
  const kept = new Map<string, number>();
  /** Panels whose width OHIF let go (closed, or a drag of its handle): the next width it gives is the reader's. */
  const released = new Set<string>();
  const watched = new Map<string, { el: HTMLElement; observer: MutationObserver }>();
  const writeRules = (doc: Document) => {
    const rules = [...kept]
      .map(
        ([id, w]) =>
          `[data-panel-id="${id}"][style*="min-width"]{min-width:${w}px!important;max-width:${w}px!important}`
      )
      .join('\n');
    let style = doc.getElementById(STYLE_ID);
    if (!style && rules) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      doc.head.appendChild(style);
    }
    if (style && style.textContent !== rules) style.textContent = rules;
  };
  const follow = (id: string, el: HTMLElement) => {
    const open = openWidth(el);
    if (open === null) released.add(id);
    else if (!kept.has(id) || released.has(id)) {
      kept.set(id, open);
      released.delete(id);
    }
    // Otherwise OHIF moved it after a frame resize: the kept width stays.
    writeRules(el.ownerDocument);
  };
  const look = () => {
    let doc: Document;
    try {
      doc = win.document;
    } catch {
      return; // another origin (the browser's error page)
    }
    for (const id of PANELS) {
      const el = doc.querySelector<HTMLElement>(`[data-panel-id="${id}"]`);
      const w = watched.get(id);
      if (w?.el === el) continue;
      w?.observer.disconnect();
      watched.delete(id);
      kept.delete(id);
      released.delete(id);
      if (!el) continue;
      // Every change OHIF makes to the panel's inline width, as it makes it: a short drag is not missed.
      const observer = new (win as Window & typeof globalThis).MutationObserver(() =>
        follow(id, el)
      );
      observer.observe(el, { attributes: true, attributeFilter: ['style'] });
      watched.set(id, { el, observer });
      follow(id, el);
    }
    writeRules(doc);
    // From what is open, not from a measurement: while the frame is resized OHIF's columns lag
    // a frame or two behind, and a reading then would close a panel of the shell for nothing.
    let open = 0;
    for (const [id, { el }] of watched)
      if (openWidth(el) !== null) open += Math.max(0, (kept.get(id) ?? 0) - COLLAPSED);
    setChrome(
      doc.querySelector(`[data-panel-id="${IMAGE_PANEL}"]`)
        ? Math.round(VIEWER_CHROME + open)
        : null
    );
  };
  look();
  const timer = setInterval(look, EVERY_MS);
  return () => {
    clearInterval(timer);
    for (const w of watched.values()) w.observer.disconnect();
    setChrome(null);
  };
}
