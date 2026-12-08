import { useCallback, useEffect, useRef, useState } from 'react';
import { goTo, isPaletteShortcut, type NavTarget } from '../../lib/ui/commands';
import {
  closeSettings,
  historyUpdate,
  navFromHash,
  readNav,
  selectPanel,
  selectView,
  setPanel,
  storeNav,
  viewForShortcut,
  type NavState,
  type PanelId,
  type View,
  type WorkspaceId,
} from '../../lib/ui/workspace';

/**
 * Typing in a field never triggers a shortcut. Duck-typed rather than
 * `instanceof HTMLElement`, because events from the OHIF iframe carry that
 * frame's own element classes.
 */
function isEditable(t: EventTarget | null): boolean {
  const el = t as { tagName?: unknown; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return Boolean(el.isContentEditable) || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

function applyHistory(u: ReturnType<typeof historyUpdate>): void {
  if (!u) return;
  if (u.mode === 'push') window.history.pushState(null, '', u.hash);
  else window.history.replaceState(null, '', u.hash);
}

/**
 * Shell navigation: restores the last view from localStorage (the URL hash
 * wins), mirrors changes back to both, and binds Alt+Shift+1…4 / Alt+Shift+0
 * and Ctrl+K / ⌘K (`onPaletteKey`, the command palette).
 *
 * History: a change of view or panel pushes an entry, so Back and Forward
 * move between workspaces; collapsing a panel, aliases and bad hashes only
 * replace the current entry. The shortcut listener is also attached to
 * same-origin iframes (the OHIF viewer) when focus moves into them, so the
 * keys work while the viewer has focus.
 */
export function useNav({ onPaletteKey }: { onPaletteKey?: () => void } = {}) {
  const [nav, setNav] = useState<NavState>(() => navFromHash(readNav(), window.location.hash));
  const prev = useRef<NavState | null>(null);
  const current = useRef(nav);
  const paletteKey = useRef(onPaletteKey);
  paletteKey.current = onPaletteKey;

  useEffect(() => {
    current.current = nav;
    storeNav(nav);
    applyHistory(historyUpdate(window.location.hash, prev.current, nav));
    prev.current = nav;
  }, [nav]);

  useEffect(() => {
    const onHash = () => {
      const next = navFromHash(current.current, window.location.hash);
      // A hash that names nothing (or an alias) is rewritten in place.
      applyHistory(historyUpdate(window.location.hash, next, next));
      setNav(next);
    };
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+K / ⌘K works in fields too, as in other apps' command palettes.
      if (paletteKey.current && isPaletteShortcut(e)) {
        e.preventDefault();
        paletteKey.current();
        return;
      }
      const view = viewForShortcut({
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        code: e.code,
        targetIsEditable: isEditable(e.target),
      });
      if (!view) return;
      e.preventDefault();
      setNav((n) => (n.view === view ? n : selectView(n, view)));
    };
    // Keys pressed inside an iframe never reach this window. When focus moves
    // into a same-origin frame, listen on its window too (once per window; a
    // reloaded frame has a new one).
    const frames: Window[] = [];
    const watchFrame = () => {
      const el = document.activeElement;
      if (!(el instanceof HTMLIFrameElement)) return;
      try {
        const w = el.contentWindow;
        if (!w || frames.includes(w)) return;
        w.addEventListener('keydown', onKey);
        frames.push(w);
      } catch {
        /* cross-origin frame: its keys stay its own */
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    // activeElement points at the frame once the blur has been handled.
    const onBlur = () => window.setTimeout(watchFrame, 0);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      for (const w of frames) {
        try {
          w.removeEventListener('keydown', onKey);
        } catch {
          /* frame already gone */
        }
      }
    };
  }, []);

  return {
    nav,
    select: useCallback((v: View) => setNav((n) => selectView(n, v)), []),
    exitSettings: useCallback(() => setNav((n) => closeSettings(n)), []),
    /** Show a view or panel without toggling it (the command palette). */
    go: useCallback((to: NavTarget) => setNav((n) => goTo(n, to)), []),
    openPanel: useCallback(
      <W extends WorkspaceId>(ws: W, panel: PanelId<W>) => setNav((n) => selectPanel(n, ws, panel)),
      []
    ),
    /** Change a workspace's panel without switching to it. */
    setPanel: useCallback(
      <W extends WorkspaceId>(ws: W, panel: PanelId<W>) => setNav((n) => setPanel(n, ws, panel)),
      []
    ),
  };
}
