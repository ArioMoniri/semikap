/**
 * The compare view (#287 PV6): a second pane on the right half of the slide
 * area, with this slide (on the same tile loader, so its tiles are read
 * once per pane but the file is opened once) or another slide, and its own
 * set of layers. Pan, zoom, turn and mirror follow the first pane while
 * "Move together" is on (lib/pathology/compare.ts); either pane can lead.
 * Off, each pane moves alone; on again, the panes keep the offset they had,
 * so two serial sections can be lined up by hand.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { FlipHorizontal2, RotateCcwSquare, RotateCwSquare, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { createOsdViewer, type OsdViewer } from '../../lib/pathology/osd-viewer';
import { openSlide } from '../../lib/pathology/tilesources/index';
import { NO_OFFSET, follow, lead, linkOf, linkUnits, sameView, type PaneMpp, type ViewLink } from '../../lib/pathology/compare';
import { orientationText, type Orientation, UPRIGHT } from '../../lib/pathology/view-transform';
import type { PickedSlide, TileLoader } from '../../types';

const ICON = 'h-3.5 w-3.5 stroke-[1.5]';

/** What the second pane shows: this slide, on its loader, or another slide. */
export type CompareSource = { kind: 'same'; loader: TileLoader } | { kind: 'other'; slide: PickedSlide };

/** A layer of the first pane that the second can show. */
export interface CompareLayer {
  key: string;
  name: string;
  kind: 'vector' | 'model';
}

