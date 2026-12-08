/**
 * Keys pressed inside an iframe never reach the shell's window, so the shell
 * also listens on same-origin frames (the OHIF viewer): Alt+Shift+digit and
 * Ctrl+K / ⌘K then work while the viewer has focus.
 *
 * A frame that navigates (the viewer restarts with location.replace) keeps
 * its WindowProxy but gets a new document, and the old document's listeners
 * are gone. So "already listening" is tracked per document, not per window.
 * Duck-typed, so the bookkeeping is unit-tested without a DOM (tests/frame-keys.test.ts).
 */

type KeyListener = (e: KeyboardEvent) => void;

export interface RelayWindow {
  readonly document: object;
  readonly closed?: boolean;
  addEventListener(type: 'keydown', l: KeyListener): void;
  removeEventListener(type: 'keydown', l: KeyListener): void;
}

export interface RelayFrame {
  readonly contentWindow: RelayWindow | null;
}

export function frameKeyRelay(onKey: KeyListener) {
  const seen = new WeakSet<object>();
  let windows: RelayWindow[] = [];
  return {
    /** Listen on a frame's current document, once; a no-op for cross-origin frames. */
    attach(frame: RelayFrame): void {
      // Windows of frames that were removed from the page.
      windows = windows.filter((w) => !w.closed);
      try {
        const w = frame.contentWindow;
        const doc = w?.document;
        if (!w || !doc || seen.has(doc)) return;
        w.addEventListener('keydown', onKey);
        seen.add(doc);
        if (!windows.includes(w)) windows.push(w);
      } catch {
        /* cross-origin frame: its keys stay its own */
      }
    },
    detachAll(): void {
      for (const w of windows) {
        try {
          w.removeEventListener('keydown', onKey);
        } catch {
          /* frame already gone */
        }
      }
      windows = [];
    },
    /** Windows listened on (for tests). */
    size: () => windows.length,
  };
}
