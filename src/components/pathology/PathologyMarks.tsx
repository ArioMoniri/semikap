/**
 * Vector tools on the Reviewer layer (#287 PV3): the mark bar over the slide
 * (count cells, rectangle, ellipse, polygon, freehand, counting region, undo,
 * redo), the pointer layer that turns clicks and drags into level-0 marks,
 * and the list of marks with their areas, counts, notes and the GeoJSON
 * files.
 *
 * Keys, on the slide or the bar (never in a text field): C, N and X count a
 * Counted, Negative or Excluded cell; Q rectangle, E ellipse, P polygon,
 * L freehand, G counting region; Enter closes a polygon, Backspace takes
 * its last corner back or deletes the selected mark; Escape stops; Ctrl+Z
 * (⌘Z) undoes, Ctrl+Shift+Z or Ctrl+Y redoes. None of them is a key the
 * viewer or the app already uses (W, A, S, D, R, F, J, K, M, [, ], 0, + and
 * - pan, zoom, turn and review; Ctrl+K and ? are the app's).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Circle, Download, Hexagon, Lasso, Redo2, Square, Target, Trash2, Undo2, X as XIcon } from 'lucide-react';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';
import { Select } from '../ui/Input';
import { cn } from '../../lib/ui/cn';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { applyAffine, invertAffine } from '../../lib/pathology/view-transform';
import {
  COUNT_CLASSES,
  MARK_TOOLS,
  NOTE_CODES,
  REGION_MM2_MAX,
  REGION_MM2_MIN,
  REGION_PRESETS,
  addFreehandPoint,
  areaText,
  countAll,
  countsIn,
  dragToLevel0,
  isShape,
  markName,
  markRing,
  measureMark,
  perimeterText,
  regionRadii,
  countsText,
  regionArea,
  shapeLine,
  type CountClass,
  type MarkSettings,
  type MarkTool,
  type NoteCode,
  type ReviewerMark,
} from '../../lib/pathology/reviewer-marks';
import type { Mpp } from '../../lib/pathology/vector-layer';
import type { ReviewerMarks } from './useReviewerMarks';

const ICON = 'h-3.5 w-3.5 stroke-[1.5]';

const TOOL_ICON: Record<MarkTool, ReactNode> = {
  point: <Target className={ICON} />,
  rect: <Square className={ICON} />,
  ellipse: <Circle className={ICON} />,
  polygon: <Hexagon className={ICON} />,
  freehand: <Lasso className={ICON} />,
  region: <span className="text-caption font-medium leading-none">mm²</span>,
};

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');

/** The marker of a class as a small SVG, for buttons and the list. */
function ClassMarker({ cls }: { cls: CountClass }) {
  const m = COUNT_CLASSES.find((c) => c.key === cls)!.marker;
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5">
      {m === 'circle' ? <circle cx="6" cy="6" r="4" /> : m === 'square' ? <rect x="2" y="2" width="8" height="8" /> : <path d="M2 2 L10 10 M10 2 L2 10" />}
    </svg>
  );
}

/**
 * The mark bar: a vertical toolbar at the slide's top left, with the active
 * tool's settings under it. One Tab stop; Up and Down move between tools.
 */
