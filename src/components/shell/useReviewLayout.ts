import { useEffect, useState, useSyncExternalStore } from 'react';
import { RAIL_WIDTH, reviewLayout, type ReviewLayout } from '../../lib/ui/review-layout';
import { onViewerChromeChange, viewerChrome } from '../../lib/ohif/viewer-panels';

/** The window's width in CSS px, kept up to date. */
function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    // The width can change between the first render and this effect.
    onResize();
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

/**
 * Review's layout for this window (lib/ui/review-layout.ts): whether the
 * panels dock or open as drawers, whether the side panel and Details fit
 * together, and the width the side panel is drawn at. It follows what the
 * radiology viewer draws beside the image (its segmentation panel,
 * lib/ohif/viewer-panels.ts) while `radiology` is the view on screen.
 */
export function useReviewLayout(panelWidth: number, detailsOpen: boolean, radiology = true): ReviewLayout {
  const width = useWindowWidth() - RAIL_WIDTH;
  const chrome = useSyncExternalStore(onViewerChromeChange, viewerChrome);
  return reviewLayout(width, panelWidth, detailsOpen, (radiology && chrome) || undefined);
}
