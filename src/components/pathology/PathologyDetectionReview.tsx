/**
 * Review a product's detections on the slide (#370), in Open › Review
 * detections: a class list with colours and markers, the reader's name (kept
 * on this device only), and a review that goes to each detection or region of
 * a product layer in turn. Accept, reject or relabel it, by key or button;
 * every decision is a change with who and when, undo puts the last one back,
 * and the changes are saved as their own file.
 *
 * Keys, while focus is in the review: A accept, X reject, 1 to 9 relabel to
 * that class, N next, P previous, Shift+N next not decided, U undo.
 *
 * Decisions are kept beside the overlay: the overlay file, the detections and
 * any study's results are never changed. A relabelled or accepted detection
 * is drawn with its class's colour and marker.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { downloadBlob } from '../../lib/ui/download';
import { NO_IDENTIFIERS_HINT } from '../../lib/ui/identifiers';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { ShapeIndex, type Marker, type PackedShapes } from '../../lib/pathology/vector-layer';
import {
  CURRENT_STYLE,
  DEFAULT_CLASSES,
  DetectionReview,
  MAX_CLASSES,
  classListFile,
  newClass,
  parseClassList,
  reviewFile,
  type Decision,
  type ReviewClass,
} from '../../lib/pathology/detection-review';
import type { SlideOverlays } from './useSlideOverlays';

const READER_KEY = 'tamias.pathology.reader';
const MARKERS: Marker[] = ['circle', 'square', 'diamond', 'triangle'];
const CURRENT = 'review-current';
const classKey = (i: number) => `review-class-${i}`;

/** Packed shapes of boxes or points, for the review's own layers. */
function packed(boxes: number[], points: number[]): { packed: PackedShapes; grid: ReturnType<ShapeIndex['parts']> } {
  const nb = boxes.length / 4;
  const np = points.length / 2;
  const bounds = new Float64Array(4 * (nb + np));
  bounds.set(boxes, 0);
  for (let k = 0; k < np; k++) bounds.set([points[2 * k]!, points[2 * k + 1]!, points[2 * k]!, points[2 * k + 1]!], 4 * (nb + k));
  const p: PackedShapes = {
    count: nb + np,
    boxes: Float32Array.from(boxes),
    points: Float32Array.from(points),
    polygons: 0,
    polyRings: Uint32Array.from([0]),
    ringStart: Uint32Array.from([0]),
    coords: new Float32Array(0),
    bounds,
    notShown: { otherImage: 0, shape: 0 },
  };
  return { packed: p, grid: new ShapeIndex(p).parts() };
}

const describe = (d: Decision | null, classes: readonly ReviewClass[]) =>
  !d ? 'Not decided' : d.action === 'accept' ? 'Accepted' : d.action === 'reject' ? 'Rejected' : `Relabelled as ${classes[d.cls]?.name ?? `class ${d.cls + 1}`}`;