export function PathologyMarkBar({
  settings,
  onSettings,
  marks,
  mpp,
}: {
  settings: MarkSettings;
  onSettings(s: MarkSettings): void;
  marks: ReviewerMarks;
  mpp: Mpp | null;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(0);
  const set = (c: Partial<MarkSettings>) => onSettings({ ...settings, ...c });
  const setRef = useRef(set);
  setRef.current = set;
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Keys on the slide or the bar: the section around the viewer.
  useEffect(() => {
    const section = bar.current?.closest('section');
    if (!section) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isEditable(e.target)) return;
      const k = e.key.toLowerCase();
      const m = marksRef.current;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (k === 'z' && !e.shiftKey) m.undo();
        else if ((k === 'z' && e.shiftKey) || k === 'y') m.redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const cls = COUNT_CLASSES.find((c) => c.shortcut === k);
      const tool = MARK_TOOLS.find((t) => t.key === k && t.tool !== 'point');
      if (cls) setRef.current({ tool: 'point', cls: cls.key });
      else if (tool) setRef.current({ tool: tool.tool });
      else if ((k === 'delete' || k === 'backspace') && m.selected !== null && !settingsRef.current.tool) m.remove(m.selected);
      else return;
      e.preventDefault();
    };
    section.addEventListener('keydown', onKey);
    return () => section.removeEventListener('keydown', onKey);
  }, []);

  const tools = [
    ...MARK_TOOLS.map((t) => ({
      id: t.tool,
      label: t.name,
      title: `${t.name} (${t.tool === 'point' ? 'C, N or X' : t.key.toUpperCase()})`,
      icon: TOOL_ICON[t.tool],
      pressed: settings.tool === t.tool,
      disabled: t.tool === 'region' && !mpp,
      onClick: () => set({ tool: settings.tool === t.tool ? null : t.tool }),
    })),
    { id: 'undo', label: 'Undo', title: 'Undo (Ctrl+Z)', icon: <Undo2 className={ICON} />, disabled: !marks.canUndo, onClick: marks.undo },
    { id: 'redo', label: 'Redo', title: 'Redo (Ctrl+Shift+Z)', icon: <Redo2 className={ICON} />, disabled: !marks.canRedo, onClick: marks.redo },
  ];

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const n = tools.length;
    let next: number;
    if (e.key === 'ArrowDown') next = (focus + 1) % n;
    else if (e.key === 'ArrowUp') next = (focus - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else return;
    e.preventDefault();
    setFocus(next);
    bar.current?.querySelectorAll<HTMLButtonElement>('[data-mark-tool]')[next]?.focus();
  };

  const counts = countAll(marks.marks);
  const region = regionArea(settings);
  const tool = settings.tool;

  return (
    <div className="pointer-events-none absolute left-2 top-2 z-30 flex flex-col items-start gap-1">
      <div
        ref={bar}
        role="toolbar"
        aria-label="Mark tools"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
        className="pointer-events-auto flex flex-col items-center gap-0.5 rounded-md border border-line bg-panel p-0.5 shadow-overlay"
      >
        {tools.map((t, i) => (
          <div key={t.id} className="contents">
            {t.id === 'undo' ? <span aria-hidden="true" className="my-0.5 h-px w-4 bg-line" /> : null}
            <button
              type="button"
              data-mark-tool={t.id}
              aria-label={t.label}
              title={t.disabled && t.id === 'region' ? 'Counting regions need the slide’s µm per pixel (Run › Resolution)' : t.title}
              aria-pressed={'pressed' in t ? t.pressed : undefined}
              disabled={t.disabled}
              tabIndex={i === focus ? 0 : -1}
              onFocus={() => setFocus(i)}
              onClick={t.onClick}
              className={cn(
                'grid h-7 w-7 place-items-center rounded-sm transition-colors motion-reduce:transition-none disabled:opacity-40',
                'pressed' in t && t.pressed
                  ? 'bg-accent-soft text-accent forced-colors:outline forced-colors:outline-1 forced-colors:[outline-color:Highlight]'
                  : 'text-muted hover:bg-hover hover:text-fg'
              )}
            >
              {t.icon}
            </button>
          </div>
        ))}
      </div>
      {tool ? (
        <div
          role="group"
          aria-label={`${MARK_TOOLS.find((t) => t.tool === tool)!.name} settings`}
          className="pointer-events-auto w-64 space-y-2 rounded-md border border-line bg-panel p-2 text-caption shadow-overlay"
        >
          {tool === 'point' ? (
            <>
              <div className="grid grid-cols-3 gap-1">
                {COUNT_CLASSES.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    aria-pressed={settings.cls === c.key}
                    data-count-class={c.key}
                    onClick={() => set({ cls: c.key })}
                    title={`${c.name} (${c.shortcut.toUpperCase()})`}
                    className={cn(
                      'flex h-6 items-center gap-1 rounded-sm border px-1 transition-colors motion-reduce:transition-none',
                      settings.cls === c.key ? 'border-accent bg-accent-soft text-fg' : 'border-line text-muted hover:bg-hover hover:text-fg'
                    )}
                  >
                    <ClassMarker cls={c.key} />
                    <span className="truncate">{c.name}</span>
                    <span className="ml-auto tabular-nums">{counts[c.key]}</span>
                  </button>
                ))}
              </div>
              <p className="text-muted">Click a cell to count it.</p>
            </>
          ) : (
            <>
              {tool === 'region' ? (
                <div className="space-y-1">
                  <label className="flex items-center gap-2 text-muted">
                    <span className="shrink-0">Area</span>
                    <Select
                      aria-label="Region area"
                      value={settings.region}
                      onChange={(e) => set({ region: e.target.value })}
                      className="h-6 min-w-0 flex-1 text-caption"
                    >
                      {REGION_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}, {p.mm2} mm²
                        </option>
                      ))}
                      <option value="custom">Other area</option>
                    </Select>
                  </label>
                  {settings.region === 'custom' ? (
                    <label className="flex items-center gap-2 text-muted">
                      <span className="shrink-0">mm²</span>
                      <input
                        type="number"
                        min={REGION_MM2_MIN}
                        max={REGION_MM2_MAX}
                        step={0.01}
                        value={settings.customMm2}
                        aria-label="Region area in mm²"
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) set({ customMm2: Math.min(REGION_MM2_MAX, Math.max(REGION_MM2_MIN, v)) });
                        }}
                        className="h-6 min-w-0 flex-1 rounded-sm border border-line-control bg-raised px-1.5 text-caption text-fg"
                      />
                    </label>
                  ) : REGION_PRESETS.find((p) => p.id === settings.region)?.note ? (
                    <p className="text-subtle">{REGION_PRESETS.find((p) => p.id === settings.region)!.note}. Field sizes differ between microscopes.</p>
                  ) : null}
                </div>
              ) : null}
              <label className="flex items-center gap-2 text-muted">
                <span className="shrink-0">Note</span>
                <Select
                  aria-label="Note for new shapes"
                  value={settings.note ?? ''}
                  onChange={(e) => set({ note: (e.target.value || null) as NoteCode | null })}
                  className="h-6 min-w-0 flex-1 text-caption"
                >
                  <option value="">No note</option>
                  {NOTE_CODES.map((n) => (
                    <option key={n.code} value={n.code}>
                      {n.label}
                    </option>
                  ))}
                </Select>
              </label>
              <p className="text-muted">
                {tool === 'rect' || tool === 'ellipse'
                  ? 'Drag across the slide.'
                  : tool === 'polygon'
                    ? 'Click each corner. Double-click or Enter to close.'
                    : tool === 'freehand'
                      ? 'Drag round the area.'
                      : `Click to place a circle of ${region.mm2} mm².`}
              </p>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