export function PathologyComparePane({
  primary,
  source,
  mppA,
  layers,
  layersVersion,
  onClose,
  label = 'Second pane',
  place,
  overlay = false,
}: {
  primary(): OsdViewer | null;
  source: CompareSource;
  /** The first pane's resolution. */
  mppA: PaneMpp | null;
  /** The first pane's layers. */
  layers: readonly CompareLayer[];
  /** Changes when the first pane's layers change, so the copies here follow. */
  layersVersion: unknown;
  onClose(): void;
  /** The pane's name: "Second pane", "Third pane", … (#368). */
  label?: string;
  /** Where the pane sits in the slide area; the right half when not given. */
  place?: CSSProperties;
  /**
   * Laid over the first pane for swipe or flicker (#368): no controls of its
   * own, always moving with the first pane, and it takes no pointer events,
   * so the first pane leads.
   */
  overlay?: boolean;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const pane = useRef<HTMLDivElement | null>(null);
  const [viewer, setViewer] = useState<OsdViewer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sync, setSync] = useState(true);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [orientation, setOrientation] = useState<Orientation>(UPRIGHT);
  const [probe, setProbe] = useState<[number, number] | null>(null);
  const link = useRef<ViewLink>(NO_OFFSET);
  /** The pane the person last used: it leads, the other follows. */
  const leader = useRef<'a' | 'b'>('a');

  // The second viewer: on the first pane's loader, or on another slide's.
  useEffect(() => {
    let v: OsdViewer | null = null;
    let gone = false;
    void (async () => {
      try {
        if (!host.current) return;
        if (source.kind === 'same') v = createOsdViewer({ element: host.current, loader: source.loader, ownsLoader: false });
        else {
          const loader = await openSlide({ bytes: source.slide.bytes, filename: source.slide.name, ...(source.slide.files ? { files: source.slide.files } : {}) });
          if (gone || !host.current) {
            loader.dispose();
            return;
          }
          v = createOsdViewer({ element: host.current, loader });
          if (v.meta.mppX === null && source.slide.mpp !== undefined) v.setCalibration(source.slide.mpp, source.slide.mpp);
        }
        v.onOrientation(setOrientation);
        v.onProbe((p) => setProbe(p ? p.px : null));
        setViewer(v);
      } catch (e) {
        setError((e as Error).message);
      }
    })();
    return () => {
      gone = true;
      v?.destroy();
      setViewer(null);
    };
  }, [source]);

  const mppB: PaneMpp | null =
    source.kind === 'same' ? mppA : viewer && viewer.meta.mppX !== null && viewer.meta.mppY !== null ? { x: viewer.meta.mppX, y: viewer.meta.mppY } : null;
  const mppRef = useRef({ a: mppA, b: mppB });
  mppRef.current = { a: mppA, b: mppB };

  // Which pane leads: the one last pressed, scrolled or typed in.
  useEffect(() => {
    const mark = (e: Event) => {
      leader.current = pane.current?.contains(e.target as Node) ? 'b' : 'a';
    };
    const events = ['pointerdown', 'wheel', 'keydown'] as const;
    for (const t of events) document.addEventListener(t, mark, { capture: true, passive: true });
    return () => {
      for (const t of events) document.removeEventListener(t, mark, { capture: true });
    };
  }, []);

  // Move together: the follower is moved only when it is off its linked view.
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => {
    const a = primary();
    const b = viewer;
    if (!a || !b) return;
    const toB = () => {
      if (!syncRef.current || leader.current !== 'a') return;
      const want = follow(a.getView(), link.current, mppRef.current.a, mppRef.current.b);
      if (!sameView(b.getView(), want)) b.setView(want);
    };
    const toA = () => {
      if (!syncRef.current || leader.current !== 'b') return;
      const want = lead(b.getView(), link.current, mppRef.current.a, mppRef.current.b);
      if (!sameView(a.getView(), want)) a.setView(want);
    };
    const turnB = (o: Orientation) => syncRef.current && b.setOrientation(o);
    const turnA = (o: Orientation) => syncRef.current && a.setOrientation(o);
    // The pane opens at the first pane's place and scale, turned the same way.
    b.setOrientation(a.orientation());
    b.setView(follow(a.getView(), link.current, mppRef.current.a, mppRef.current.b));
    const off = [a.onViewChange(toB), b.onViewChange(toA), a.onOrientation(turnB), b.onOrientation(turnA)];
    return () => off.forEach((f) => f());
  }, [viewer, primary]);

  const setSyncOn = (on: boolean) => {
    const a = primary();
    if (on && a && viewer) {
      // Keep the offset the panes have now; turn the second as the first.
      link.current = linkOf(a.getView(), viewer.getView(), mppA, mppB);
      viewer.setOrientation(a.orientation());
    }
    setSync(on);
  };

  // The layers shown here: copies of the first pane's, set again only when they change.
  const copied = useRef(new Map<string, unknown>());
  useEffect(() => copied.current.clear(), [viewer]);
  const layersKey = layers.map((l) => l.key).join('\u0000');
  const layersRef = useRef(layers);
  layersRef.current = layers;
  useEffect(() => {
    const a = primary();
    const b = viewer;
    if (!a || !b) return;
    for (const l of layersRef.current) {
      if (l.kind === 'vector') {
        const got = shown.has(l.key) ? a.getShapes(l.key) : null;
        if (copied.current.get(l.key) === (got?.shapes ?? null)) continue;
        copied.current.set(l.key, got?.shapes ?? null);
        b.setShapes(l.key, got ? got.shapes : null, got?.style);
      } else {
        const got = shown.has(l.key) ? a.getOverlay('model') : null;
        if (copied.current.get(l.key) === got) continue;
        copied.current.set(l.key, got);
        b.setOverlay('model', got);
      }
    }
  }, [viewer, primary, layersKey, layersVersion, shown]);

  const units = linkUnits(mppA, mppB);
  if (overlay) {
    return (
      <div ref={pane} className="pointer-events-none absolute bg-viewer" style={place ?? { inset: 0 }} data-testid="compare-overlay" aria-label={label} role="region">
        <div ref={host} className="absolute inset-0" data-testid="compare-overlay-viewer" />
        {error ? (
          <div className="absolute bottom-2 right-2 z-20 text-caption">
            <InlineMessage tone="danger">{`The second slide could not be opened. ${error}`}</InlineMessage>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div
      ref={pane}
      className={place ? 'absolute border-line bg-viewer' : 'absolute inset-y-0 right-0 w-1/2 border-l border-line bg-viewer'}
      style={place}
      data-testid="compare-pane"
      aria-label={label}
      role="region"
    >
      <div ref={host} className="absolute inset-0" data-testid="compare-viewer" />
      <div className="pointer-events-none absolute left-2 right-2 top-2 z-20 flex flex-col items-end gap-1">
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2 rounded-md border border-line bg-panel px-2 py-1 text-caption text-fg shadow-overlay">
          <span className="font-medium">{source.kind === 'same' ? 'This slide' : 'Second slide'}</span>
          <Checkbox className="min-h-6 text-caption" checked={sync} onChange={(e) => setSyncOn(e.target.checked)} label="Move together" />
          {!sync ? (
            <span className="flex items-center gap-0.5">
              <Button size="xs" variant="ghost" aria-label="Turn this pane left" title="Turn this pane 90° anticlockwise" onClick={() => viewer?.turn(-1)}>
                <RotateCcwSquare className={ICON} />
              </Button>
              <Button size="xs" variant="ghost" aria-label="Turn this pane right" title="Turn this pane 90° clockwise" onClick={() => viewer?.turn(1)}>
                <RotateCwSquare className={ICON} />
              </Button>
              <Button size="xs" variant="ghost" aria-label="Mirror this pane" title="Mirror this pane left to right" onClick={() => viewer?.mirror()}>
                <FlipHorizontal2 className={ICON} />
              </Button>
            </span>
          ) : null}
          <Button size="xs" variant="ghost" aria-label={`Close the ${label.toLowerCase()}`} onClick={onClose}>
            <X className={ICON} />
          </Button>
        </div>
        {layers.length > 0 ? (
          <fieldset className="pointer-events-auto rounded-sm border border-line bg-panel px-2 py-1 text-caption text-fg shadow-overlay">
            <legend className="sr-only">Layers in this pane</legend>
            <ul className="flex flex-col gap-0.5" aria-label="Layers in this pane">
              {layers.map((l) => (
                <li key={l.key}>
                  <Checkbox
                    className="min-h-6 text-caption"
                    checked={shown.has(l.key)}
                    label={l.name}
                    aria-label={`Show ${l.name} in this pane`}
                    onChange={(e) =>
                      setShown((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(l.key);
                        else n.delete(l.key);
                        return n;
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          </fieldset>
        ) : null}
      </div>
      <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex flex-col items-start gap-1 text-caption">
        {error ? <InlineMessage tone="danger">{`The second slide could not be opened. ${error}`}</InlineMessage> : null}
        {orientation.rotation !== 0 || orientation.mirrored ? (
          <p role="status" aria-label={`${label} orientation`} className="rounded-sm border border-line bg-viewer px-2 py-1 text-muted">
            {orientationText(orientation)}
          </p>
        ) : null}
        {probe ? (
          <p role="status" aria-label={`${label} cursor`} className="rounded-sm border border-line bg-viewer px-2 py-1 tabular-nums text-muted">
            {probe[0].toFixed(0)}, {probe[1].toFixed(0)} px
          </p>
        ) : null}
        {viewer ? (
          <p className="rounded-sm border border-line bg-viewer px-2 py-1 text-muted" data-testid="compare-meta">
            {viewer.meta.width.toLocaleString('en')} × {viewer.meta.height.toLocaleString('en')} px ·{' '}
            {mppB ? `${mppB.x.toFixed(3)}${mppB.y !== mppB.x ? ` × ${mppB.y.toFixed(3)}` : ''} µm/px` : 'resolution unknown'} · linked in {units === 'um' ? 'µm' : 'pixels'}
          </p>
        ) : null}
      </div>
    </div>
  );
}
