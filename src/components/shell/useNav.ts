import { useCallback, useEffect, useRef, useState } from 'react';
import { goTo, isMacPlatform, paletteKeyAction, requestReopen, type NavTarget } from '../../lib/ui/commands';
import { frameKeyRelay, modalBlocksShellKeys } from '../../lib/ui/frame-keys';
import type { SettingsPlace } from '../../lib/ui/settings-pages';
import { isEditableTarget, opensShortcuts } from '../../lib/ui/shortcuts';
import {
  closeSettings,
  hashPicksIdc,
  historyUpdate,
  navFromHash,
  navToHash,
  openSettings,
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

/** Whether this is a Mac: ⌘K there, Ctrl+K elsewhere; Option for Alt in labels. */
export const IS_MAC = typeof navigator !== 'undefined' && isMacPlatform(navigator);

/**
 * The address the app last wrote or read. When the browser's address differs,
 * it changed outside the app (a link, Back, a typed hash) and its hashchange
 * has not been handled yet: that address wins, and nothing may write over it.
 */
let knownHash = typeof window === 'undefined' ? '' : window.location.hash;

/** The address changed outside the app and its hashchange is still to come. */
export function addressMovedOn(): boolean {
  return window.location.hash !== knownHash;
}

/** Rewrite the address in place for a redirect (no history entry). */
export function replaceAddress(hash: string): void {
  window.history.replaceState(window.history.state, '', hash);
  knownHash = window.location.hash;
}

function applyHistory(u: ReturnType<typeof historyUpdate>): void {
  if (u?.mode === 'push') window.history.pushState(null, '', u.hash);
  else if (u) window.history.replaceState(null, '', u.hash);
  knownHash = window.location.hash;
}

/**
 * Shell navigation: restores the last view from localStorage (the URL hash
 * wins), mirrors changes back to both, and binds Alt+Shift+1…4 / Alt+Shift+0
 * and Ctrl+K, ⌘K on a Mac (`onPaletteKey`, the command palette).
 *
 * History: a change of view or panel pushes an entry, so Back and Forward
 * move between workspaces; collapsing a panel, aliases and bad hashes only
 * replace the current entry. The shortcut listener is also attached to
 * same-origin iframes (the OHIF viewer) when focus moves into them and
 * whenever they load (a viewer restart), so the keys work while the viewer
 * has focus.
 */
export function useNav({
  onPaletteKey,
  onShortcutsKey,
}: {
  onPaletteKey?: () => void;
  /** `?` outside a field and outside the viewer: the Keyboard shortcuts dialog. */
  onShortcutsKey?: () => void;
} = {}) {
  const initialHash = useRef(window.location.hash);
  const [nav, setNav] = useState<NavState>(() => {
    knownHash = initialHash.current;
    return navFromHash(readNav(), initialHash.current);
  });
  const prev = useRef<NavState | null>(null);
  const current = useRef(nav);
  const paletteKey = useRef(onPaletteKey);
  paletteKey.current = onPaletteKey;
  const shortcutsKey = useRef(onShortcutsKey);
  shortcutsKey.current = onShortcutsKey;

  useEffect(() => {
    current.current = nav;
    storeNav(nav);
    // An address opened meanwhile (its hashchange is still to come) is not
    // written over: the handler below shows it next.
    if (!addressMovedOn() || window.location.hash === navToHash(nav))
      applyHistory(historyUpdate(window.location.hash, prev.current, nav));
    prev.current = nav;
  }, [nav]);

  useEffect(() => {
    // `#/radiology/idc` opens Open on the public archive (the address loses `idc`).
    const pickIdc = (hash: string) => {
      if (hashPicksIdc(hash)) requestReopen('radiology-idc');
    };
    pickIdc(initialHash.current);
    const onHash = () => {
      pickIdc(window.location.hash);
      const next = navFromHash(current.current, window.location.hash);
      // A hash that names nothing (or an alias) is rewritten in place.
      applyHistory(historyUpdate(window.location.hash, next, next));
      setNav(next);
    };
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+K (⌘K on a Mac) works in fields too, as in other apps' palettes.
      const palette = paletteKey.current ? paletteKeyAction(e, IS_MAC) : null;
      // Under a modal sheet or dialog the shortcuts do nothing (the browser does not get them either).
      const blocked = modalBlocksShellKeys(document);
      if (palette) {
        e.preventDefault();
        if (palette === 'toggle' && !blocked) paletteKey.current?.();
        return;
      }
      const target = e.target as { ownerDocument?: unknown } | null;
      const fromFrame = !!target?.ownerDocument && target.ownerDocument !== document;
      if (
        shortcutsKey.current &&
        opensShortcuts({
          key: e.key,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          repeat: e.repeat,
          targetIsEditable: isEditableTarget(e.target),
          fromFrame,
        })
      ) {
        e.preventDefault();
        if (!blocked) shortcutsKey.current();
        return;
      }
      const view = viewForShortcut({
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        code: e.code,
        targetIsEditable: isEditableTarget(e.target),
      });
      if (!view) return;
      e.preventDefault();
      if (blocked) return;
      setNav((n) => (n.view === view ? n : selectView(n, view)));
    };
    // Keys pressed inside an iframe never reach this window: listen on
    // same-origin frames too, when focus moves into one and whenever one
    // loads (a viewer restart replaces its document and drops our listener).
    const relay = frameKeyRelay(onKey);
    const watchFrame = () => {
      const el = document.activeElement;
      if (el instanceof HTMLIFrameElement) relay.attach(el);
    };
    const onFrameLoad = (e: Event) => {
      if (e.target instanceof HTMLIFrameElement) relay.attach(e.target);
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    // activeElement points at the frame once the blur has been handled.
    const onBlur = () => window.setTimeout(watchFrame, 0);
    window.addEventListener('blur', onBlur);
    // load does not bubble; catch it on the way down.
    document.addEventListener('load', onFrameLoad, true);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('load', onFrameLoad, true);
      relay.detachAll();
    };
  }, []);

  return {
    nav,
    select: useCallback((v: View) => setNav((n) => selectView(n, v)), []),
    exitSettings: useCallback(() => setNav((n) => closeSettings(n)), []),
    /** Show a Settings group or page (its nav and search). */
    openSettings: useCallback((place: SettingsPlace) => setNav((n) => openSettings(n, place)), []),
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
