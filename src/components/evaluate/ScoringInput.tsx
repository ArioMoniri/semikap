/**
 * The scored endpoint of a pathology plan (#258; the plan fields are #288
 * E1 to E6): what is scored, the immunostain facts, the guideline, the
 * scale with its fixed range, the cut-offs and the primary one, how
 * Bland–Altman differences are taken or the kappa weights, the scoring
 * region, and readers with the agreement measure they are compared by.
 *
 * Every box is a field of `scoring` (src/lib/plan/scoring.ts). A guideline
 * fills in its scale and cut-offs, which can still be changed: the lock
 * checklist then says when they no longer follow it. The plan in words
 * (ScoringSummary) is shown under the boxes, as it will be locked.
 */
import { useState } from 'react';
import type { AnalysisPlan } from '../../lib/plan/plan';
import { readerList, scoringFor, withReaders, withScoring } from '../../lib/plan/plan-kinds';
import {
  guidelineChoices,
  guidelineScale,
  isImmunostain,
  isOrdinalOnly,
  MARKER_CHOICES,
  measureChoices,
  measureRange,
  type ContinuousScale,
  type OrdinalScale,
  type ScoreMarker,
  type ScoringPlan,
} from '../../lib/plan/scoring';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { ListInput, NumberInput } from './plan-inputs';
import { ScoringSummary } from './ScoringSummary';

const READER_COUNTS = [2, 3, 4, 5, 6, 8, 10];

function ContinuousScaleInput({ s, gen, radio, put }: { s: ScoringPlan & { scale: ContinuousScale }; gen: number; radio: string; put(next: ScoringPlan, rebuild?: boolean): void }) {
  const sc = s.scale;
  const range = measureRange(sc.measure);
  const setScale = (patch: Partial<ContinuousScale>, rebuild = false) => put({ ...s, scale: { ...sc, ...patch } }, rebuild);
  const u = range.unit;
  return (
    <>
      <Field label="Score" help={`Its range is fixed: ${range.min} to ${range.max}${u}.`}>
        <Select
          value={sc.measure}
          onChange={(e) => {
            const m = measureChoices(s.marker).find((x) => x.value === e.target.value)!;
            setScale({ measure: m.value, min: m.min, max: m.max }, true);
          }}
        >
          {measureChoices(s.marker).map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="space-y-2 md:col-span-3" data-testid="plan-cutoffs">
        <p className="text-body-sm text-muted">Cut-offs, lowest first. Results are read at the primary one; the others are secondary.</p>
        {sc.cutoffs.map((c, i) => (
          <div key={`${gen}-${i}`} className="flex flex-wrap items-end gap-3" data-testid="plan-cutoff">
            <NumberInput
              label={`Cut-off ${i + 1}${u ? ` in ${u === '%' ? 'percent' : u}` : ''}`}
              className="w-36"
              value={c.value}
              onValue={(v) => setScale({ cutoffs: sc.cutoffs.map((x, j) => (j === i ? { ...x, value: v } : x)) })}
            />
            <Field label={`A score equal to cut-off ${i + 1}`} className="w-56">
              <Select value={c.equalGoes} onChange={(e) => setScale({ cutoffs: sc.cutoffs.map((x, j) => (j === i ? { ...x, equalGoes: e.target.value as 'upper' | 'lower' } : x)) })}>
                <option value="upper">Goes above: {Number.isFinite(c.value) ? c.value : 'x'}{u} or more</option>
                <option value="lower">Goes below: {Number.isFinite(c.value) ? c.value : 'x'}{u} or less</option>
              </Select>
            </Field>
            <label className="flex items-center gap-1.5 pb-1.5 text-body-sm text-fg">
              <input type="radio" name={radio} checked={s.primaryCutoff === i} onChange={() => put({ ...s, primaryCutoff: i })} />
              Primary cut-off
            </label>
            {sc.cutoffs.length > 1 && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => put({ ...s, primaryCutoff: s.primaryCutoff > i ? s.primaryCutoff - 1 : s.primaryCutoff === i ? 0 : s.primaryCutoff, scale: { ...sc, cutoffs: sc.cutoffs.filter((_, j) => j !== i) } }, true)}
              >
                Remove cut-off {i + 1}
              </Button>
            )}
          </div>
        ))}
        {sc.cutoffs.length < 6 && (
          <Button variant="secondary" size="xs" onClick={() => setScale({ cutoffs: [...sc.cutoffs, { value: NaN, equalGoes: 'upper' }] }, true)}>
            Add a cut-off
          </Button>
        )}
      </div>
      <Field label="Bland–Altman differences">
        <Select
          value={sc.differences.kind}
          onChange={(e) => setScale({ differences: e.target.value === 'log' ? { kind: 'log', logOffset: 1 } : { kind: 'absolute', logOffset: null } }, true)}
        >
          <option value="absolute">Product minus reference</option>
          <option value="log">On a log scale, read as a ratio</option>
        </Select>
      </Field>
      {sc.differences.kind === 'log' && (
        <NumberInput
          key={`off-${gen}`}
          label="Added before the log"
          help="Above 0, as a score can be 0."
          value={sc.differences.logOffset ?? NaN}
          onValue={(v) => setScale({ differences: { kind: 'log', logOffset: v } })}
        />
      )}
    </>
  );
}

