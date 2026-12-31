import { useEffect, useRef, useState } from 'react';
import { ActionButton, Button } from '../ui/Button';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { KeyValue } from '../ui/Panel';
import { Segmented } from '../ui/Tabs';
import { saveBytes } from '../../lib/fs/filesystem';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import { baselineWorker } from '../../lib/pathology/baseline/client';
import { BIN_COLOURS, NUCLEI_DEFAULTS, type Compartment, type NucleiSettings } from '../../lib/pathology/baseline/nuclei';
import { binText, cellsGeoJson, cellsPlan, runCells, type CellsRun } from '../../lib/pathology/baseline/cells-run';
import type { PickedSlide, SlideMetadata } from '../../types';

interface Props {
  viewer(): OsdViewer | null;
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: { x: number; y: number } | null;
  /** This section's mask is the one on the slide. */
  active: boolean;
  onActivate(): void;
  /** The latest cells, for the score panels. */
  onCells(run: CellsRun | null): void;
}

const COMPARTMENTS: { id: Compartment; label: string }[] = [
  { id: 'nucleus', label: 'Nucleus (nuclear markers)' },
  { id: 'membrane', label: 'Membrane ring (membrane markers)' },
  { id: 'cell', label: 'Either, the higher' },
];

const swatch = (c: readonly number[]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : 'n/a');

/**
 * Colour deconvolution, nuclei and per-cell IHC bins (#C2) on the area in
 * view: a classical baseline. Shows the counts per bin, the counted and
 * excluded cells, the cells coloured by bin on the slide, and saves them as
 * GeoJSON points.
 */
