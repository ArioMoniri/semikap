import { useEffect, useMemo, useState } from 'react';
import { ActionButton } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { Field, Input, Select } from '../ui/Input';
import { KeyValue } from '../ui/Panel';
import { Segmented } from '../ui/Tabs';
import { saveBytes } from '../../lib/fs/filesystem';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import type { CellsRun } from '../../lib/pathology/baseline/cells-run';
import {
  allred,
  cellsFromGeoJson,
  hotspot,
  hScore,
  inCircle,
  ki67Index,
  membraneScore,
  mitosesPerArea,
  pdl1Scores,
  slideScoreCsv,
  type Circle,
  type Fraction,
  type Hotspot,
  type ScoreCell,
} from '../../lib/pathology/baseline/scores';
import type { PickedSlide, SlideMetadata } from '../../types';

interface Props {
  viewer(): OsdViewer | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number; y: number } | null;
  /** The built-in cells, when found. */
  cells: CellsRun | null;
  active: boolean;
  onActivate(): void;
}

type Kind = 'ki67' | 'hscore' | 'allred' | 'membrane' | 'pdl1' | 'mitoses';
const KINDS: { id: Kind; label: string }[] = [
  { id: 'ki67', label: 'Ki-67 index' },
  { id: 'hscore', label: 'H-score' },
  { id: 'allred', label: 'Allred' },
  { id: 'membrane', label: 'Membrane 0 to 3+' },
  { id: 'pdl1', label: 'TPS and CPS' },
  { id: 'mitoses', label: 'Mitoses per area' },
];

/** Fixed areas in mm², never in fields (a field's size depends on the microscope). */
const AREAS = [
  { mm2: 1.96, name: 'Breast mitoses' },
  { mm2: 1.6, name: 'Meningioma' },
  { mm2: 2, name: 'Neuroendocrine' },
  { mm2: 5, name: 'GIST' },
  { mm2: 0.5, name: 'Small hotspot' },
];

const pct = (f: Fraction) => (f.percent === null ? 'n/a' : `${f.percent.toFixed(1)}% (${f.numerator} of ${f.denominator})`);
const num = (v: number | null, d = 1) => (v === null ? 'n/a' : v.toFixed(d));

/** A ring of the circle as an RGBA picture over its bounding box. */
function ringOverlay(c: Circle): { rgba: Uint8ClampedArray; width: number; height: number; level0: { x: number; y: number; width: number; height: number } } {
  const side = 512;
  const w = side;
  const h = Math.max(1, Math.round((side * c.ry) / c.rx));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - w / 2) / (w / 2);
      const dy = (y + 0.5 - h / 2) / (h / 2);
      const r = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(r - 0.99) > 0.012) continue;
      const i = (y * w + x) * 4;
      out[i] = 0;
      out[i + 1] = 230;
      out[i + 2] = 255;
      out[i + 3] = 255;
    }
  return { rgba: out, width: w, height: h, level0: { x: c.cx - c.rx, y: c.cy - c.ry, width: 2 * c.rx, height: 2 * c.ry } };
}

/**
 * Biomarker score panels (#C3), from the built-in cells or an imported cell
 * file: each score with its formula and its counts, a hotspot suggestion,
 * and the score saved as a slide score file a study reads.
 */