function OrdinalScaleInput({ s, gen, put }: { s: ScoringPlan & { scale: OrdinalScale }; gen: number; put(next: ScoringPlan, rebuild?: boolean): void }) {
  const sc = s.scale;
  const setScale = (patch: Partial<OrdinalScale>, rebuild = false) => put({ ...s, scale: { ...sc, ...patch } }, rebuild);
  const above = sc.levels.slice(1);
  return (
    <>
      <ListInput
        key={`levels-${gen}`}
        label="Levels, lowest first"
        help="As the files write them, separated by commas."
        className="md:col-span-2"
        value={sc.levels}
        onValue={(levels) => setScale({ levels, cutoffs: sc.cutoffs.filter((c) => levels.slice(1).includes(c)) })}
      />
      <Field label="Kappa weights">
        <Select value={sc.weights} onChange={(e) => setScale({ weights: e.target.value as OrdinalScale['weights'] })}>
          <option value="quadratic">Quadratic</option>
          <option value="linear">Linear</option>
        </Select>
      </Field>
      <fieldset className="space-y-1 md:col-span-3" data-testid="plan-cutoffs">
        <legend className="text-body-sm text-muted">Cut-offs: each splits the levels below it from it and the levels above.</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {above.map((l) => (
            <Checkbox
              key={l}
              label={l}
              checked={sc.cutoffs.includes(l)}
              onChange={(e) => {
                const cutoffs = above.filter((x) => (x === l ? e.target.checked : sc.cutoffs.includes(x)));
                const was = sc.cutoffs[s.primaryCutoff];
                const at = was ? cutoffs.indexOf(was) : -1;
                put({ ...s, primaryCutoff: at >= 0 ? at : 0, scale: { ...sc, cutoffs } });
              }}
            />
          ))}
        </div>
      </fieldset>
      {sc.cutoffs.length > 0 && (
        <Field label="Primary cut-off">
          <Select value={String(s.primaryCutoff)} onChange={(e) => put({ ...s, primaryCutoff: Number(e.target.value) })}>
            {sc.cutoffs.map((c, i) => (
              <option key={c} value={i}>
                {c}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </>
  );
}

function ReadersInput({ s, put }: { s: ScoringPlan; put(next: ScoringPlan, rebuild?: boolean): void }) {
  const rd = s.readers;
  return (
    <div className="grid gap-3 md:col-span-3 md:grid-cols-3" data-testid="plan-readers">
      <Field label="Readers" help="Readers who scored the same slides, compared with the product.">
        <Select value={rd ? String(rd.readers.length) : ''} onChange={(e) => put(withReaders(s, e.target.value ? readerList(Number(e.target.value), rd?.readers) : null), true)}>
          <option value="">None</option>
          {READER_COUNTS.map((n) => (
            <option key={n} value={n}>
              {n} readers
            </option>
          ))}
        </Select>
      </Field>
      {rd && (
        <Field label="Agreement measure">
          {s.scale.kind === 'ordinal' ? (
            <Select value="weighted-kappa" disabled>
              <option value="weighted-kappa">Weighted kappa</option>
            </Select>
          ) : (
            <Select value={rd.comparison} onChange={(e) => put(withReaders(s, rd.readers, e.target.value as 'ccc' | 'icc-a1'))}>
              <option value="ccc">Lin’s CCC</option>
              <option value="icc-a1">ICC(A,1)</option>
            </Select>
          )}
        </Field>
      )}
      {rd?.readers.map((r, i) => (
        <Field key={r.id} label={`Reader ${i + 1}: label`} help={i === 0 ? 'A label such as Reader 1, never a person’s name.' : undefined}>
          <Input value={r.name} maxLength={40} onChange={(e) => put(withReaders(s, rd.readers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)), rd.comparison))} />
        </Field>
      ))}
    </div>
  );
}

export function ScoringInput({ plan, idPrefix, onChange }: { plan: AnalysisPlan & { scoring: ScoringPlan }; idPrefix: string; onChange(p: AnalysisPlan): void }) {
  const s = plan.scoring;
  // Boxes whose value a choice replaces (a guideline's cut-offs) are made again.
  const [gen, setGen] = useState(0);
  const put = (next: ScoringPlan, rebuild = false) => {
    if (rebuild) setGen((g) => g + 1);
    onChange(withScoring(plan, next));
  };
  const keep = { platform: s.platform, tissue: s.tissue, method: s.method, antibody: s.antibody };
  const guidelines = guidelineChoices(s.marker);
  const r = s.region;
  return (
    <section className="space-y-3 rounded-sm border border-line p-3" aria-label="Scored endpoint settings" data-testid={`${idPrefix}-scoring-form`}>
      <h3 className="text-body font-medium text-fg">Scoring settings</h3>
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Scored">
          <Select value={s.marker} onChange={(e) => put(scoringFor(e.target.value as ScoreMarker, keep), true)}>
            {MARKER_CHOICES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        {isImmunostain(s.marker) || s.antibody ? (
          <Field label="Antibody clone">
            <Input value={s.antibody?.clone ?? ''} maxLength={60} onChange={(e) => put({ ...s, antibody: { clone: e.target.value } })} />
          </Field>
        ) : null}
        <Field label="Staining platform and protocol">
          <Input value={s.platform} maxLength={200} onChange={(e) => put({ ...s, platform: e.target.value })} />
        </Field>
        <Field label="Tissue and specimen" help="For example: breast, invasive carcinoma, core biopsy.">
          <Input value={s.tissue} maxLength={200} onChange={(e) => put({ ...s, tissue: e.target.value })} />
        </Field>
        <Field label="Scoring method">
          <Select value={s.method} onChange={(e) => put({ ...s, method: e.target.value as ScoringPlan['method'] })}>
            <option value="global">Global: the whole region</option>
            <option value="hotspot">Hot spot: the area of highest expression</option>
          </Select>
        </Field>
        <Field label="Guideline" help={guidelines.length > 0 ? 'Fills in its scale and cut-offs.' : undefined}>
          <Select
            value={s.guideline ? `${s.guideline.id}:${s.guideline.year}` : ''}
            onChange={(e) => {
              if (!e.target.value) return put({ ...s, guideline: null });
              const [id, year] = e.target.value.split(':') as [NonNullable<ScoringPlan['guideline']>['id'], string];
              const scale = guidelineScale(id, Number(year), s.scale.kind) ?? s.scale;
              put({ ...s, guideline: { id, year: Number(year) }, scale, primaryCutoff: s.primaryCutoff < scale.cutoffs.length ? s.primaryCutoff : 0 }, true);
            }}
          >
            <option value="">None</option>
            {guidelines.map((g) => (
              <option key={`${g.id}:${g.year}`} value={`${g.id}:${g.year}`}>
                {g.label}
              </option>
            ))}
          </Select>
        </Field>
        {!isOrdinalOnly(s.marker) && (
          <Field label="Scale">
            <Select
              value={s.scale.kind}
              onChange={(e) => {
                const kind = e.target.value as 'continuous' | 'ordinal';
                const g = s.guideline;
                const fromGuideline = g ? guidelineScale(g.id, g.year, kind) : null;
                const scale =
                  fromGuideline && fromGuideline.kind === kind
                    ? fromGuideline
                    : kind === 'ordinal'
                      ? { kind, levels: ['0', '1', '2'], cutoffs: ['1'], weights: 'quadratic' as const }
                      : scoringFor(s.marker === 'gleason' || s.marker === 'lymph-node' ? 'other' : s.marker).scale;
                const guideline = fromGuideline && fromGuideline.kind === kind ? g : null;
                const next = withReaders({ ...s, guideline, scale, primaryCutoff: 0 }, s.readers?.readers ?? null, s.readers?.comparison);
                put(next, true);
              }}
            >
              <option value="continuous">Continuous</option>
              <option value="ordinal">Ordinal levels</option>
            </Select>
          </Field>
        )}
        {s.scale.kind === 'continuous' ? (
          <ContinuousScaleInput s={s as ScoringPlan & { scale: ContinuousScale }} gen={gen} radio={`${idPrefix}-primary-cutoff`} put={put} />
        ) : (
          <OrdinalScaleInput s={s as ScoringPlan & { scale: OrdinalScale }} gen={gen} put={put} />
        )}
        <Field label="Scoring region">
          <Select
            value={r.source}
            onChange={(e) =>
              put({ ...s, region: e.target.value === 'whole-slide' ? { source: 'whole-slide', label: null, annotationSha256: null } : { source: 'annotated-region', label: '', annotationSha256: null } }, true)
            }
          >
            <option value="whole-slide">Whole slide</option>
            <option value="annotated-region">An annotated region</option>
          </Select>
        </Field>
        {r.source === 'annotated-region' && (
          <>
            <Field label="Region label" help="The label of the region in the annotation file.">
              <Input value={r.label ?? ''} maxLength={80} onChange={(e) => put({ ...s, region: { ...r, label: e.target.value } })} />
            </Field>
            <Field label="Annotation file SHA-256" help="What sha256sum gives for the file.">
              <Input
                value={r.annotationSha256 ?? ''}
                maxLength={64}
                spellCheck={false}
                className="font-mono"
                onChange={(e) => put({ ...s, region: { ...r, annotationSha256: e.target.value.trim().toLowerCase() || null } })}
              />
            </Field>
            <NumberInput
              key={`out-${gen}`}
              label="Scored items allowed outside the region"
              help="Per slide. 0 unless you set it."
              value={r.outside?.maxItems ?? 0}
              onValue={(v) => put({ ...s, region: { ...r, outside: { maxItems: v, handling: r.outside?.handling ?? 'report' } } })}
            />
            <Field label="A slide past that">
              <Select value={r.outside?.handling ?? 'report'} onChange={(e) => put({ ...s, region: { ...r, outside: { maxItems: r.outside?.maxItems ?? 0, handling: e.target.value as 'report' | 'exclude-slide' } } })}>
                <option value="report">Is reported as a deviation</option>
                <option value="exclude-slide">Is left out of that product’s results</option>
              </Select>
            </Field>
          </>
        )}
        <ReadersInput s={s} put={put} />
      </div>
      <div className="border-t border-line pt-3">
        <ScoringSummary scoring={s} testId={`${idPrefix}-scoring`} />
      </div>
    </section>
  );
}