type Pt = { x: number; y: number };

/**
 * The pointer layer of the mark tools. Active only while a tool is on; the
 * wheel still zooms the slide. It draws the shape being made and the
 * selected mark with its measures; every mark itself is drawn by the viewer.
 */
export function PathologyMarkOverlay({
  viewer,
  settings,
  marks,
  mpp,
  size,
  onStop,
}: {
  viewer(): OsdViewer | null;
  /** Escape with nothing being drawn: put the tool down. */
  onStop(): void;
  settings: MarkSettings;
  marks: ReviewerMarks;
  mpp: Mpp | null;
  /** Level-0 width and height of the slide. */
  size: { width: number; height: number };
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ start: [number, number]; end: [number, number] } | null>(null);
  const [path, setPath] = useState<number[]>([]);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const tool = settings.tool;
  const selected = marks.marks.find((m) => m.id === marks.selected) ?? null;

  // A new tool starts afresh.
  useEffect(() => {
    setDrag(null);
    setPath([]);
  }, [tool]);

  // Re-render each frame while something is drawn here, so it follows pan and zoom.
  const live = !!tool || !!selected;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    let raf = 0;
    const loop = () => {
      setTick((t) => (t + 1) % 1_000_000);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [live]);

  // The wheel zooms the slide under this layer.
  useEffect(() => {
    const el = ref.current;
    if (!el || !tool) return;
    const onWheel = (e: WheelEvent) => {
      const canvas = el.parentElement?.querySelector('.openseadragon-canvas');
      if (!canvas) return;
      e.preventDefault();
      canvas.dispatchEvent(new WheelEvent('wheel', e));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [tool]);

  const local = (e: { clientX: number; clientY: number }): [number, number] | null => {
    const r = ref.current?.getBoundingClientRect();
    return r ? [e.clientX - r.left, e.clientY - r.top] : null;
  };
  const inverse = () => {
    const v = viewer();
    return v ? invertAffine(v.viewTransform()) : null;
  };
  const clamp = (x: number, y: number): Pt => ({ x: Math.min(size.width, Math.max(0, x)), y: Math.min(size.height, Math.max(0, y)) });
  const toLevel0 = (p: [number, number]): Pt | null => {
    const inv = inverse();
    if (!inv) return null;
    const [x, y] = applyAffine(inv, p[0], p[1]);
    return clamp(x, y);
  };
  const onSlide = (p: [number, number]) => !!viewer()?.canvasToLevel0(p[0], p[1]);
  const scale = () => {
    const m = viewer()?.viewTransform();
    return m ? Math.hypot(m.a, m.b) : 1;
  };
  const note = settings.note;

  const closePolygon = useCallback(
    (pts: number[]) => {
      if (pts.length >= 6) marks.add({ kind: 'polygon', pts, freehand: false, note });
      setPath([]);
    },
    [marks, note]
  );

  // Enter closes a polygon, Backspace takes a corner back, Escape stops.
  useEffect(() => {
    const section = ref.current?.closest('section');
    if (!section || !tool) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditable(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') {
        if (path.length || drag) {
          setPath([]);
          setDrag(null);
        } else onStop();
      } else if (e.key === 'Enter' && tool === 'polygon') closePolygon(path);
      else if (e.key === 'Backspace' && tool === 'polygon' && path.length) setPath(path.slice(0, -2));
      else return;
      e.preventDefault();
    };
    section.addEventListener('keydown', onKey);
    return () => section.removeEventListener('keydown', onKey);
  });

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const p = local(e);
    if (!p || !tool) return;
    e.preventDefault();
    // Clicks keep the focus on the slide, so its keys go on working.
    (ref.current?.parentElement?.querySelector('.openseadragon-canvas') as HTMLElement | null)?.focus({ preventScroll: true });
    const q = toLevel0(p);
    if (!q) return;
    if (tool === 'point' || tool === 'region') {
      if (!onSlide(p)) return;
      if (tool === 'point') marks.add({ kind: 'point', cls: settings.cls, x: q.x, y: q.y });
      else if (mpp) {
        const area = regionArea(settings);
        marks.add({ kind: 'ellipse', cx: q.x, cy: q.y, ...regionRadii(area.mm2, mpp), note, region: area });
      }
      return;
    }
    if (tool === 'polygon') {
      // Close on the first corner, or by double-click.
      if (path.length >= 6) {
        const m = viewer()?.viewTransform();
        if (m) {
          const [fx, fy] = applyAffine(m, path[0]!, path[1]!);
          if (Math.hypot(fx - p[0], fy - p[1]) < 8 || e.detail >= 2) {
            closePolygon(path);
            return;
          }
        }
      }
      setPath([...path, q.x, q.y]);
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDrag({ start: p, end: p });
    if (tool === 'freehand') setPath([q.x, q.y]);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = local(e);
    if (!p) return;
    viewer()?.probeAt(p[0], p[1]);
    setHover(p);
    if (!drag) return;
    setDrag({ start: drag.start, end: p });
    if (tool === 'freehand') {
      const q = toLevel0(p);
      if (q) setPath((pts) => addFreehandPoint(pts, q.x, q.y, 2 / scale()));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    const { start, end } = drag;
    setDrag(null);
    if (tool === 'freehand') {
      if (path.length >= 6) marks.add({ kind: 'polygon', pts: path, freehand: true, note });
      setPath([]);
      return;
    }
    if (Math.abs(end[0] - start[0]) < 3 || Math.abs(end[1] - start[1]) < 3) return;
    const inv = inverse();
    if (!inv) return;
    const r = dragToLevel0(inv, start, end);
    const a = clamp(r.x0, r.y0);
    const b = clamp(r.x1, r.y1);
    if (tool === 'rect') marks.add({ kind: 'rect', x0: a.x, y0: a.y, x1: b.x, y1: b.y, note });
    else if (tool === 'ellipse') marks.add({ kind: 'ellipse', cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, rx: (b.x - a.x) / 2, ry: (b.y - a.y) / 2, note });
  };

  // What is drawn here, in screen pixels.
  const m = viewer()?.viewTransform() ?? null;
  const project = (pts: readonly number[]) => {
    if (!m) return '';
    const out: string[] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const [x, y] = applyAffine(m, pts[i]!, pts[i + 1]!);
      out.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return out.join(' ');
  };
  let preview: ReactNode = null;
  if (drag && (tool === 'rect' || tool === 'ellipse')) {
    const [x0, x1] = [Math.min(drag.start[0], drag.end[0]), Math.max(drag.start[0], drag.end[0])];
    const [y0, y1] = [Math.min(drag.start[1], drag.end[1]), Math.max(drag.start[1], drag.end[1])];
    preview =
      tool === 'rect' ? (
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} />
      ) : (
        <ellipse cx={(x0 + x1) / 2} cy={(y0 + y1) / 2} rx={(x1 - x0) / 2} ry={(y1 - y0) / 2} />
      );
  } else if (path.length >= 2) {
    const pts = project(path);
    const tail = tool === 'polygon' && hover ? ` ${hover[0]},${hover[1]}` : '';
    preview = <polyline points={pts + tail} />;
  } else if (tool === 'region' && hover && mpp && m) {
    const area = regionArea(settings);
    const { rx, ry } = regionRadii(area.mm2, mpp);
    const q = toLevel0(hover);
    if (q) preview = <polygon points={project(markRing({ id: 0, kind: 'ellipse', cx: q.x, cy: q.y, rx, ry, note: null }))} strokeDasharray="6 4" />;
  }

  let highlight: ReactNode = null;
  if (selected && m) {
    if (selected.kind === 'point') {
      const [x, y] = applyAffine(m, selected.x, selected.y);
      highlight = <circle cx={x} cy={y} r={9} />;
    } else highlight = <polygon points={project(markRing(selected))} />;
  }
  const label = selected && m ? selectedLabel(selected, marks.marks, mpp, m) : null;

  return (
    <div
      ref={ref}
      data-testid="pathology-mark-overlay"
      className={cn('absolute inset-0 z-10', tool ? 'cursor-crosshair' : 'pointer-events-none')}
      onPointerDown={tool ? onPointerDown : undefined}
      onPointerMove={tool ? onPointerMove : undefined}
      onPointerUp={tool ? onPointerUp : undefined}
      onPointerCancel={tool ? onPointerUp : undefined}
      onPointerLeave={tool ? () => {
        setHover(null);
        viewer()?.probeAt(null);
      } : undefined}
      onDoubleClick={tool === 'polygon' ? () => closePolygon(path) : undefined}
    >
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        <g fill="none" strokeLinejoin="round">
          {highlight ? (
            <g stroke="#000" strokeOpacity={0.7} strokeWidth={5}>
              {highlight}
            </g>
          ) : null}
          {highlight ? (
            <g stroke="#FDE68A" strokeWidth={2} strokeDasharray="5 3">
              {highlight}
            </g>
          ) : null}
          {preview ? (
            <g stroke="#000" strokeOpacity={0.6} strokeWidth={4}>
              {preview}
            </g>
          ) : null}
          {preview ? (
            <g stroke="#FFFFFF" strokeWidth={2}>
              {preview}
            </g>
          ) : null}
        </g>
      </svg>
      {label ? (
        <div
          role="status"
          aria-label="Selected mark"
          className="pointer-events-none absolute rounded-sm border border-line bg-viewer px-2 py-1 text-caption text-fg"
          style={{ left: label.x, top: label.y, transform: 'translate(-50%, -100%)' }}
        >
          {label.text}
        </div>
      ) : null}
    </div>
  );
}

function selectedLabel(sel: ReviewerMark, all: readonly ReviewerMark[], mpp: Mpp | null, m: ReturnType<OsdViewer['viewTransform']>) {
  if (sel.kind === 'point') {
    const [x, y] = applyAffine(m, sel.x, sel.y);
    return { x, y: y - 12, text: markName(sel) };
  }
  const ring = markRing(sel);
  let top = Infinity;
  let sx = 0;
  let n = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const [x, y] = applyAffine(m, ring[i]!, ring[i + 1]!);
    top = Math.min(top, y);
    sx += x;
    n++;
  }
  return { x: sx / Math.max(1, n), y: top - 6, text: shapeLine(sel, all, mpp) };
}

