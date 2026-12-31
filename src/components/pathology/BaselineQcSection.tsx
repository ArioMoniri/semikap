import { useEffect, useRef, useState } from 'react';
import { ActionButton, Button } from '../ui/Button';
import { Checkbox, Field, Input } from '../ui/Input';
import { KeyValue } from '../ui/Panel';
import { saveBytes } from '../../lib/fs/filesystem';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { baselineWorker } from '../../lib/pathology/baseline/client';
import { BASELINE_QC_CLASSES, QC_DEFAULTS, QC_OVERLAY_COLOURS, qcFlagsCsv, qcOverlay, type QcReport } from '../../lib/pathology/baseline/qc';
import { runSlideQc, type QcRun } from '../../lib/pathology/baseline/qc-run';
import type { PickedSlide, SlideMetadata } from '../../types';

interface Props {
  viewer(): OsdViewer | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number; y: number } | null;
  /** This section's mask is the one on the slide (the built-in tools share one layer). */
  active: boolean;
  onActivate(): void;
}

const CLASS_WORDS: Record<(typeof BASELINE_QC_CLASSES)[number], string> = {
  'no-tissue': 'Too little tissue',
  blur: 'Blurred tiles',
  'out-of-focus': 'Out of focus',
  fold: 'Fold',
  'pen-mark': 'Pen mark',
  bubble: 'Bubble',
};

