import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { createOsdViewer, type OsdViewer } from '../../lib/pathology/osd-viewer';
import { openSlide } from '../../lib/pathology/tilesources/index';
import type { PickedSlide, TileLoader } from '../../types';

export interface PathologyViewerHandle {
  /** Open the slide and replace the current one. If the file cannot be
   *  opened the current slide stays on screen and the error is thrown. */
  loadSlide(slide: PickedSlide): Promise<OsdViewer>;
  /** The live viewer, or null before the first slide. */
  viewer(): OsdViewer | null;
  /** The open slide's tile loader, for a compare pane on the same slide (#287 PV6). */
  loader(): TileLoader | null;
}

export const PathologyViewer = forwardRef<PathologyViewerHandle>(function PathologyViewer(_, ref) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<OsdViewer | null>(null);
  const loaderRef = useRef<TileLoader | null>(null);

  useEffect(() => {
    return () => {
      viewerRef.current?.destroy();
      viewerRef.current = null;
    };
  }, []);

  useImperativeHandle(
    ref,
    (): PathologyViewerHandle => ({
      async loadSlide(slide) {
        if (!hostRef.current) throw new Error('Viewer not mounted');
        const loader = await openSlide({
          bytes: slide.bytes,
          filename: slide.name,
          ...(slide.files ? { files: slide.files } : {}),
        });
        // OSD cannot swap our custom tile source in place: rebuild.
        viewerRef.current?.destroy();
        viewerRef.current = createOsdViewer({ element: hostRef.current, loader });
        loaderRef.current = loader;
        return viewerRef.current;
      },
      viewer() {
        return viewerRef.current;
      },
      loader() {
        return loaderRef.current;
      },
    })
  );

  return (
    <div
      ref={hostRef}
      className="absolute inset-0 bg-viewer"
      data-testid="pathology-viewer"
    />
  );
});
