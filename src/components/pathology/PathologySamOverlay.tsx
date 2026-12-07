// Pointer layer for SAM in pathology mode. It sits over the slide viewer and
// turns clicks into level-0 slide pixels:
//   roi    click: centre the region of interest here
//   point  click: include; shift-click: exclude
//   box    drag: box prompt
//   text / off: transparent, so pan, zoom and the ruler keep working
// It also draws the region, placed prompts and the box being dragged. The
// markers are re-projected every animation frame so they follow pan and zoom.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../lib/state/store';
import type { Roi } from '../../lib/pathology/sam-roi';
import type { PathologyViewerHandle } from './PathologyViewer';
import type { SamMode } from './PathologySamPanel';

interface Props {
  viewerRef: React.MutableRefObject<PathologyViewerHandle | null>;
  mode: SamMode;
  onSetRoi(x: number, y: number): void;
  roi: Roi | null;
}

type Pt = { x: number; y: number };

export function PathologySamOverlay({ viewerRef, mode, onSetRoi, roi }: Props) {
  const addPrompt = useAppStore((s) => s.addSamPathologyPrompt);
  const prompts = useAppStore((s) => s.samPathology.prompts);
  const [drag, setDrag] = useState<{ start: Pt; end: Pt } | null>(null);
  const [missed, setMissed] = useState(false);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  // Re-render each frame so markers track the viewport.
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      setTick((t) => (t + 1) % 1_000_000);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (!missed) return;
    const id = setTimeout(() => setMissed(false), 2500);
    return () => clearTimeout(id);
  }, [missed]);

  const toLevel0 = useCallback(
    (clientX: number, clientY: number): Pt | null => {
      const rect = overlayRef.current?.getBoundingClientRect();
      if (!rect) return null;
      return (
        viewerRef.current?.viewer()?.canvasToLevel0(clientX - rect.left, clientY - rect.top) ?? null
      );
    },
    [viewerRef]
  );

  const project = (x: number, y: number) =>
    viewerRef.current?.viewer()?.level0ToCanvas(x, y) ?? null;

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const p = toLevel0(e.clientX, e.clientY);
      if (!p) {
        setMissed(true);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (mode === 'roi') onSetRoi(p.x, p.y);
      else if (mode === 'point')
        addPrompt({ kind: 'point', xy: [p.x, p.y], label: e.shiftKey ? 0 : 1 });
      else if (mode === 'box') {
        setDrag({ start: p, end: p });
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }
    },
    [mode, toLevel0, onSetRoi, addPrompt]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // This layer takes the pointer from the viewer: keep the cursor
      // readout going.
      const rect = overlayRef.current?.getBoundingClientRect();
      if (rect) viewerRef.current?.viewer()?.probeAt(e.clientX - rect.left, e.clientY - rect.top);
      if (!drag) return;
      const p = toLevel0(e.clientX, e.clientY);
      if (p) setDrag({ start: drag.start, end: p });
    },
    [drag, toLevel0, viewerRef]
  );

  const onPointerLeave = useCallback(() => {
    viewerRef.current?.viewer()?.probeAt(null);
  }, [viewerRef]);

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (drag) {
        const x0 = Math.min(drag.start.x, drag.end.x);
        const y0 = Math.min(drag.start.y, drag.end.y);
        const x1 = Math.max(drag.start.x, drag.end.x);
        const y1 = Math.max(drag.start.y, drag.end.y);
        if (x1 - x0 > 4 && y1 - y0 > 4) addPrompt({ kind: 'box', xyxy: [x0, y0, x1, y1] });
        (e.target as Element).releasePointerCapture?.(e.pointerId);
      }
      setDrag(null);
    },
    [drag, addPrompt]
  );

  const interactive = mode === 'roi' || mode === 'point' || mode === 'box';

  const rectOf = (x0: number, y0: number, x1: number, y1: number) => {
    const a = project(x0, y0);
    const b = project(x1, y1);
    if (!a || !b) return null;
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(b.x - a.x),
      height: Math.abs(b.y - a.y),
    };
  };

  const roiRect = roi ? rectOf(roi.x, roi.y, roi.x + roi.width, roi.y + roi.height) : null;
  const dragRect = drag ? rectOf(drag.start.x, drag.start.y, drag.end.x, drag.end.y) : null;

  return (
    <div
      ref={overlayRef}
      data-testid="pathology-sam-overlay"
      className={`absolute inset-0 z-10 ${interactive ? 'cursor-crosshair' : 'pointer-events-none'}`}
      onPointerDown={interactive ? onPointerDown : undefined}
      onPointerMove={interactive ? onPointerMove : undefined}
      onPointerUp={interactive ? onPointerUp : undefined}
      onPointerCancel={interactive ? onPointerUp : undefined}
      onPointerLeave={interactive ? onPointerLeave : undefined}
      title={
        mode === 'roi'
          ? 'Click to centre the region here'
          : mode === 'point'
            ? 'Click to include, shift-click to exclude'
            : mode === 'box'
              ? 'Drag a box around the structure'
              : undefined
      }
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        {roiRect ? (
          <rect {...roiRect} fill="none" stroke="#f59e0b" strokeWidth={2} strokeDasharray="6 3" />
        ) : null}
        {dragRect ? (
          <rect {...dragRect} fill="none" stroke="#fbbf24" strokeWidth={2} strokeDasharray="4 2" />
        ) : null}
        {prompts.map((p, i) => {
          if (p.kind === 'point') {
            const c = project(p.xy[0], p.xy[1]);
            if (!c) return null;
            const colour = p.label === 1 ? '#22c55e' : '#ef4444';
            return (
              <g key={i}>
                <circle cx={c.x} cy={c.y} r={8} fill={colour} fillOpacity={0.3} />
                <circle cx={c.x} cy={c.y} r={4} fill={colour} stroke="#000" strokeWidth={0.6} />
              </g>
            );
          }
          if (p.kind === 'box') {
            const r = rectOf(p.xyxy[0], p.xyxy[1], p.xyxy[2], p.xyxy[3]);
            return r ? <rect key={i} {...r} fill="none" stroke="#22c55e" strokeWidth={2} /> : null;
          }
          return null;
        })}
      </svg>
      {interactive && missed ? (
        <div
          role="status"
          className="pointer-events-none absolute bottom-10 left-2 rounded-md border border-red-400/60 bg-red-900/50 px-2 py-1 text-[11px] text-red-50 backdrop-blur"
        >
          That click was outside the slide.
        </div>
      ) : null}
    </div>
  );
}
