/**
 * The reviewer's marks on the open slide (#287 PV3): counted points, shapes
 * and fixed-area regions, with undo and redo, drawn on the Reviewer layer.
 *
 * - Marks are drawn by the viewer as vector layers (vector-layer.ts), inside
 *   its frame budget and through the one view transform, so they follow
 *   turns and mirroring and are in the view PNG. Shapes are one layer, and
 *   each point class is a layer of its own, with its own marker shape.
 * - The Reviewer layer's show or hide and opacity (the layer panel) apply to
 *   the marks as to the brush.
 * - Marks are work: leaving the page asks first while some are not saved.
 *   They go with the slide when another one opens.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { OsdViewer, VectorStyle } from '../../lib/pathology/osd-viewer';
import { ShapeIndex, packFindings, type Mpp } from '../../lib/pathology/vector-layer';
import {
  COUNT_CLASSES,
  REVIEWER_DRAW_KEY,
  commit,
  emptyHistory,
  marksForDrawing,
  marksFromFindings,
  marksToGeoJson,
  nextMarkId,
  redo as redoHistory,
  undo as undoHistory,
  type CountClass,
  type MarkHistory,
  type NewMark,
  type ReviewerMark,
} from '../../lib/pathology/reviewer-marks';
import { readOverlayFile, type OverlaySlide } from '../../lib/pathology/vector-load';
import type { LayerLook } from '../../lib/pathology/layers';
import { PATHOLOGY_WORK, markWorkSaved, registerWorkProbe } from '../../lib/state/unsaved-work';
import type { PickedSlide, SlideMetadata } from '../../types';
import type { MppSource } from '../../lib/pathology/mpp-source';

/** The viewer's layer keys for the marks. */
const MARK_LAYER_KEYS = ['reviewer-shapes', ...COUNT_CLASSES.map((c) => `reviewer-${c.key}`)] as const;

/** White with a dark edge: told from the reference and every product under deuteranopia and protanopia (ΔE ≥ 37). */
const REVIEWER_COLOUR = '#FFFFFF';

const shapeStyle: VectorStyle = { color: REVIEWER_COLOUR, lineDash: '', lineWidth: 2, marker: 'circle' };
const pointStyle = (cls: CountClass): VectorStyle => ({ ...shapeStyle, marker: COUNT_CLASSES.find((c) => c.key === cls)!.marker });

export interface ReviewerMarks {
  marks: readonly ReviewerMark[];
  canUndo: boolean;
  canRedo: boolean;
  /** Add marks (ids are given here), or change them; one undo step each. */
  add(m: NewMark): void;
  update(id: number, change: Partial<ReviewerMark>): void;
  remove(id: number): void;
  clear(): void;
  undo(): void;
  redo(): void;
  /** Read a GeoJSON file through the one GeoJSON reader and add its marks. Resolves with a line to show. */
  importFile(file: File): Promise<string>;
  /** The marks as GeoJSON text, and mark them saved. */
  exportGeoJson(): string;
  /** Mark the marks saved (after the file was written). */
  saved(): void;
  selected: number | null;
  select(id: number | null): void;
}