export function PathologyDetectionReview({ overlays, viewer }: { overlays: SlideOverlays; viewer(): OsdViewer | null }) {
  const [classes, setClasses] = useState<ReviewClass[]>(() => [...DEFAULT_CLASSES]);
  const [classError, setClassError] = useState<string | null>(null);
  const [reader, setReader] = useState(() => {
    try {
      return localStorage.getItem(READER_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const products = overlays.layers.filter((l) => l.key !== 'reference' && l.status === 'shown');
  const [layerKey, setLayerKey] = useState<string>('');
  const [review, setReview] = useState<{ key: string; r: DetectionReview } | null>(null);
  const [at, setAt] = useState(0);
  // Bumped on each decision, so what is drawn follows the review.
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const bump = () => setVersion((v) => v + 1);
  const panel = useRef<HTMLDivElement | null>(null);

  const key = layerKey || products[0]?.key || '';
  const name = products.find((l) => l.key === key)?.name ?? '';
  const boxes = review ? overlays.items(review.key) : null;

  const saveReader = (v: string) => {
    setReader(v);
    try {
      localStorage.setItem(READER_KEY, v);
    } catch {
      /* storage not available: the name lasts this session */
    }
  };

  // The current detection: framed in the view, and outlined.
  useEffect(() => {
    const v = viewer();
    if (!v || !review || !boxes || review.r.count === 0) return;
    const [x0, y0, x1, y1] = [boxes[4 * at]!, boxes[4 * at + 1]!, boxes[4 * at + 2]!, boxes[4 * at + 3]!];
    const pad = Math.max(6, 0.15 * Math.max(x1 - x0, y1 - y0));
    v.setShapes(CURRENT, packed([x0 - pad, y0 - pad, x1 + pad, y1 + pad], []), CURRENT_STYLE);
    v.goToRegion({ x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }, 1.5);
  }, [viewer, review, boxes, at]);

  // Decided detections drawn in their class's colour and marker: relabelled ones in
  // their new class, accepted ones in class 1; rejected ones are not drawn.
  const drawClasses = useCallback(() => {
    const v = viewer();
    if (!v || !review || !boxes) return;
    const per: number[][] = classes.map(() => []);
    for (const { item, decision } of review.r.decided()) {
      const c = decision.action === 'relabel' ? decision.cls : decision.action === 'accept' ? 0 : -1;
      if (c < 0 || !per[c]) continue;
      per[c]!.push((boxes[4 * item]! + boxes[4 * item + 2]!) / 2, (boxes[4 * item + 1]! + boxes[4 * item + 3]!) / 2);
    }
    classes.forEach((c, i) => v.setShapes(classKey(i), per[i]!.length ? packed([], per[i]!) : null, { color: c.color, lineDash: '', lineWidth: 2, marker: c.marker }));
    for (let i = classes.length; i < MAX_CLASSES; i++) v.setShapes(classKey(i), null);
  }, [viewer, review, boxes, classes]);
  // `version` changes with each decision in `review`, which is changed in place.
  useEffect(drawClasses, [drawClasses, version]);

  // The review's layers go with the review.
  useEffect(
    () => () => {
      const v = viewer();
      v?.setShapes(CURRENT, null);
      for (let i = 0; i < MAX_CLASSES; i++) v?.setShapes(classKey(i), null);
    },
    [viewer, review],
  );

  const start = () => {
    setError(null);
    const b = overlays.items(key);
    if (!b) return setError('Open a product overlay first.');
    setReview({ key, r: new DetectionReview(b.length / 4) });
    setAt(0);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('[data-review-accept]')?.focus());
  };

  const decide = (d: Decision | null) => {
    if (!review) return;
    try {
      setError(null);
      review.r.decide(at, d, reader);
      bump();
      const n = review.r.next(at, 1);
      if (n !== null) setAt(n);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const undo = () => {
    const c = review?.r.undo(reader);
    if (c) {
      setAt(c.item);
      bump();
    }
  };
  const step = (dir: 1 | -1, open = false) => {
    const n = review?.r.next(at, dir, open);
    if (n !== null && n !== undefined) setAt(n);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!review || (e.target as HTMLElement).closest('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'a') decide({ action: 'accept' });
    else if (k === 'x') decide({ action: 'reject' });
    else if (k === 'n') step(1, e.shiftKey);
    else if (k === 'p') step(-1);
    else if (k === 'u') undo();
    else if (/^[1-9]$/.test(k) && Number(k) <= classes.length) decide({ action: 'relabel', cls: Number(k) - 1 });
    else return;
    e.preventDefault();
  };

  const summary = review?.r.summary();
  const current = review?.r.decision(at) ?? null;
  const recent = review ? review.r.changes.slice(-5).reverse() : [];

  return (
    <div ref={panel} className="space-y-3 text-body-sm" onKeyDown={onKey} data-testid="detection-review">
      <fieldset className="space-y-1.5">
        <legend className="mb-1 font-medium text-fg">Classes</legend>
        <ul className="space-y-1" aria-label="Classes">
          {classes.map((c, i) => (
            <li key={i} className="flex items-center gap-1.5">
              <span className="w-4 text-right tabular-nums text-muted" aria-hidden="true">
                {i + 1}
              </span>
              <Input
                aria-label={`Class ${i + 1} name`}
                value={c.name}
                className="h-7 min-w-0 flex-1"
                onChange={(e) => setClasses((cs) => cs.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))}
              />
              <input
                type="color"
                aria-label={`Class ${i + 1} colour`}
                value={c.color}
                className="h-7 w-8 cursor-pointer rounded-sm border border-line bg-transparent"
                onChange={(e) => setClasses((cs) => cs.map((x, k) => (k === i ? { ...x, color: e.target.value } : x)))}
              />
              <Select
                aria-label={`Class ${i + 1} marker`}
                value={c.marker}
                className="h-7 w-24"
                onChange={(e) => setClasses((cs) => cs.map((x, k) => (k === i ? { ...x, marker: e.target.value as Marker } : x)))}
              >
                {MARKERS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="secondary" disabled={classes.length >= MAX_CLASSES} onClick={() => setClasses((cs) => [...cs, newClass(cs)])}>
            Add class
          </Button>
          <Button size="xs" variant="ghost" onClick={() => downloadBlob('class-list.json', new Blob([classListFile(classes)], { type: 'application/json' }))}>
            Save list
          </Button>
          <FilePicker
            label="Class list file"
            hideLabel
            chosen={null}
            accept=".json"
            testId="class-list-input"
            buttonLabel="Load list"
            onFiles={(files) => {
              const f = files[0];
              if (!f) return;
              void f.text().then((t) => {
                try {
                  setClasses(parseClassList(t));
                  setClassError(null);
                } catch (e) {
                  setClassError((e as Error).message);
                }
              });
            }}
          />
        </div>
        {classError ? <InlineMessage tone="danger">{classError}</InlineMessage> : null}
      </fieldset>

      <Field label="Reader" help={`Recorded with each decision, kept on this device only. ${NO_IDENTIFIERS_HINT}`}>
        <Input value={reader} onChange={(e) => saveReader(e.target.value)} placeholder="Your name or initials" className="h-7" />
      </Field>

      {products.length === 0 ? (
        <p className="text-muted">Open a product overlay above to review its detections.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          {products.length > 1 ? (
            <Field label="Layer">
              <Select value={key} onChange={(e) => setLayerKey(e.target.value)} className="h-7">
                {products.map((l) => (
                  <option key={l.key} value={l.key}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Button size="sm" variant="secondary" onClick={start}>
            {review ? `Start again on ${name}` : `Review ${name}`}
          </Button>
        </div>
      )}

      {review && summary ? (
        <section className="space-y-2 rounded-sm border border-line p-2" aria-label="Detection review">
          <p className="font-medium text-fg" role="status" aria-label="Current detection">
            {review.r.count === 0 ? 'This layer has no detections.' : `Detection ${at + 1} of ${review.r.count}: ${describe(current, classes)}`}
          </p>
          {review.r.count > 0 ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                <Button size="xs" variant="secondary" data-review-accept="" aria-keyshortcuts="A" onClick={() => decide({ action: 'accept' })}>
                  Accept (A)
                </Button>
                <Button size="xs" variant="secondary" aria-keyshortcuts="X" onClick={() => decide({ action: 'reject' })}>
                  Reject (X)
                </Button>
                {classes.slice(0, 9).map((c, i) => (
                  <Button key={i} size="xs" variant="ghost" aria-keyshortcuts={String(i + 1)} onClick={() => decide({ action: 'relabel', cls: i })}>
                    <span aria-hidden="true" className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: c.color }} />
                    {`${c.name} (${i + 1})`}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="xs" variant="ghost" aria-keyshortcuts="P" onClick={() => step(-1)}>
                  Previous (P)
                </Button>
                <Button size="xs" variant="ghost" aria-keyshortcuts="N" onClick={() => step(1)}>
                  Next (N)
                </Button>
                <Button size="xs" variant="ghost" aria-keyshortcuts="Shift+N" onClick={() => step(1, true)}>
                  Next not decided
                </Button>
                <Button size="xs" variant="ghost" aria-keyshortcuts="U" disabled={!review.r.canUndo()} onClick={undo}>
                  Undo (U)
                </Button>
              </div>
            </>
          ) : null}
          {error ? <InlineMessage tone="danger">{error}</InlineMessage> : null}
          <p className="text-caption text-muted" role="status" aria-label="Review summary">
            {`${summary.accepted} accepted, ${summary.rejected} rejected, ${summary.relabelled} relabelled, ${summary.open} not decided.`}
          </p>
          {recent.length > 0 ? (
            <ol className="space-y-0.5 text-caption text-muted" aria-label="Changes">
              {recent.map((c, i) => (
                <li key={`${review.r.changes.length}-${i}`}>
                  {`Detection ${c.item + 1}: ${describe(c.before, classes)} → ${describe(c.after, classes)}, ${c.author}, ${new Date(c.at).toLocaleString()}`}
                </li>
              ))}
            </ol>
          ) : null}
          <Button
            size="xs"
            variant="secondary"
            disabled={review.r.changes.length === 0}
            onClick={() => downloadBlob(`detection-review-${name.toLowerCase().replace(/\s+/g, '-')}.json`, new Blob([reviewFile(review.r, name, classes)], { type: 'application/json' }))}
          >
            Save the review
          </Button>
          <p className="text-caption text-subtle">The overlay file, its detections and any study's results are not changed.</p>
        </section>
      ) : null}
    </div>
  );
}
