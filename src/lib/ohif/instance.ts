/**
 * The one OHIF bridge the shell uses. The viewer iframe registers itself
 * with {@link attachOhifFrame}; everything else talks to {@link ohifBridge}.
 */
import { OhifBridge, type OhifWindowLike, type TamiasOhifRegistry } from './bridge';

declare global {
  interface Window {
    /** Read by ohif/tamias-boot.js inside the viewer iframe. */
    __TAMIAS_OHIF__?: TamiasOhifRegistry;
  }
}

export const ohifRegistry: TamiasOhifRegistry = { manifests: new Map() };

let frame: HTMLIFrameElement | null = null;

export function attachOhifFrame(el: HTMLIFrameElement | null): void {
  frame = el;
  if (typeof window !== 'undefined') window.__TAMIAS_OHIF__ = ohifRegistry;
}

function frameWindow(): OhifWindowLike | null {
  try {
    return (frame?.contentWindow as unknown as OhifWindowLike | null) ?? null;
  } catch {
    return null;
  }
}

export const ohifBridge = new OhifBridge(
  frameWindow,
  ohifRegistry,
  typeof window === 'undefined' ? 'http://localhost' : window.location.origin
);
