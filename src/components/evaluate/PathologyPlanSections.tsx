/**
 * Two optional sections of a pathology plan (#258): cell detection with
 * cell classes (#258 H1, #288 E5) and a slide-QC product (#288 E7). Each box
 * is a plan field: `matching` and `detection` for cells, `slideQc` for QC.
 * The plan in words is shown under each, as it will be locked.
 *
 * Cell detection reads cell point files (GeoJSON) for the reference and each
 * product, so the slide's tissue area is not known: false positives are
 * given per slide (`detection.tissue.source` none).
 */
import { useState } from 'react';
import { cellClassWords, type CellClassPlan } from '../../lib/plan/cell-classes';
import type { AnalysisPlan, DetectionPlan, MatchingPlan, SlideQcPlan } from '../../lib/plan/plan';
import { cellDetection, slideQcFor, withDetection, withSlideQc } from '../../lib/plan/plan-kinds';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { ListInput, NumberInput } from './plan-inputs';
import { SlideQcSummary } from './SlideQcSummary';

export function CellDetectionInput({ plan, idPrefix, onChange }: { plan: AnalysisPlan; idPrefix: string; onChange(p: AnalysisPlan): void }) {
  const m = plan.matching;
  const d = plan.detection;
  const on = !!m && !!d;
  const cc = d?.cellClasses;
  const putM = (patch: Partial<MatchingPlan>) => m && d && onChange(withDetection(plan, { matching: { ...m, ...patch }, detection: d }));
  const putD = (patch: Partial<DetectionPlan>) => m && d && onChange(withDetection(plan, { matching: m, detection: { ...d, ...patch } }));
  const putC = (patch: Partial<CellClassPlan>) => cc && putD({ cellClasses: { ...cc, ...patch } });
  return (
    <section className="space-y-3 rounded-sm border border-line p-3" aria-label="Cell detection" data-testid={`${idPrefix}-cells`}>
      <Checkbox
        label="Cell detection: compare the product’s cells with the reference’s, by class"
        checked={on}
        onChange={(e) => onChange(withDetection(plan, e.target.checked ? cellDetection() : null))}
      />
      {on && m && d && (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            <NumberInput label="Match within, in µm" help="A product cell matches a reference cell whose centre is this close." value={m.threshold} onValue={(v) => putM({ threshold: v })} />
            <NumberInput key={`mx-${m.mpp ? 1 : 0}`} label="Slide µm per pixel, x" value={m.mpp?.x ?? NaN} onValue={(v) => putM({ mpp: { x: v, y: m.mpp?.y ?? NaN, source: m.mpp?.source ?? 'file' } })} />
            <NumberInput key={`my-${m.mpp ? 1 : 0}`} label="Slide µm per pixel, y" value={m.mpp?.y ?? NaN} onValue={(v) => putM({ mpp: { x: m.mpp?.x ?? NaN, y: v, source: m.mpp?.source ?? 'file' } })} />
            <Field label="µm per pixel comes from">
              <Select value={m.mpp?.source ?? 'file'} onChange={(e) => putM({ mpp: { x: m.mpp?.x ?? NaN, y: m.mpp?.y ?? NaN, source: e.target.value as 'file' | 'sidecar' | 'manual' } })}>
                <option value="file">The slide file</option>
                <option value="sidecar">A sidecar file</option>
                <option value="manual">Entered by hand</option>
              </Select>
            </Field>
            <Field label="A second match on one reference cell">
              <Select value={m.duplicates} onChange={(e) => putM({ duplicates: e.target.value as MatchingPlan['duplicates'] })}>
                <option value="ignore">Is neither a hit nor a false positive</option>
                <option value="false-alarm">Counts as a false positive</option>
              </Select>
            </Field>
          </div>
          {cc && (
            <div className="grid gap-3 md:grid-cols-3" data-testid={`${idPrefix}-cell-classes`}>
              <Field label="Class property in the point files" help="A key of each feature’s properties. classification.name is QuPath’s class name.">
                <Input value={cc.property} maxLength={80} spellCheck={false} onChange={(e) => putC({ property: e.target.value })} />
              </Field>
              <ListInput label="Positive cell values" value={cc.values.positive} help="Separated by commas." onValue={(v) => putC({ values: { ...cc.values, positive: v } })} />
              <ListInput label="Negative cell values" value={cc.values.negative} onValue={(v) => putC({ values: { ...cc.values, negative: v } })} />
              <ListInput label="Excluded cell values (optional)" value={cc.values.excluded} help="Cells the index leaves out, such as stroma." onValue={(v) => putC({ values: { ...cc.values, excluded: v } })} />
              <Field label="Cells are matched">
                <Select value={cc.matching} onChange={(e) => putC({ matching: e.target.value as CellClassPlan['matching'] })}>
                  <option value="class-blind">By position only</option>
                  <option value="same-class">By position and class</option>
                </Select>
              </Field>
              <Field label="Primary cell result">
                <Select value={cc.primary} onChange={(e) => putC({ primary: e.target.value as CellClassPlan['primary'] })}>
                  <option value="index-agreement">Index agreement per slide</option>
                  <option value="class-agreement">Class agreement of matched cells</option>
                  <option value="detection-by-class">Detection by class</option>
                </Select>
              </Field>
            </div>
          )}
          {cc && (
            <div className="space-y-0.5 text-body-sm text-muted" data-testid={`${idPrefix}-cell-words`}>
              {cellClassWords(cc).map((t) => (
                <p key={t}>{t}</p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function SlideQcInput({ plan, idPrefix, onChange }: { plan: AnalysisPlan; idPrefix: string; onChange(p: AnalysisPlan): void }) {
  const q = plan.slideQc;
  const [gen, setGen] = useState(0);
  const put = (patch: Partial<SlideQcPlan>) => q && onChange(withSlideQc(plan, { ...q, ...patch }));
  return (
    <section className="space-y-3 rounded-sm border border-line p-3" aria-label="Slide QC" data-testid={`${idPrefix}-qc-form`}>
      <Checkbox
        label="Slide QC: compare a QC product’s flags with a QC reference"
        checked={!!q}
        onChange={(e) => {
          setGen((g) => g + 1);
          onChange(withSlideQc(plan, e.target.checked ? slideQcFor(plan) : null));
        }}
      />
      {q && (
        <>
          <div className="space-y-2">
            {q.products.map((p, i) => (
              <div key={p.id} className="flex flex-wrap items-end gap-3">
                <Field label={`QC product ${i + 1}: name`} className="w-56">
                  <Input value={p.name} maxLength={80} onChange={(e) => put({ products: q.products.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                </Field>
                <Field label={`QC product ${i + 1}: version`} className="w-40">
                  <Input value={p.version} maxLength={40} onChange={(e) => put({ products: q.products.map((x, j) => (j === i ? { ...x, version: e.target.value } : x)) })} />
                </Field>
                <span className="pb-1.5 text-caption text-subtle">Plan id {p.id}</span>
                {q.products.length > 1 && (
                  <Button variant="secondary" size="xs" onClick={() => put({ products: q.products.filter((_, j) => j !== i) })}>
                    Remove QC product {i + 1}
                  </Button>
                )}
              </div>
            ))}
            {q.products.length < 5 && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const used = new Set([...plan.products.map((p) => p.id), ...q.products.map((p) => p.id)]);
                  const id = ['Q', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6'].find((x) => !used.has(x))!;
                  put({ products: [...q.products, { id, name: `QC product ${q.products.length + 1}`, version: '' }] });
                }}
              >
                Add a QC product
              </Button>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <ListInput key={`fc-${gen}`} label="Flag classes" help="Lower-case words with hyphens, separated by commas: blur, fold, pen-mark." value={q.flagClasses} onValue={(v) => put({ flagClasses: v })} />
            <Field label="Flags are given for">
              <Select value={q.unit} onChange={(e) => put(e.target.value === 'tile' ? { unit: 'tile', tileSizePx: q.tileSizePx ?? 256 } : { unit: 'slide', tileSizePx: null })}>
                <option value="slide">Whole slides</option>
                <option value="tile">Tiles</option>
              </Select>
            </Field>
            {q.unit === 'tile' && <NumberInput key={`tile-${gen}`} label="Tile edge in level-0 pixels" value={q.tileSizePx ?? NaN} onValue={(v) => put({ tileSizePx: v })} />}
            <Field label="Who made the QC reference" help="For example: two pathologists, consensus." className="md:col-span-2">
              <Input value={q.reference.description} maxLength={300} onChange={(e) => put({ reference: { description: e.target.value } })} />
            </Field>
            <Field label="The main verdict is read on">
              <Select value={q.mainEndpoint.primary} onChange={(e) => put({ mainEndpoint: { primary: e.target.value as SlideQcPlan['mainEndpoint']['primary'] } })}>
                <option value="all-slides">Every slide</option>
                <option value="without-flagged">The slides the QC reference does not flag</option>
              </Select>
            </Field>
          </div>
          <SlideQcSummary qc={q} testId={`${idPrefix}-slide-qc`} />
        </>
      )}
    </section>
  );
}