export function BaselineScoresSection({ viewer, slide, meta, mpp, cells, active, onActivate }: Props) {
  const [source, setSource] = useState<'builtin' | 'file'>('builtin');
  const [imported, setImported] = useState<{ cells: ScoreCell[]; skipped: number } | null>(null);
  const [mitoses, setMitoses] = useState<{ x: number; y: number }[] | null>(null);
  const [kind, setKind] = useState<Kind>('ki67');
  const [mm2, setMm2] = useState(1.96);
  const [spot, setSpot] = useState<Hotspot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slideId, setSlideId] = useState('');
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    setImported(null);
    setMitoses(null);
    setSpot(null);
    setError(null);
    setSaved(null);
  }, [slide]);
  useEffect(() => setSpot(null), [cells, imported, mitoses, kind, mm2, source]);

  useEffect(() => {
    const v = viewer();
    if (!v || !active) return;
    v.setOverlay('baseline', spot ? { ...ringOverlay(spot.circle), opacity: 1 } : null);
  }, [spot, active, viewer]);

  const scoreCells: ScoreCell[] | null = useMemo(() => {
    if (source === 'file') return imported?.cells ?? null;
    return cells ? cells.cells.map((c) => ({ x: c.x, y: c.y, bin: c.bin, ringComplete: c.ringComplete })) : null;
  }, [source, imported, cells]);

  const readFile = async (files: File[], what: 'cells' | 'mitoses') => {
    setError(null);
    setSaved(null);
    const f = files[0];
    if (!f) return;
    try {
      const r = cellsFromGeoJson(await f.text());
      if (what === 'cells') setImported(r);
      else setMitoses(r.cells.map((c) => ({ x: c.x, y: c.y })));
    } catch (e) {
      setError(`The file could not be read: ${(e as Error).message}`);
    }
  };

  const bounds = meta ? { x: 0, y: 0, width: meta.width, height: meta.height } : null;
  const suggest = () => {
    if (!mpp || !bounds) return;
    const pts = kind === 'mitoses' ? mitoses : scoreCells;
    if (!pts?.length) return;
    const b = source === 'builtin' && kind !== 'mitoses' && cells ? cells.region : bounds;
    const weight = kind === 'mitoses' ? () => true : (i: number) => (scoreCells![i]!.bin ?? 0) >= 1;
    const h = hotspot(pts, weight, mm2, mpp, b);
    setSpot(h);
    if (h) {
      onActivate();
      viewer()?.goToRegion({ x: h.circle.cx - h.circle.rx, y: h.circle.cy - h.circle.ry, width: 2 * h.circle.rx, height: 2 * h.circle.ry }, 0.2);
    }
  };

  const inSpot = spot && scoreCells ? scoreCells.filter((c) => inCircle(spot.circle, c.x, c.y)) : null;
  const k = scoreCells ? ki67Index(scoreCells) : null;
  const h = scoreCells ? hScore(scoreCells) : null;
  const a = scoreCells ? allred(scoreCells) : null;
  const m = scoreCells ? membraneScore(scoreCells) : null;
  const p = scoreCells ? pdl1Scores(scoreCells) : null;
  const mit = mitoses ? mitosesPerArea(mitoses, spot?.circle ?? null, spot ? spot.circle.mm2 : 0) : null;

  /** The value saved for the chosen score, and the scale a study plan would read it on. */
  const value: { score: number | string | null; scale: string } | null = (() => {
    if (kind === 'mitoses') return mit && spot ? { score: mit.perMm2, scale: 'mitoses per mm²' } : null;
    if (!scoreCells) return null;
    switch (kind) {
      case 'ki67':
        return { score: (inSpot ? ki67Index(inSpot) : k!).index.percent, scale: 'percent of positive tumour cells, 0 to 100' };
      case 'hscore':
        return { score: h!.value, scale: 'H-score, 0 to 300' };
      case 'allred':
        return { score: a!.total, scale: 'Allred total, 0 to 8' };
      case 'membrane':
        return { score: m!.category, scale: 'levels 0, 1+, 2+, 3+' };
      case 'pdl1':
        return { score: p!.tps.percent, scale: 'TPS, 0 to 100 (CPS is shown, not saved)' };
    }
  })();

  const save = async () => {
    if (!value) return;
    const csv = slideScoreCsv(slideId.trim(), value.score);
    if (await saveBytes(new TextEncoder().encode(csv), `score-builtin-${kind}.csv`, 'Slide score (CSV)', '.csv')) setSaved('Saved the score file.');
  };

  const needCells = kind !== 'mitoses';
  const noInput = needCells ? (source === 'builtin' ? (!cells ? 'Find cells in view first (Cells and IHC).' : null) : !imported ? 'Choose a cells file first.' : null) : !mitoses ? 'Choose a mitoses file first.' : null;

  return (
    <div className="space-y-2 text-body-sm" data-testid="baseline-scores">
      <p className="text-caption text-muted">Scores from cells, with the formula and the counts behind each. Research tools: numbers to compare, not a diagnosis.</p>
      <Field label="Score">
        <Select value={kind} aria-label="Score" onChange={(e) => setKind(e.target.value as Kind)}>
          {KINDS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </Select>
      </Field>
      {needCells ? (
        <Segmented<'builtin' | 'file'>
          label="Cells from"
          fill
          items={[
            { id: 'builtin', label: 'Built-in cells' },
            { id: 'file', label: 'A cells file' },
          ]}
          value={source}
          onChange={setSource}
        />
      ) : null}
      {needCells && source === 'file' ? (
        <FilePicker
          label="Cells file (GeoJSON points)"
          help="Level-0 pixels; the class in classification.name (for example Tumor: Positive, Immune cells: Negative), the bin in bin (0 to 3+) when known."
          accept=".geojson,.json"
          onFiles={(f) => void readFile(f, 'cells')}
        />
      ) : null}
      {kind === 'mitoses' ? (
        <FilePicker label="Mitoses file (GeoJSON points)" help="One point per mitotic figure, level-0 pixels, from a detector or a reader." accept=".geojson,.json" onFiles={(f) => void readFile(f, 'mitoses')} />
      ) : null}
      {imported && source === 'file' && needCells ? (
        <p className="text-caption text-muted" role="status">
          {imported.cells.length} cells read{imported.skipped ? `; ${imported.skipped} features without a position or class were skipped` : ''}.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
      {noInput ? <p className="text-caption text-subtle">{noInput}</p> : null}

      {!noInput ? (
        <div className="space-y-1.5" data-testid="score-panel">
          {kind === 'ki67' && k ? (
            <>
              <p className="text-caption text-muted">{k.formula}</p>
              <KeyValue
                rows={[
                  ['Index', pct(k.index)],
                  ['Excluded cells', String(k.excluded)],
                  ...(inSpot ? ([['Index in the hotspot', pct(ki67Index(inSpot).index)]] as [string, string][]) : []),
                ]}
              />
            </>
          ) : null}
          {kind === 'hscore' && h ? (
            <>
              <p className="text-caption text-muted">{h.formula}</p>
              <KeyValue
                rows={[
                  ['H-score', num(h.value)],
                  ['0 / 1+ / 2+ / 3+', h.bins.join(' / ')],
                  ['Counted', String(h.counted)],
                ]}
              />
            </>
          ) : null}
          {kind === 'allred' && a ? (
            <>
              <p className="text-caption text-muted">{a.formula}</p>
              <KeyValue
                rows={[
                  ['Allred total', `${a.total} (proportion ${a.proportion} + intensity ${a.intensity})`],
                  ['Positive', pct(a.positive)],
                ]}
              />
            </>
          ) : null}
          {kind === 'membrane' && m ? (
            <>
              <p className="text-caption text-muted">{m.formula}. A ring is complete from {Math.round(m.completeAt * 100)}% stained and incomplete from {Math.round(m.incompleteAt * 100)}%. For built-in cells, find them with the DAB read in the membrane ring.</p>
              <KeyValue
                rows={[
                  ['Category', `${m.category}${m.zero ? ` (${m.zero})` : ''}${m.low ? ', in the low group if 2+ is in situ negative' : ''}`],
                  ['Complete, intense', pct(m.completeIntense)],
                  ['Complete, weak to moderate', pct(m.completeWeakModerate)],
                  ['Incomplete', pct(m.incomplete)],
                ]}
              />
            </>
          ) : null}
          {kind === 'pdl1' && p ? (
            <>
              <p className="text-caption text-muted">
                {p.formulaTps}. {p.formulaCps}.
                {source === 'builtin' ? ' Built-in cells have no cell kinds: each counts as a tumour cell, so CPS equals TPS here. Use a cells file with kinds for CPS.' : ''}
              </p>
              <KeyValue
                rows={[
                  ['TPS', pct(p.tps)],
                  ['CPS', num(p.cps)],
                  ['Positive tumour / lymphocytes / macrophages', `${p.positiveTumour} / ${p.positiveLymphocytes} / ${p.positiveMacrophages}`],
                  ['Tumour cells', String(p.tumourCells)],
                ]}
              />
            </>
          ) : null}
          {kind === 'mitoses' && mitoses ? (
            <>
              <p className="text-caption text-muted">{mitosesPerArea([], null, 0).formula}. Suggest a hotspot to count in a fixed area.</p>
              <KeyValue
                rows={[
                  ['Mitoses in the file', String(mitoses.length)],
                  ...(mit && spot ? ([[`In the ${mit.areaMm2} mm² hotspot`, `${mit.count} (${num(mit.perMm2, 2)} per mm²)`]] as [string, string][]) : []),
                ]}
              />
            </>
          ) : null}

          {kind === 'ki67' || kind === 'mitoses' ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Hotspot area (mm²)">
                <Select value={String(mm2)} aria-label="Hotspot area" onChange={(e) => setMm2(Number(e.target.value))}>
                  {AREAS.map((x) => (
                    <option key={x.mm2} value={x.mm2}>
                      {x.name}, {x.mm2} mm²
                    </option>
                  ))}
                </Select>
              </Field>
              <ActionButton size="sm" disabled={!mpp} reason={!mpp ? 'A hotspot needs the slide’s µm per pixel.' : null} onClick={suggest}>
                Suggest hotspot
              </ActionButton>
            </div>
          ) : null}
          {spot ? (
            <p role="status" className="text-caption text-muted" data-testid="hotspot">
              Hotspot: a {spot.circle.mm2} mm² circle at {Math.round(spot.circle.cx)}, {Math.round(spot.circle.cy)} px (level 0) with {spot.count} {kind === 'mitoses' ? 'mitoses' : 'positive cells'} of {spot.total} points. The densest circle on a grid of a quarter radius; check it on the slide.
            </p>
          ) : null}

          {value ? (
            <>
              <Field label="Slide id for the score file" help={`Saved on the scale: ${value.scale}. Choose it as a reader’s or a product’s scores in a scored study; results already locked do not change.`}>
                <Input value={slideId} onChange={(e) => setSlideId(e.target.value)} aria-label="Slide id for the score file" />
              </Field>
              <ActionButton size="sm" disabled={!slideId.trim()} reason={!slideId.trim() ? 'Enter the slide id first.' : null} onClick={() => void save()}>
                Save score (CSV)
              </ActionButton>
              {saved ? (
                <p role="status" className="text-caption text-muted">
                  {saved}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