const pct = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.01 ? 1 : 0)}%`;
const swatch = (c: readonly number[]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

/**
 * Tissue detection and slide QC (#C1): the built-in classical check. Shows
 * whether the slide is evaluable and why, the share of tissue under each
 * artefact, a mask over the slide, and saves the flags as a QC file for the
 * slide-QC evaluation.
 */
export function BaselineQcSection({ viewer, slide, meta, mpp, active, onActivate }: Props) {
  const [tileSize, setTileSize] = useState(512);
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [run, setRun] = useState<QcRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showMask, setShowMask] = useState(true);
  const [slideId, setSlideId] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  // A new slide: the last check no longer applies.
  useEffect(() => {
    abort.current?.abort();
    setRun(null);
    setError(null);
    setSaved(null);
    setRunning(null);
    viewer()?.setOverlay('baseline', null);
  }, [slide, viewer]);

  useEffect(() => {
    const v = viewer();
    if (!v || !meta || !active) return;
    if (!run || !showMask) {
      v.setOverlay('baseline', null);
      return;
    }
    const rgba = qcOverlay(run.masks, run.report, { width: meta.width, height: meta.height, mppX: 1, mppY: 1 });
    v.setOverlay('baseline', { rgba, width: run.masks.width, height: run.masks.height, level0: { x: 0, y: 0, width: meta.width, height: meta.height }, opacity: 0.8 });
  }, [run, showMask, viewer, meta, active]);

  const reason = !slide || !meta ? 'Open a slide first.' : !mpp ? 'The check needs the slide’s µm per pixel.' : running ? 'Checking…' : null;

  const start = async () => {
    const v = viewer();
    if (!v || !meta || !mpp) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    setSaved(null);
    setRunning({ done: 0, total: 0 });
    try {
      const w = baselineWorker();
      const r = await runSlideQc(
        (x, y, ww, hh, tw, th) => v.readLevel0Region(x, y, ww, hh, tw, th),
        { width: meta.width, height: meta.height, mppX: mpp.x, mppY: mpp.y },
        { masks: (p, s) => w.masks(p, s), sharpness: (p, g, t) => w.sharpness(p, g, t), report: (m, sl, ts, sh, s) => w.report(m, sl, ts, sh, s) },
        { tileSizePx: tileSize, signal: ctrl.signal, onProgress: (done, total) => setRunning({ done, total }) },
      );
      if (!ctrl.signal.aborted) {
        setRun(r);
        onActivate();
      }
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') setError((e as Error).message);
    } finally {
      if (abort.current === ctrl) setRunning(null);
    }
  };

  const save = async () => {
    if (!run) return;
    const csv = qcFlagsCsv(run.report, { slideId: slideId.trim(), unit: 'tile', flagClasses: [...BASELINE_QC_CLASSES] });
    if (await saveBytes(new TextEncoder().encode(csv), 'qc-flags-builtin.csv', 'QC flags (CSV)', '.csv')) setSaved('Saved the QC flags file.');
  };

  return (
    <div className="space-y-2 text-body-sm" data-testid="baseline-qc">
      <p className="text-caption text-muted">
        Finds tissue, pen marks, folds, bubbles and blurred tiles with fixed colour and sharpness rules. A research aid: check the mask on the slide.
      </p>
      <Field label="Tile size (level-0 pixels)" help="The tile grid of the flags file, from the slide’s top-left corner.">
        <Input
          type="number"
          min={64}
          max={8192}
          step={64}
          value={tileSize}
          aria-label="QC tile size in level-0 pixels"
          onChange={(e) => {
            const n = Math.round(Number(e.target.value));
            if (Number.isFinite(n)) setTileSize(Math.min(8192, Math.max(64, n)));
          }}
        />
      </Field>
      <div className="flex items-center gap-2">
        <ActionButton size="sm" variant="primary" disabled={!!reason} reason={reason} onClick={() => void start()}>
          Check slide quality
        </ActionButton>
        {running ? (
          <Button size="sm" variant="ghost" onClick={() => abort.current?.abort()}>
            Stop
          </Button>
        ) : null}
      </div>
      {running && running.total > 0 ? (
        <p role="status" className="text-caption text-muted">
          Measuring sharpness: block {running.done} of {running.total}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
      {run ? <QcSummary report={run.report} /> : null}
      {run ? (
        <>
          <Checkbox
            label="Show the QC mask on the slide"
            checked={showMask && active}
            onChange={(e) => {
              setShowMask(e.target.checked);
              if (e.target.checked) onActivate();
            }}
          />
          {showMask && active ? (
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted" aria-label="QC mask colours">
              {(
                [
                  ['Tissue', QC_OVERLAY_COLOURS.tissue],
                  ['Blurred tile', QC_OVERLAY_COLOURS.blur],
                  ['Fold', QC_OVERLAY_COLOURS.fold],
                  ['Bubble', QC_OVERLAY_COLOURS.bubble],
                  ['Pen mark', QC_OVERLAY_COLOURS.pen],
                ] as const
              ).map(([name, c]) => (
                <li key={name} className="flex items-center gap-1">
                  <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch(c) }} />
                  {name}
                </li>
              ))}
            </ul>
          ) : null}
          <Field label="Slide id for the flags file" help="The slide’s pseudonymous id in the study’s slide list. Not stored.">
            <Input value={slideId} onChange={(e) => setSlideId(e.target.value)} aria-label="Slide id for the QC flags file" />
          </Field>
          <ActionButton size="sm" disabled={!slideId.trim()} reason={!slideId.trim() ? 'Enter the slide id first.' : null} onClick={() => void save()}>
            Save QC flags (CSV)
          </ActionButton>
          {saved ? (
            <p role="status" className="text-caption text-muted">
              {saved}
            </p>
          ) : null}
          <p className="text-caption text-muted">
            One row per tile and flag, on a {run.report.tileSizePx}-pixel grid; choose it as a QC product’s flags in a slide-QC study. The study’s plan must list the classes used and the same tile size.
          </p>
        </>
      ) : null}
    </div>
  );
}

function QcSummary({ report }: { report: QcReport }) {
  const s = report.settings;
  return (
    <div className="space-y-1.5" data-testid="qc-summary">
      <p role="status" data-testid="qc-evaluable" className={`rounded-sm border border-line px-2 py-1 ${report.evaluable ? 'text-fg' : 'bg-danger text-danger'}`}>
        {report.evaluable ? 'Evaluable by these rules.' : 'Not evaluable by these rules.'}
      </p>
      {report.reasons.length ? (
        <ul className="list-disc pl-5 text-caption">
          {report.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : null}
      <KeyValue
        rows={[
          ['Tissue', `${report.tissueMm2.toFixed(2)} mm²`],
          ['Blurred tissue tiles', pct(report.share.blur)],
          ['Fold', pct(report.share.fold)],
          ['Bubble', pct(report.share.bubble)],
          ['Pen mark', pct(report.share.pen)],
          ['Any artefact', pct(report.artefactShare)],
          ['Flags', report.flags.length ? report.flags.map((f) => CLASS_WORDS[f]).join(', ') : 'None'],
        ]}
      />
      <details className="text-caption text-muted">
        <summary className="cursor-pointer">Rules used</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          <li>Evaluable: at least {s.minTissueMm2} mm² of tissue, artefacts on at most {pct(s.maxArtefactShare)} of it, and not out of focus.</li>
          <li>Blurred tile: Laplacian variance over luminance variance below {s.blurBelow}, at 2 µm per pixel (or the slide’s own, if coarser).</li>
          <li>Out of focus: {pct(s.outOfFocusShare)} or more of the tissue tiles blurred.</li>
          <li>Fold: saturation minus value at least {s.foldMargin} above the tissue’s median.</li>
          <li>Pen mark: green to blue hue with saturation of at least {s.penSaturation}, or near-black ink.</li>
          <li>Bubble: a round hole in the tissue with a darker rim.</li>
          <li>A tile is flagged for an artefact on {pct(s.tileArtefactShare)} or more of its tissue.</li>
        </ul>
        <p className="mt-1">Defaults: {JSON.stringify(QC_DEFAULTS) === JSON.stringify(s) ? 'yes' : 'changed'}.</p>
      </details>
    </div>
  );
}