export function useReviewerMarks(
  viewer: () => OsdViewer | null,
  slide: PickedSlide | null,
  meta: SlideMetadata | null,
  mpp: { x: number; y: number; source: MppSource } | null,
  look: LayerLook,
): ReviewerMarks {
  const [history, setHistory] = useState<MarkHistory>(emptyHistory);
  const [selected, setSelected] = useState<number | null>(null);
  const version = useRef(0);
  const marks = history.present;
  const marksRef = useRef(marks);
  marksRef.current = marks;

  // A new slide: its viewer has no marks.
  useEffect(() => {
    setHistory(emptyHistory());
    setSelected(null);
  }, [slide]);

  const change = useCallback((f: (m: readonly ReviewerMark[]) => readonly ReviewerMark[]) => {
    version.current++;
    setHistory((h) => commit(h, f(h.present)));
  }, []);

  // Draw: one packed layer for the shapes, one per point class.
  const lookRef = useRef(look);
  lookRef.current = look;
  useEffect(() => {
    const v = viewer();
    if (!v || !meta) return;
    const d = marksForDrawing(marks, [meta.width, meta.height]);
    const target = { slideKey: REVIEWER_DRAW_KEY, mppX: null, mppY: null };
    const layers: [string, typeof d.shapes, VectorStyle][] = [
      ['reviewer-shapes', d.shapes, shapeStyle],
      ...COUNT_CLASSES.map((c) => [`reviewer-${c.key}`, d.points[c.key], pointStyle(c.key)] as [string, typeof d.shapes, VectorStyle]),
    ];
    for (const [key, findings, style] of layers) {
      if (findings.length === 0) {
        v.setShapes(key, null);
        continue;
      }
      const packed = packFindings(findings, target);
      v.setShapes(key, { packed, grid: new ShapeIndex(packed).parts() }, style);
      v.setLayerLook(key, lookRef.current);
    }
  }, [marks, meta, viewer, slide]);

  // The Reviewer layer's look, from the layer panel.
  useEffect(() => {
    const v = viewer();
    for (const key of MARK_LAYER_KEYS) v?.setLayerLook(key, look);
  }, [look, viewer]);

  // Leaving or reloading asks first while marks are not saved.
  useEffect(() => {
    if (!slide || marks.length === 0) return;
    const sig = `${version.current}`;
    return registerWorkProbe(() => [{ key: PATHOLOGY_WORK.marks, signature: sig }]);
  }, [slide, marks]);

  const add = useCallback((m: NewMark) => change((ms) => [...ms, { ...m, id: nextMarkId(ms) } as ReviewerMark]), [change]);
  const update = useCallback(
    (id: number, c: Partial<ReviewerMark>) => change((ms) => ms.map((m) => (m.id === id ? ({ ...m, ...c, id, kind: m.kind } as ReviewerMark) : m))),
    [change],
  );
  const remove = useCallback(
    (id: number) => {
      change((ms) => ms.filter((m) => m.id !== id));
      setSelected((s) => (s === id ? null : s));
    },
    [change],
  );
  const clear = useCallback(() => {
    change(() => []);
    setSelected(null);
  }, [change]);
  const undo = useCallback(() => {
    version.current++;
    setHistory(undoHistory);
  }, []);
  const redo = useCallback(() => {
    version.current++;
    setHistory(redoHistory);
  }, []);

  const importFile = useCallback(
    async (file: File): Promise<string> => {
      if (!slide || !meta) return 'Open a slide first.';
      const target: OverlaySlide = {
        slideKey: 'reviewer-import',
        width: meta.width,
        height: meta.height,
        mppX: mpp?.x ?? null,
        mppY: mpp?.y ?? null,
        mppSource: mpp?.source ?? 'manual',
        format: slide.format,
      };
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = await readOverlayFile({ kind: 'file', bytes, name: file.name, units: 'px', reference: false, slide: target });
      const r = marksFromFindings(read.findings, nextMarkId(marksRef.current));
      if (r.marks.length) change((ms) => [...ms, ...r.marks]);
      const got = r.marks.length;
      const notes: string[] = [];
      if (r.otherClass) notes.push(`${r.otherClass} point${r.otherClass === 1 ? ' had another class and was' : 's had another class and were'} read as Counted.`);
      if (r.holes) notes.push(`${r.holes} hole${r.holes === 1 ? ' was' : 's were'} left out.`);
      if (r.skipped) notes.push(`${r.skipped} shape${r.skipped === 1 ? ' was' : 's were'} left out: not a point or an area.`);
      const said = notes.join(' ');
      const issues = read.issues.map((i) => i.text).join(' ');
      return [`${got} mark${got === 1 ? '' : 's'} added.`, said, issues].filter(Boolean).join(' ');
    },
    [slide, meta, mpp, change],
  );

  const exportGeoJson = useCallback(() => JSON.stringify(marksToGeoJson(marks, mpp ? ({ x: mpp.x, y: mpp.y } as Mpp) : null), null, 1), [marks, mpp]);
  const saved = useCallback(() => markWorkSaved(PATHOLOGY_WORK.marks), []);

  return {
    marks,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    add,
    update,
    remove,
    clear,
    undo,
    redo,
    importFile,
    exportGeoJson,
    saved,
    selected,
    select: setSelected,
  };
}
