import { useEffect, useState } from 'react';

export const PANEL_MIN = 260;
export const PANEL_MAX = 480;
export const PANEL_DEFAULT = 300;
const KEY = 'tamias.sidebarWidth';

function readWidth(): number {
  const v = Number(window.localStorage.getItem(KEY));
  return Number.isFinite(v) && v >= PANEL_MIN && v <= PANEL_MAX ? v : PANEL_DEFAULT;
}

/** Shared, persisted left panel width (260–480 px, default 300). */
export function usePanelWidth() {
  const [width, setWidth] = useState(readWidth);
  useEffect(() => {
    window.localStorage.setItem(KEY, String(width));
  }, [width]);
  return [width, setWidth] as const;
}

