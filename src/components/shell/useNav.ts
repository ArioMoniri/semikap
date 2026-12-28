import { useCallback, useEffect, useRef, useState } from 'react';
import { goTo, isMacPlatform, paletteKeyAction, requestReopen, type NavTarget } from '../../lib/ui/commands';
import { frameKeyRelay, modalBlocksShellKeys } from '../../lib/ui/frame-keys';
import type { SettingsPlace } from '../../lib/ui/settings-pages';
import { isEditableTarget, opensShortcuts } from '../../lib/ui/shortcuts';
import { addressTracker } from '../../lib/ui/address';
import {
  closeSettings,
  hashAsksAnnotate,
  hashPicksIdc,
  historyUpdate,
  navAfterLoad,
  navFromHash,
  navToHash,
  openSettings,
  readNav,
  rememberRoute,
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

/** The window's address bar, tracked (lib/ui/address.ts). */
const address = addressTracker({
  hash: () => window.location.hash,
  push: (h) => window.history.pushState(null, '', h),
  replace: (h) => window.history.replaceState(window.history.state, '', h),
});

/**
 * A redirect from the page on screen, which shows `nav`: replace the address
 * with `hash`, unless the address moved on outside the app meanwhile (then
 * false; that address is shown next). User moves never go through this.
 */
export function redirectAddress(hash: string, nav: NavState): boolean {
  return address.redirect(hash, navToHash(nav));
}

/**
 * Whether the address names `view` now, before the app has read a change of
 * it: a page whose view the address has left is hidden, even if the state it
 * was handled with says otherwise, so it must not write the address.
 */
export function addressNames(view: View, nav: NavState): boolean {
  return navFromHash(nav, window.location.hash).view === view;
}

const applyHistory = (u: ReturnType<typeof historyUpdate>) => address.apply(u);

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
    address.read();
    // Nothing is open yet: no empty Export step (#152).
    return navAfterLoad(navFromHash(readNav(), initialHash.current));
  });
  const prev = useRef<NavState | null>(null);
  const current = useRef(nav);
  /** States read from the address (a hashchange): never written back over a newer address. */
  const fromAddress = useRef(new WeakSet<NavState>());
  const paletteKey = useRef(onPaletteKey);
  paletteKey.current = onPaletteKey;
  const shortcutsKey = useRef(onShortcutsKey);
  shortcutsKey.current = onShortcutsKey;

  useEffect(() => {
    // The address changed between the first render and this effect (the app
    // was still starting; the hashchange listener below is not attached yet,
    // so the event is not heard). Show that address instead of writing the
    // first one back over it.
    if (prev.current === null && window.location.hash !== initialHash.current) {
      initialHash.current = window.location.hash;
      address.read();
      const next = navFromHash(nav, window.location.hash);
      if (next !== nav) {
        setNav(next);
        return;
      }
    }
    current.current = nav;
    storeNav(nav);
    // Not over an address that moved on past this state (address.ts mirror): its hashchange shows it next.
    address.mirror(historyUpdate(window.location.hash, prev.current, nav), navToHash(nav), fromAddress.current.has(nav));
    prev.current = nav;
  }, [nav]);

  useEffect(() => {
    // `#/radiology/idc` opens Open on the public archive (the address loses `idc`).
    // `…/segment?annotate=1` (Home's Annotate) focuses Segment's label list chooser.
    const pickIdc = (hash: string) => {
      if (hashPicksIdc(hash)) requestReopen('radiology-idc');
      if (hashAsksAnnotate(hash)) requestReopen('radiology-annotate');
    };
    pickIdc(initialHash.current);
    const onHash = () => {
      pickIdc(window.location.hash);
      const next = navFromHash(current.current, window.location.hash);
      // A hash that names nothing (or an alias) is rewritten in place.
      applyHistory(historyUpdate(window.location.hash, next, next));
      fromAddress.current.add(next);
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
    /** Change a workspace's route panel and its sub-path without switching to it. */
    rememberRoute: useCallback(
      <W extends WorkspaceId>(ws: W, panel: PanelId<W>, sub: string) => setNav((n) => rememberRoute(n, ws, panel, sub)),
      []
    ),
    /** Change a workspace's panel without switching to it. */
    setPanel: useCallback(
      <W extends WorkspaceId>(ws: W, panel: PanelId<W>) => setNav((n) => setPanel(n, ws, panel)),
      []
    ),
  };
}
