/**
 * The magnifier lens (#368): a round lens that follows the pointer over the
 * first pane and shows the slide under it at 2, 4 or 8 times the view's zoom,
 * read from the slide's own pixels (lib/pathology/lens.ts). It takes no
 * pointer events, so the cursor readout still reads the level-0 pixel under
 * the lens centre, and every tool works through it. One read at a time: when
 * the pointer moves while a read is under way, the latest place is read next.
 */
import { useEffect, useRef, useState } from 'react';
import { LENS_FACTORS, LENS_RADIUS, lensPlan, type LensFactor } from '../../lib/pathology/lens';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { Segmented } from '../ui/Tabs';

export function PathologyLens({
  viewer,
  area,
  factor,
}: {
  viewer(): OsdViewer | null;
  /** The element the slide fills (the first pane): the lens follows the pointer over it. */
  area: HTMLElement | null;
  factor: LensFactor;
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const want = useRef<{ x: number; y: number } | null>(null);
  const busy = useRef(false);
  const factorRef = useRef(factor);
  factorRef.current = factor;

  useEffect(() => {
    if (!area) return;
    let gone = false;
    const read = async () => {
      if (busy.current || gone) return;
      const v = viewer();
      const p = want.current;
      const c = canvas.current;
      if (!v || !p || !c) return;
      busy.current = true;
      try {
        const l0 = v.canvasToLevel0(p.x, p.y);
        if (!l0) {
          const ctx = c.getContext('2d');
          ctx?.clearRect(0, 0, c.width, c.height);
          return;
        }
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const plan = lensPlan(v.viewTransform(), l0, factorRef.current, LENS_RADIUS, dpr);
        // Clip to the slide: outside it the lens shows nothing.
        const x0 = Math.max(0, plan.x);
        const y0 = Math.max(0, plan.y);
        const x1 = Math.min(v.meta.width, plan.x + plan.width);
        const y1 = Math.min(v.meta.height, plan.y + plan.height);
        if (x1 <= x0 || y1 <= y0) return;
        const sx = plan.targetWidth / plan.width;
        const sy = plan.targetHeight / plan.height;
        const tw = Math.max(1, Math.round((x1 - x0) * sx));
        const th = Math.max(1, Math.round((y1 - y0) * sy));
        const tile = await v.readLevel0Region(x0, y0, x1 - x0, y1 - y0, tw, th);
        if (gone) return;
        const img = new ImageData(new Uint8ClampedArray(tile.rgba), tile.width, tile.height);
        const bmp = await createImageBitmap(img);
        if (gone) return;
        const size = Math.round(2 * LENS_RADIUS * dpr);
        if (c.width !== size) {
          c.width = size;
          c.height = size;
        }
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, size, size);
        const d = plan.draw;
        // The clipped read starts (x0 − plan.x) level-0 px into the plan's region.
        const ix = (x0 - plan.x) * sx;
        const iy = (y0 - plan.y) * sy;
        ctx.setTransform(dpr * d.a, dpr * d.b, dpr * d.c, dpr * d.d, dpr * (d.e + d.a * ix + d.c * iy), dpr * (d.f + d.b * ix + d.d * iy));
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(bmp, 0, 0, (x1 - x0) * sx, (y1 - y0) * sy);
        bmp.close();
        c.dataset.lensAt = `${l0.x.toFixed(2)},${l0.y.toFixed(2)}`;
        c.dataset.lensFactor = String(factorRef.current);
      } catch {
        // A read cut short by a new slide or a closed viewer: the next move reads again.
      } finally {
        busy.current = false;
        if (!gone && want.current !== p) void read();
      }
    };
    const move = (e: PointerEvent) => {
      const r = area.getBoundingClientRect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      want.current = p;
      setAt(p);
      void read();
    };
    const leave = () => {
      want.current = null;
      setAt(null);
    };
    // The view moved under a still pointer: read the same place again.
    const v = viewer();
    const offView = v?.onViewChange(() => {
      if (want.current) {
        want.current = { ...want.current };
        void read();
      }
    });
    area.addEventListener('pointermove', move, { passive: true });
    area.addEventListener('pointerleave', leave);
    return () => {
      gone = true;
      offView?.();
      area.removeEventListener('pointermove', move);
      area.removeEventListener('pointerleave', leave);
    };
  }, [area, viewer]);

  // A new magnification: read again where the pointer is.
  useEffect(() => {
    if (want.current) want.current = { ...want.current };
  }, [factor]);

  return (
    <canvas
      ref={canvas}
      data-testid="pathology-lens"
      aria-hidden="true"
      className="pointer-events-none absolute z-30 rounded-full border-2 border-white/80 shadow-overlay"
      style={{
        width: 2 * LENS_RADIUS,
        height: 2 * LENS_RADIUS,
        left: (at?.x ?? 0) - LENS_RADIUS,
        top: (at?.y ?? 0) - LENS_RADIUS,
        display: at ? 'block' : 'none',
        outline: '1px solid rgba(0, 0, 0, 0.6)',
      }}
    />
  );
}

/** The lens's magnification, in the panel. */
export function LensFactorPicker({ factor, onFactor }: { factor: LensFactor; onFactor(f: LensFactor): void }) {
  return (
    <Segmented<string>
      label="Lens magnification"
      items={LENS_FACTORS.map((f) => ({ id: String(f), label: `${f}×` }))}
      value={String(factor)}
      onChange={(id) => onFactor(Number(id) as LensFactor)}
    />
  );
}
