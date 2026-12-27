/**
 * Detection benchmark sub-panel (doc §5 detection metrics). Import prediction +
 * reference bounding boxes (JSON), pick an IoU match threshold, and see
 * lesion-level sensitivity, false positives per image, mAP, localization error,
 * the FROC curve and its summary score, an operating-point table and the
 * missed lesions — all local.
 */

import { useState } from 'react';
import { Play } from 'lucide-react';
import { parseBoxesJson, type Box } from '../lib/datasets/boxes';
import { detectionMetrics, frocSummary, missedLesionsAt, type DetectionResult } from '../lib/metrics/detection';
import { Scatter } from './plots/Plots';
import { Button } from './ui/Button';
import { EmptyState, EmptyStateActions } from './ui/EmptyState';
import { OptionsSummary } from './ui/OptionsSummary';
import { detectionOptions } from '../lib/ui/options-summary';
import { DETECTION_TEMPLATE } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { count } from '../lib/ui/format';

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

export function BenchmarkDetectionPanel() {
  const [preds, setPreds] = useState<Box[]>([]);
  const [refs, setRefs] = useState<Box[]>([]);
  const [iou, setIou] = useState(0.3);
  const [result, setResult] = useState<DetectionResult | null>(null);
  /** Score threshold of the chosen operating point; null lists lesions missed at every threshold. */
  const [operatingPoint, setOperatingPoint] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadBoxes(f: File | undefined, set: (b: Box[]) => void) {
    setError(null);
    if (!f) return;
    try {
      set(parseBoxesJson(await f.text()));
    } catch (e) {
      setError(`Could not parse boxes: ${(e as Error).message}`);
    }
  }

  function onScore(nextIou = iou) {
    setError(null);
    if (preds.length === 0 || refs.length === 0) {
      setError('Import both prediction and reference boxes first.');
      return;
    }
    const caseIds = [...new Set([...preds, ...refs].map((b) => b.caseId))];
    try {
      setResult(detectionMetrics(preds, refs, caseIds, nextIou));
    } catch (e) {
      setResult(null);
      setError(`Could not score: ${(e as Error).message}`);
      return;
    }
    setOperatingPoint(null);
  }

  const missed = result ? (operatingPoint === null ? result.missed : missedLesionsAt(result, operatingPoint)) : [];
  /** With no reference lesion, sensitivity has no denominator: say so instead of 0. */
  const noRefs = result !== null && result.tp + result.fn === 0;
  const missed3d = missed.some((m) => m.z !== undefined || m.d !== undefined);

  function onIou(v: number) {
    setIou(v);
    if (result) onScore(v);
  }

  const empty = preds.length === 0 && refs.length === 0;
  const pickers = (
    <div className="grid gap-3 sm:grid-cols-2">
      <FilePicker
        label="Predictions"
        accept=".json,application/json"
        help={preds.length ? count(preds.length, 'box', 'boxes') : undefined}
        onFiles={(f) => void loadBoxes(f[0], setPreds)}
      />
      <FilePicker
        label="References"
        accept=".json,application/json"
        help={refs.length ? count(refs.length, 'box', 'boxes') : undefined}
        onFiles={(f) => void loadBoxes(f[0], setRefs)}
      />
    </div>
  );

  return (
    <section className="space-y-2">
      {/* The pickers stay mounted (and keep focus) while the copy around them changes. */}
      {empty && (
        <EmptyState compact title="Score a detector against reference boxes">
          Choose a boxes file of the model&apos;s predictions and one of the reference findings.
        </EmptyState>
      )}
      {pickers}
      {empty && <EmptyStateActions template={{ file: DETECTION_TEMPLATE }} />}
      {!empty &&
        (preds.length > 0 && refs.length > 0 ? (
          <>
            <OptionsSummary id="tasks.detection" settings={detectionOptions({ iou })} onReset={() => onIou(0.3)}>
              <label className="flex items-center gap-2 text-body-sm text-muted">
                <span className="w-24 shrink-0 tabular-nums">IoU ≥ {iou.toFixed(2)}</span>
                <input
                  type="range"
                  min={0.1}
                  max={0.9}
                  step={0.05}
                  value={iou}
                  aria-label="IoU match threshold"
                  onChange={(e) => onIou(Number(e.target.value))}
                  className="flex-1"
                />
              </label>
            </OptionsSummary>
            <Button variant="primary" onClick={() => onScore()}>
              <Play /> Score detection
            </Button>
          </>
        ) : (
          <p className="text-body-sm text-muted">Choose the {preds.length === 0 ? 'predictions' : 'references'} file too.</p>
        ))}

      {result && (
        <>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-body-sm text-muted sm:grid-cols-3">
            <span>Lesion sensitivity <b className="font-semibold tabular-nums text-fg">{noRefs ? 'not estimable (no reference boxes)' : fmt(result.lesionSensitivity)}</b></span>
            <span>False positives per image <b className="font-semibold tabular-nums text-fg">{fmt(result.fpPerImage, 2)}</b></span>
            <span>mAP <span className="tabular-nums text-fg">{fmt(result.meanAp)}</span></span>
            <span>Localisation error <span className="tabular-nums text-fg">{fmt(result.localizationErrorMean, 2)}</span></span>
            <span>TP / FP / FN <span className="tabular-nums text-fg">{result.tp} / {result.fp} / {result.fn}</span></span>
            <span title="Mean lesion sensitivity at 1/8, 1/4, 1/2, 1, 2, 4 and 8 false positives per image">
              FROC score (CPM) <span className="tabular-nums text-fg">{noRefs ? 'not estimable' : fmt(frocSummary(result.froc).cpm)}</span>
            </span>
          </div>
          {preds.every((b) => b.score === undefined) && (
            <p className="text-body-sm text-warning">
              No predicted box has a score, so every box counts as fully confident: FROC is a single operating point
              and mAP cannot rank the boxes. Add a score to each prediction for a full curve.
            </p>
          )}
          {result.froc.length > 0 && (
            <figure className="min-w-0 space-y-1">
              <figcaption className="text-body-sm font-medium text-fg">FROC</figcaption>
              <Scatter
                points={result.froc.map((p) => ({ x: p.fpPerImage, y: p.sensitivity }))}
                xLabel="False positives per image"
                yLabel="Lesion sensitivity"
              />
            </figure>
          )}
          {result.froc.length > 1 && (
            <div className="max-h-56 overflow-auto">
              <Table aria-label="Detection operating points">
                <THead>
                  <tr>
                    <Th numeric>Score at least</Th>
                    <Th numeric>Lesion sensitivity</Th>
                    <Th numeric>False positives per image</Th>
                    <Th>
                      <span className="sr-only">Operating point</span>
                    </Th>
                  </tr>
                </THead>
                <tbody>
                  {[...result.froc]
                    .sort((a, b) => b.scoreThreshold - a.scoreThreshold)
                    .map((p) => (
                      <Tr key={p.scoreThreshold}>
                        <Td numeric>{fmt(p.scoreThreshold, 2)}</Td>
                        <Td numeric>{fmt(p.sensitivity)}</Td>
                        <Td numeric>{fmt(p.fpPerImage, 2)}</Td>
                        <Td>
                          {operatingPoint === p.scoreThreshold ? (
                            <span className="text-body-sm text-muted">Selected</span>
                          ) : (
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label={`Use operating point ${fmt(p.scoreThreshold, 2)}`}
                              onClick={() => setOperatingPoint(p.scoreThreshold)}
                            >
                              Use
                            </Button>
                          )}
                        </Td>
                      </Tr>
                    ))}
                </tbody>
              </Table>
            </div>
          )}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-body-sm font-medium text-fg">
              <span>
                {operatingPoint === null
                  ? `Missed lesions at any threshold, all predictions kept (${missed.length})`
                  : `Missed lesions at score ≥ ${fmt(operatingPoint, 2)} (${missed.length})`}
              </span>
              {operatingPoint !== null && (
                <Button size="xs" variant="ghost" onClick={() => setOperatingPoint(null)}>
                  Show any threshold
                </Button>
              )}
            </div>
            {missed.length > 0 && (
              <div className="max-h-56 overflow-auto">
                <Table aria-label="Missed lesions">
                  <THead>
                    <tr>
                      <Th>Case</Th>
                      <Th numeric>x</Th>
                      <Th numeric>y</Th>
                      {missed3d && <Th numeric>z</Th>}
                      <Th numeric>Width</Th>
                      <Th numeric>Height</Th>
                      {missed3d && <Th numeric>Depth</Th>}
                    </tr>
                  </THead>
                  <tbody>
                    {missed.map((m, i) => (
                      <Tr key={`${m.caseId}-${i}`}>
                        <Td>{m.caseId}</Td>
                        <Td numeric>{m.x}</Td>
                        <Td numeric>{m.y}</Td>
                        {missed3d && <Td numeric>{m.z ?? '-'}</Td>}
                        <Td numeric>{m.w}</Td>
                        <Td numeric>{m.h}</Td>
                        {missed3d && <Td numeric>{m.d ?? '-'}</Td>}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
          </div>
        </>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </section>
  );
}
