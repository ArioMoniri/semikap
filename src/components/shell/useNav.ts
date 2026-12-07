import { useCallback, useEffect, useState } from 'react';
import {
  closeSettings,
  navFromHash,
  navToHash,
  readNav,
  selectPanel,
  selectView,
  storeNav,
  viewForShortcut,
  type NavState,
  type PanelId,
  type View,
  type WorkspaceId,
} from '../../lib/ui/workspace';

function isEditable(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
}

/**
 * Shell navigation: restores the last view from localStorage (the URL hash
 * wins), mirrors changes back to both, and binds Alt+1…4 / Alt+0.
 */
export function useNav() {
  const [nav, setNav] = useState<NavState>(() => navFromHash(readNav(), window.location.hash));

  useEffect(() => {
    storeNav(nav);
    const hash = navToHash(nav);
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }, [nav]);

  useEffect(() => {
    const onHash = () => setNav((n) => navFromHash(n, window.location.hash));
    const onKey = (e: KeyboardEvent) => {
      const view = viewForShortcut({
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        code: e.code,
        targetIsEditable: isEditable(e.target),
      });
      if (!view) return;
      e.preventDefault();
      setNav((n) => (n.view === view ? n : selectView(n, view)));
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return {
    nav,
    select: useCallback((v: View) => setNav((n) => selectView(n, v)), []),
    exitSettings: useCallback(() => setNav((n) => closeSettings(n)), []),
    openPanel: useCallback(
      <W extends WorkspaceId>(ws: W, panel: PanelId<W>) => setNav((n) => selectPanel(n, ws, panel)),
      []
    ),
  };
}