export function BaselineCellsSection({ viewer, slide, meta, mpp, active, onActivate, onCells }: Props) {
  const [settings, setSettings] = useState<NucleiSettings>({ ...NUCLEI_DEFAULTS });
  const [run, setRun] = useState<CellsRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState(true);
  const [slideId, setSlideId] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    seq.current++;
    setRun(null);
    setError(null);
    setSaved(null);
    setBusy(false);
    onCells(null);
  }, [slide, onCells]);

  useEffect(() => {
    const v = viewer();
    if (!v || !active) return;
    if (!run || !show) {
      v.setOverlay('baseline', null);
      return;
    }
    v.setOverlay('baseline', { ...run.overlay, level0: run.region, opacity: 0.9 });
  }, [run, show, active, viewer]);

  const reason = !slide || !meta ? 'Open a slide first.' : !mpp ? 'Cells need the slide’s µm per pixel.' : busy ? 'Finding cells…' : null;

  const start = async () => {
    const v = viewer();
    if (!v || !mpp) return;
    const region = v.getVisibleRegion();
    if (!region) return;
    const plan = cellsPlan(region, mpp);
    if (!plan.ok) {
      setError(plan.why);
      return;
    }
    const my = ++seq.current;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const w = baselineWorker();
      const r = await runCells((x, y, ww, hh, tw, th) => v.readLevel0Region(x, y, ww, hh, tw, th), region, mpp, settings, { segment: (p, s) => w.segment(p, s) });
      if (my !== seq.current) return;
      setRun(r);
      onCells(r);
      onActivate();
    } catch (e) {
      if (my === seq.current) setError((e as Error).message);
    } finally {
      if (my === seq.current) setBusy(false);
    }
  };

  const save = async () => {
    if (!run) return;
    const text = cellsGeoJson(run, slideId.trim() || undefined);
    if (await saveBytes(new TextEncoder().encode(text), 'cells-builtin.geojson', 'GeoJSON', '.geojson')) setSaved('Saved the cells file.');
  };

  const setThreshold = (i: 0 | 1 | 2, v: number) => {
    const t = [...settings.binThresholds] as [number, number, number];
    t[i] = v;
    setSettings({ ...settings, binThresholds: t });
  };

  const counted = run ? run.cells.filter((c) => !c.excluded) : [];
  const bins = [0, 1, 2, 3].map((b) => counted.filter((c) => c.bin === b).length);
  const small = run ? run.cells.filter((c) => c.excluded === 'too-small').length : 0;
  const large = run ? run.cells.filter((c) => c.excluded === 'too-large').length : 0;
  const hdab = settings.stain === 'hdab';

  return (
    <div className="space-y-2 text-body-sm" data-testid="baseline-cells">
      <p className="text-caption text-muted">
        Separates the stains (colour deconvolution), finds nuclei in the area in view and bins each cell by its DAB. A research aid: check the cells on the slide.
      </p>
      <Segmented<NucleiSettings['stain']>
        label="Stains"
        fill
        items={[
          { id: 'hdab', label: 'Haematoxylin-DAB' },
          { id: 'he', label: 'H&E' },
        ]}
        value={settings.stain}
        onChange={(stain) => setSettings({ ...settings, stain })}
      />
      {hdab ? (
        <>
          <Field label="Read the DAB in">
            <Select value={settings.compartment} aria-label="Read the DAB in" onChange={(e) => setSettings({ ...settings, compartment: e.target.value as Compartment })}>
              {COMPARTMENTS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <fieldset className="grid grid-cols-3 gap-2">
            <legend className="mb-1 text-body-sm text-muted">Mean DAB (OD) for 1+, 2+ and 3+</legend>
            {([0, 1, 2] as const).map((i) => (
              <Input
                key={i}
                type="number"
                min={0}
                max={3}
                step={0.01}
                value={settings.binThresholds[i]}
                aria-label={`DAB threshold for ${i + 1}+`}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) setThreshold(i, Math.min(3, Math.max(0, v)));
                }}
              />
            ))}
          </fieldset>
        </>
      ) : null}
      <ActionButton size="sm" variant="primary" disabled={!!reason} reason={reason} onClick={() => void start()}>
        Find cells in view
      </ActionButton>
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
      {run ? (
        <div className="space-y-1.5" data-testid="cells-summary">
          <KeyValue
            rows={[
              ['Area', `${run.areaMm2.toFixed(3)} mm² at ${run.mpp.x.toFixed(2)} µm/px`],
              ['Cells counted', String(counted.length)],
              ['Excluded', `${small + large} (${small} too small, ${large} too large)`],
              ...(hdab
                ? ([0, 1, 2, 3] as const).map((b): [string, string] => [binText(b), `${bins[b]} (${pct(bins[b]!, counted.length)})`])
                : []),
              ...(hdab ? [['1+ or more', `${bins[1]! + bins[2]! + bins[3]!} (${pct(bins[1]! + bins[2]! + bins[3]!, counted.length)})`] as [string, string]] : []),
            ]}
          />
          <Checkbox
            label="Show the cells on the slide"
            checked={show && active}
            onChange={(e) => {
              setShow(e.target.checked);
              if (e.target.checked) onActivate();
            }}
          />
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted" aria-label="Cell colours">
            {(
              [
                ['0', BIN_COLOURS['0']],
                ['1+', BIN_COLOURS['1']],
                ['2+', BIN_COLOURS['2']],
                ['3+', BIN_COLOURS['3']],
                ['Excluded', BIN_COLOURS.excluded],
              ] as const
            ).map(([name, c]) => (
              <li key={name} className="flex items-center gap-1">
                <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: swatch(c) }} />
                {name}
              </li>
            ))}
          </ul>
          <Field label="Slide id for the cells file (optional)" help="Written in each cell, for a study’s cell files. Not stored.">
            <Input value={slideId} onChange={(e) => setSlideId(e.target.value)} aria-label="Slide id for the cells file" />
          </Field>
          <Button size="sm" onClick={() => void save()}>
            Save cells (GeoJSON)
          </Button>
          {saved ? (
            <p role="status" className="text-caption text-muted">
              {saved}
            </p>
          ) : null}
          <details className="text-caption text-muted">
            <summary className="cursor-pointer">Method</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              <li>Colour deconvolution with the published {hdab ? 'haematoxylin and DAB' : 'haematoxylin and eosin'} vectors.</li>
              <li>Nuclei: haematoxylin smoothed (σ 1 µm), above {run.settings.thresholdScale} × Otsu’s threshold and {run.settings.localMargin} OD above its {run.settings.localUm} µm surroundings; split by a watershed of the distance map.</li>
              <li>
                Counted: nuclei of {run.settings.minAreaUm2} to {run.settings.maxAreaUm2} µm². Others are excluded and drawn grey.
              </li>
              {hdab ? <li>Bins: mean DAB in the {run.settings.compartment === 'nucleus' ? 'nucleus' : run.settings.compartment === 'membrane' ? `ring of ${run.settings.ringUm} µm around it` : 'nucleus or its ring, the higher'} at {run.settings.binThresholds.join(', ')} for 1+, 2+ and 3+.</li> : null}
              <li>On LyNSeC (lymphoma IHC, CC BY 4.0), held-out half: nuclei F1 0.63 at IoU 0.5; positive cells found 91%, negative 93%; positive share off by 7.8 points per image on average.</li>
            </ul>
          </details>
        </div>
      ) : null}
    </div>
  );
}
