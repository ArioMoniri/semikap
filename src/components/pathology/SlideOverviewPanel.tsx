import { useEffect, useRef, useState } from 'react';
import { Map as MapIcon, ShieldAlert } from 'lucide-react';
import { Checkbox } from '../ui/Input';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import type { MppSource } from '../../lib/pathology/mpp-source';
import {
  ASSOCIATED_WARNING,
  associatedList,
  fromThumbnail,
  slideProperties,
  thumbnailSize,
  toThumbnail,
  type LevelRect,
} from '../../lib/pathology/overview';
import type { AssociatedImageKind, SlideMetadata, TileBitmap } from '../../types';

interface Props {
  /** The viewer of the slide shown; a new one for each slide. */
  viewer: OsdViewer;
  meta: SlideMetadata;
  mpp: { x: number; y: number; source: MppSource | null } | null;
}

const THUMB_SIDE = 240;
const ASSOCIATED_SIDE = 480;

function drawBitmap(canvas: HTMLCanvasElement | null, bmp: TileBitmap | null) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (!bmp) {
    canvas.width = 0;
    canvas.height = 0;
    return;
  }
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(bmp.rgba), bmp.width, bmp.height), 0, 0);
}

/** The whole slide with the part on screen, its properties, and its label and
 *  macro images behind a switch that is off for every slide opened (A2). */
export function SlideOverviewPanel({ viewer, meta, mpp }: Props) {
  const thumbRef = useRef<HTMLCanvasElement | null>(null);
  const [view, setView] = useState<LevelRect | null>(null);
  const [thumbReady, setThumbReady] = useState(false);
  const size = thumbnailSize(meta, THUMB_SIDE);
  const kinds: AssociatedImageKind[] = viewer.associated?.kinds ?? [];

  // The thumbnail: the whole slide read once, from the coarsest level.
  useEffect(() => {
    let live = true;
    setThumbReady(false);
    void viewer.readLevel0Region(0, 0, meta.width, meta.height, size.width, size.height).then(
      (t) => {
        if (!live) return;
        drawBitmap(thumbRef.current, t);
        setThumbReady(true);
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [viewer, meta.width, meta.height, size.width, size.height]);
  useEffect(() => viewer.onVisibleRegion(setView), [viewer]);

  const go = (e: React.MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const p = fromThumbnail(
      ((e.clientX - box.left) / box.width) * size.width,
      ((e.clientY - box.top) / box.height) * size.height,
      meta,
      size.width,
      size.height
    );
    viewer.panTo(p.x, p.y);
  };
  const r = view ? toThumbnail(view, meta, size.width, size.height) : null;

  return (
    <div className="mt-2 space-y-2 text-body-sm" data-testid="slide-overview">
      <div className="flex items-center gap-1 text-caption font-medium text-muted">
        <MapIcon className="h-3 w-3" />
        Whole slide
      </div>
      <button
        type="button"
        className="relative block cursor-crosshair overflow-hidden rounded-sm border border-line bg-viewer"
        style={{ width: size.width, height: size.height }}
        aria-label="Whole-slide thumbnail: click to move the view there"
        data-ready={thumbReady}
        data-testid="slide-thumbnail"
        onClick={go}
      >
        <canvas ref={thumbRef} className="block h-full w-full" />
        {r ? (
          <span
            aria-hidden
            data-testid="slide-thumbnail-view"
            className="pointer-events-none absolute border-2 border-accent"
            style={{
              left: Math.max(0, r.x),
              top: Math.max(0, r.y),
              width: Math.max(2, Math.min(size.width, r.width)),
              height: Math.max(2, Math.min(size.height, r.height)),
            }}
          />
        ) : null}
      </button>
      <dl className="space-y-0.5" aria-label="Slide properties" data-testid="slide-properties">
        {slideProperties(meta, mpp, kinds).map(([k, v]) => (
          <div key={k}>
            <dt className="inline text-subtle">{k}: </dt>
            <dd className="inline">{v}</dd>
          </div>
        ))}
      </dl>
      {kinds.length > 0 ? <AssociatedImages viewer={viewer} kinds={kinds} /> : null}
    </div>
  );
}

/** Off for each slide: the parent gives a new viewer, so this remounts. */
function AssociatedImages({ viewer, kinds }: { viewer: OsdViewer; kinds: AssociatedImageKind[] }) {
  const [on, setOn] = useState(false);
  const [images, setImages] = useState<Partial<Record<AssociatedImageKind, TileBitmap>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!on || !viewer.associated) {
      setImages({});
      return;
    }
    let live = true;
    setProblem(null);
    void Promise.all(
      kinds.map(async (k) => [k, await viewer.associated!.read(k, ASSOCIATED_SIDE)] as const)
    ).then(
      (all) => live && setImages(Object.fromEntries(all)),
      (e: unknown) => live && setProblem((e as Error).message)
    );
    return () => {
      live = false;
      setImages({});
    };
  }, [on, viewer, kinds]);
  return (
    <div className="space-y-1.5 rounded-sm border border-line p-2">
      <Checkbox
        role="switch"
        aria-checked={on}
        checked={on}
        className="min-h-6 text-body-sm"
        label={`Show the ${associatedList(kinds)} image${kinds.length > 1 ? 's' : ''}`}
        aria-describedby="slide-associated-warning"
        onChange={(e) => setOn(e.target.checked)}
      />
      <p id="slide-associated-warning" className="flex gap-1 text-caption text-warning">
        <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
        {ASSOCIATED_WARNING}
      </p>
      {problem ? (
        <p role="alert" className="text-caption text-danger">
          {problem}
        </p>
      ) : null}
      {on
        ? kinds.map((k) =>
            images[k] ? (
              <figure key={k} className="space-y-0.5" data-testid={`associated-${k}`}>
                <AssociatedCanvas bmp={images[k]!} label={k} />
                <figcaption className="text-caption text-muted">
                  {k.charAt(0).toUpperCase() + k.slice(1)}, {images[k]!.width} × {images[k]!.height} px shown
                </figcaption>
              </figure>
            ) : null
          )
        : null}
    </div>
  );
}

function AssociatedCanvas({ bmp, label }: { bmp: TileBitmap; label: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    drawBitmap(c, bmp);
    return () => drawBitmap(c, null);
  }, [bmp]);
  return <canvas ref={ref} role="img" aria-label={`${label} image`} className="max-w-full rounded-sm border border-line" />;
}
