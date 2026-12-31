/**
 * Review › Pathology › Run › Runs on this slide (issue #374):
 *
 *  - every model run on the open slide, listed with the model's name, version
 *    and SHA-256; any can be shown again;
 *  - a confidence layer of a run, from its own probabilities;
 *  - the regions to look at first (most positive, or most uncertain; inside
 *    tissue when a tissue run is chosen), stepped through in the viewer;
 *  - two runs compared on a common grid: agreement, Cohen's kappa and a map of
 *    where they differ.
 */

import { useEffect, useMemo, useState } from 'react';
import type { PathologyRunOutput, PickedSlide } from '../../types';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { parsePathologyManifest } from '../../lib/pathology/manifest';
import { runName, useRunHistory, type HistoryRun } from '../../lib/pathology/run-history';
import { MEASURE_NAME, UNCERTAINTY_COLOR, suspiciousRegions, uncertaintyOutput, type RegionScore, type UncertaintyMeasure } from '../../lib/pathology/uncertainty';
import { AGREEMENT_COLORS, compareRuns, labelAt, runLabels, type RunComparison } from '../../lib/pathology/run-compare';
import { Button } from '../ui/Button';
import { Field, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';

interface Props {
  slide: PickedSlide | null;
  getViewer(): OsdViewer | null;
  onResult(out: PathologyRunOutput, model: PathologyModelRecord, opts?: { stay?: boolean; derived?: boolean }): void;
}

const fmt = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');

function classesOf(r: HistoryRun): number {
  const o = r.model.manifest.output;
  return o.type === 'heatmap' ? 2 : Object.keys(o.labels).length;
}

function derivedRecord(r: HistoryRun, name: string, output: PathologyManifest['output']): PathologyModelRecord {
  const m = r.model.manifest;
  return {
    fileName: r.model.fileName,
    bytes: new Uint8Array(0),
    hash: r.model.hash,
    manifest: parsePathologyManifest({ ...m, name, output }),
  };
}

type PathologyManifest = HistoryRun['model']['manifest'];

export function PathologyRunsPanel({ slide, getViewer, onResult }: Props) {
  const all = useRunHistory((s) => s.runs);
  const keepSlide = useRunHistory((s) => s.keepSlide);
  useEffect(() => keepSlide(slide), [slide, keepSlide]);
  const runs = useMemo(() => all.filter((r) => r.slide === slide), [all, slide]);
  const latest = runs.at(-1)?.id ?? 0;

  const [layerOf, setLayerOf] = useState(0);
  const [measure, setMeasure] = useState<UncertaintyMeasure>('entropy');
  const [rankBy, setRankBy] = useState<'positive' | 'uncertainty'>('uncertainty');
  const [tissueOf, setTissueOf] = useState(0);
  const [regions, setRegions] = useState<RegionScore[]>([]);
  const [at, setAt] = useState(-1);
  const [a, setA] = useState(0);
  const [b, setB] = useState(0);
  const [cmp, setCmp] = useState<{ result: RunComparison; names: [string, string] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRegions([]);
    setAt(-1);
    setCmp(null);
  }, [slide]);

  const pick = (id: number) => runs.find((r) => r.id === (id || latest)) ?? null;
  const run = pick(layerOf);

  if (!slide) return <div className="text-body-sm text-muted">Open a slide first.</div>;
  if (runs.length === 0) return <div className="text-body-sm text-muted" data-testid="runs-empty">Run a model on this slide to list it here.</div>;

  const option = (r: HistoryRun) => (
    <option key={r.id} value={r.id}>
      {runName(r)}
    </option>
  );

  function showLayer() {
    if (!run) return;
    setError(null);
    try {
      const out = uncertaintyOutput(run.output, measure, classesOf(run));
      onResult(out, derivedRecord(run, `Uncertainty (${MEASURE_NAME[measure]}) of ${run.model.manifest.name}`, { type: 'heatmap', label: `uncertainty (${MEASURE_NAME[measure]})`, color: UNCERTAINTY_COLOR }), {
        stay: true,
        derived: true,
      });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function findRegions() {
    if (!run) return;
    setError(null);
    try {
      const tissue = tissueOf ? runs.find((r) => r.id === tissueOf) : null;
      const inTissue = tissue
        ? (x: number, y: number) => {
            const l = labelAt(tissue.output, x, y);
            if (l === null) return false;
            return tissue.output.kind === 'heatmap' ? l === 1 : l !== (tissue.output.transparentLabel ?? 0);
          }
        : undefined;
      const found = suspiciousRegions(run.output, { by: rankBy, measure, classes: classesOf(run), k: 10, ...(inTissue ? { inTissue } : {}) });
      setRegions(found);
      setAt(-1);
      if (found.length === 0) setError('No region to show: the run is empty there, or outside tissue.');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function next() {
    if (!regions.length) return;
    const i = (at + 1) % regions.length;
    setAt(i);
    getViewer()?.goToRegion(regions[i]!.rect, 1);
  }

  function compare() {
    const ra = pick(a);
    const rb = runs.find((r) => r.id === b) ?? runs.at(-2) ?? null;
    setError(null);
    setCmp(null);
    if (!ra || !rb || ra.id === rb.id) return setError('Choose two different runs.');
    try {
      const result = compareRuns({ output: ra.output, labels: runLabels(ra.model.manifest) }, { output: rb.output, labels: runLabels(rb.model.manifest) });
      const slideMpp = ra.output.slideMpp ?? { x: 0, y: 0 };
      const map = { ...result.map, mpp: result.cell.width * slideMpp.x, slideMpp, provider: ra.output.provider, attempted: [], durationMs: 0 };
      const labels: Record<number, string> = result.mode === 'positive' ? { 0: 'agree', 1: `only ${ra.model.manifest.name}`, 2: `only ${rb.model.manifest.name}` } : { 0: 'agree', 1: 'differ' };
      onResult(map, derivedRecord(ra, `Agreement of ${ra.model.manifest.name} and ${rb.model.manifest.name}`, { type: 'segmentation', labels, colors: AGREEMENT_COLORS, transparentLabel: 0 }), { stay: true, derived: true });
      setCmp({ result, names: [runName(ra), runName(rb)] });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-3" data-testid="pathology-runs">
      <ul className="space-y-1 text-body-sm" data-testid="runs-list">
        {runs.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">
              <span className="text-fg">{runName(r)}</span> <span className="text-muted">{r.output.kind}</span>
            </span>
            <Button size="xs" variant="ghost" onClick={() => onResult(r.output, { ...r.model, bytes: new Uint8Array(0) }, { stay: true, derived: true })}>
              Show
            </Button>
          </li>
        ))}
      </ul>

      <div className="space-y-2">
        <Field label="Run">
          <Select value={layerOf || latest} onChange={(e) => setLayerOf(Number(e.target.value))} data-testid="runs-layer-run">
            {runs.map(option)}
          </Select>
        </Field>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Uncertainty">
            <Select value={measure} onChange={(e) => setMeasure(e.target.value as UncertaintyMeasure)} className="w-40" data-testid="runs-measure">
              <option value="entropy">Entropy</option>
              <option value="margin">Margin</option>
              <option value="least-confidence">Least confidence</option>
            </Select>
          </Field>
          <Button size="xs" onClick={showLayer} data-testid="runs-show-layer">
            Show confidence layer
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Look first at">
            <Select value={rankBy} onChange={(e) => setRankBy(e.target.value as 'positive' | 'uncertainty')} className="w-40" data-testid="runs-rank">
              <option value="uncertainty">Most uncertain</option>
              <option value="positive">Most positive</option>
            </Select>
          </Field>
          <Field label="Inside tissue of">
            <Select value={tissueOf} onChange={(e) => setTissueOf(Number(e.target.value))} className="w-44" data-testid="runs-tissue">
              <option value={0}>Anywhere</option>
              {runs.map(option)}
            </Select>
          </Field>
          <Button size="xs" onClick={findRegions} data-testid="runs-find">
            Find regions
          </Button>
        </div>
        {regions.length > 0 && (
          <div className="flex items-center gap-2 text-body-sm" data-testid="runs-regions">
            <Button size="xs" onClick={next} data-testid="runs-next">
              Next suspicious region
            </Button>
            <span className="text-muted" data-testid="runs-region-at">
              {at < 0 ? `${regions.length} regions, best first` : `Region ${at + 1} of ${regions.length}, score ${fmt(regions[at]!.score)}`}
            </span>
          </div>
        )}
      </div>

      {runs.length >= 2 && (
        <div className="space-y-2" data-testid="runs-compare">
          <div className="grid grid-cols-2 gap-2">
            <Field label="First">
              <Select value={a || latest} onChange={(e) => setA(Number(e.target.value))} data-testid="runs-a">
                {runs.map(option)}
              </Select>
            </Field>
            <Field label="Second">
              <Select value={b || (runs.at(-2)?.id ?? 0)} onChange={(e) => setB(Number(e.target.value))} data-testid="runs-b">
                {runs.map(option)}
              </Select>
            </Field>
          </div>
          <Button size="xs" onClick={compare} data-testid="runs-compare-go">
            Compare
          </Button>
          {cmp && (
            <div className="space-y-1 text-body-sm" data-testid="runs-comparison">
              <div>
                {cmp.result.n} cells of {Math.round(cmp.result.cell.width)} × {Math.round(cmp.result.cell.height)} px compared ({cmp.result.mode === 'positive' ? 'positive or not' : 'by label'}):
                agreement {fmt(cmp.result.agreement)}, Cohen&apos;s kappa {fmt(cmp.result.kappa.kappa)} (95 % {fmt(cmp.result.kappa.low)} to {fmt(cmp.result.kappa.high)}).
              </div>
              <table className="text-caption">
                <thead>
                  <tr>
                    <th className="pr-2 text-left font-normal text-muted">first \ second</th>
                    {cmp.result.categories.map((c) => (
                      <th key={c} className="pr-2 text-right font-normal text-muted">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cmp.result.table.map((row, i) => (
                    <tr key={i}>
                      <td className="pr-2 text-muted">{cmp.result.categories[i]}</td>
                      {row.map((v, j) => (
                        <td key={j} className="pr-2 text-right tabular-nums">
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="text-caption text-muted">
                First: {cmp.names[0]}. Second: {cmp.names[1]}. The map shows red where only the first says positive and blue where only the second does.
              </div>
            </div>
          )}
        </div>
      )}
      {error && <InlineMessage tone="warning">{error}</InlineMessage>}
    </div>
  );
}