/** The marks on the slide, in the Segment step: counts, each shape's measures and note, and the GeoJSON files. */
export function PathologyMarksPanel({
  marks,
  mpp,
  onExport,
}: {
  marks: ReviewerMarks;
  mpp: Mpp | null;
  /** Save the marks' GeoJSON; resolves true when written. */
  onExport(text: string): Promise<boolean>;
}) {
  const [said, setSaid] = useState<{ tone: 'danger' | 'info'; text: string } | null>(null);
  const counts = countAll(marks.marks);
  const shapes = useMemo(() => marks.marks.filter(isShape), [marks.marks]);
  return (
    <div className="space-y-2 text-body-sm">
      <p className="text-muted">
        Count cells and draw areas with the mark tools at the slide’s top left. Marks are on the Reviewer layer.
      </p>
      <dl className="grid grid-cols-3 gap-1 text-caption" aria-label="Cell counts">
        {COUNT_CLASSES.map((c) => (
          <div key={c.key} className="flex items-center gap-1 rounded-sm border border-line px-1.5 py-1">
            <ClassMarker cls={c.key} />
            <dt className="text-muted">{c.name}</dt>
            <dd className="ml-auto tabular-nums text-fg" data-count={c.key}>
              {counts[c.key]}
            </dd>
          </div>
        ))}
      </dl>
      {!mpp ? <InlineMessage tone="warning">The slide’s µm per pixel is not known: areas are in pixels. Enter it in Run › Resolution.</InlineMessage> : null}
      {shapes.length > 0 ? (
        <ul className="space-y-1" aria-label="Shapes">
          {shapes.map((s) => {
            const me = measureMark(s, mpp);
            const c = countsIn(s, marks.marks);
            const on = marks.selected === s.id;
            return (
              <li key={s.id} data-testid="mark-row" className={cn('space-y-1 rounded-sm border px-2 py-1.5', on ? 'border-accent' : 'border-line')}>
                <div className="flex items-center gap-2">
                  <button type="button" className="flex-1 text-left font-medium text-fg" aria-pressed={on} onClick={() => marks.select(on ? null : s.id)}>
                    {markName(s)}
                  </button>
                  <Button size="xs" variant="ghost" aria-label={`Delete ${markName(s)}`} onClick={() => marks.remove(s.id)}>
                    <XIcon className={ICON} />
                  </Button>
                </div>
                <div className="flex flex-wrap gap-x-3 text-caption text-muted tabular-nums">
                  <span data-testid="mark-area">{areaText(me)}</span>
                  <span data-testid="mark-perimeter">perimeter {perimeterText(me)}</span>
                  <span>{countsText(c)}</span>
                </div>
                <Select
                  aria-label={`Note for ${markName(s)}`}
                  value={s.note ?? ''}
                  onChange={(e) => marks.update(s.id, { note: (e.target.value || null) as NoteCode | null })}
                  className="h-6 w-full text-caption"
                >
                  <option value="">No note</option>
                  {NOTE_CODES.map((n) => (
                    <option key={n.code} value={n.code}>
                      {n.label}
                    </option>
                  ))}
                </Select>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="gap-1.5"
          disabled={marks.marks.length === 0}
          onClick={async () => {
            if (await onExport(marks.exportGeoJson())) {
              marks.saved();
              setSaid({ tone: 'info', text: 'Saved as GeoJSON.' });
            }
          }}
        >
          <Download className={ICON} />
          Save GeoJSON
        </Button>
        <FilePicker
          label="Marks file"
          hideLabel
          chosen={null}
          accept=".geojson,.json"
          testId="marks-import-input"
          buttonLabel="Add from GeoJSON"
          onFiles={(files) => {
            const f = files[0];
            if (!f) return;
            marks
              .importFile(f)
              .then((text) => setSaid({ tone: 'info', text }))
              .catch((e: unknown) => setSaid({ tone: 'danger', text: `Not added. ${(e as Error).message}` }));
          }}
        />
        <Button size="sm" variant="ghost" className="gap-1.5" disabled={marks.marks.length === 0} onClick={marks.clear}>
          <Trash2 className={ICON} />
          Clear marks
        </Button>
      </div>
      <p className="text-caption text-subtle">
        QuPath-style GeoJSON in level-0 pixels. Points keep their class and shapes their note.
      </p>
      {said ? (
        <InlineMessage tone={said.tone === 'danger' ? 'danger' : undefined} role="status">
          {said.text}
        </InlineMessage>
      ) : null}
    </div>
  );
}
