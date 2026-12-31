/**
 * The analysis plan form (#258 P2): the fields of `tamias.plan.v1` a
 * department sets before the lock, and the same form for an amendment.
 *
 * Products come from the study import and their names are read-only here;
 * their versions and thresholds are set here. The threshold is a typed
 * number: there is no slider and no "best threshold" button, because a
 * threshold chosen on the study's own cases inflates the results
 * (medical review §2.4).
 *
 * The one pre-specified subgroup (#258 S4) is chosen here too: a stratum
 * field of the case list, its two groups, the measure, the margin, the
 * fewest units per group and the interval, with the fixed rule shown in
 * words before the lock. Only the stratum values are listed, never counts.
 * So is the site case-mix standardisation (#258 S5), with the plan in words,
 * and any prevalences at which PPV and NPV are also given (#288 E10).
 *
 * A pathology plan also chooses its endpoint here: yes or no at a threshold,
 * or scored at cut-offs (ScoringInput), with readers; a yes/no one can add
 * cell detection with classes, and either one a slide-QC product
 * (PathologyPlanSections). A pathology study has no product import before
 * the plan, so its products are named here (`editProducts`). A draft can
 * still switch between radiology exams and pathology slides
 * (`canChangeDomain`).
 */
import { useState } from 'react';
import type { SubgroupField } from '../../lib/plan/from-import';
import { productsNeedingThreshold, type AnalysisPlan, type CaseMixPlan, type EndpointMetric, type ProductRef, type SubgroupPlan } from '../../lib/plan/plan';
import { countedUnitWord, endpointChoices, targetScale } from '../../lib/plan/form-words';
import { caseMixPlanText } from '../../lib/results/format-casemix';
import { subgroupRuleText } from '../../lib/results/format-subgroup';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { PrevalenceInput } from './PrevalenceInput';
import { NumberInput } from './plan-inputs';
import { ScoringInput } from './ScoringInput';
import { CellDetectionInput, SlideQcInput } from './PathologyPlanSections';
import { scoringFor, withDomain, withProductAdded, withProductRemoved, withScoring } from '../../lib/plan/plan-kinds';
import type { ScoringPlan } from '../../lib/plan/scoring';


/** The plan with `productUnderTest` changed, and the endpoints that measured the old one moved with it. */
function withProductUnderTest(plan: AnalysisPlan, id: string): AnalysisPlan {
  const old = plan.productUnderTest;
  const move = <T extends { productId: string }>(e: T): T => (e.productId === old ? { ...e, productId: id } : e);
  return {
    ...plan,
    productUnderTest: id,
    endpoints: { primary: move(plan.endpoints.primary), secondary: plan.endpoints.secondary.map(move) },
    // A pair is always the product under test with another product: choose it again.
    vendorPairs: [],
    subgroup: plan.subgroup ? { ...plan.subgroup, productId: id } : null,
    caseMix: plan.caseMix ? { ...plan.caseMix, productId: id } : null,
  };
}

/**
 * The primary endpoint's target (medical review §2.6). With none, the results
 * give no verdict. Sensitivity and specificity are typed in percent.
 */
function TargetInput({ plan, onChange }: { plan: AnalysisPlan; onChange(p: AnalysisPlan): void }) {
  const e = plan.endpoints.primary;
  const { label, factor } = targetScale(e.metric, countedUnitWord(plan));
  const [text, setText] = useState(e.target === null ? '' : String(Math.round(e.target * factor * 1e6) / 1e6));
  return (
    <Field label={label} help="Met when the whole interval is on the right side of it.">
      <Input
        inputMode="decimal"
        value={text}
        onChange={(ev) => {
          setText(ev.target.value);
          const v = ev.target.value.trim() === '' ? NaN : Number(ev.target.value.replace(',', '.'));
          const target = Number.isFinite(v) ? v / factor : null;
          onChange({ ...plan, endpoints: { ...plan.endpoints, primary: { ...e, target } } });
        }}
      />
    </Field>
  );
}

function ThresholdInput({ plan, product, onChange }: { plan: AnalysisPlan; product: ProductRef; onChange(p: AnalysisPlan): void }) {
  const rule = plan.thresholds.find((t) => t.productId === product.id);
  const [text, setText] = useState(rule ? String(rule.threshold) : '');
  return (
    // Marked optional when nothing in the plan reads this product at a threshold (UI test 2, finding 19).
    <Field label={`Threshold for ${product.name}${productsNeedingThreshold(plan).has(product.id) ? '' : ' (optional)'}`} className="w-40">
      <Input
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const v = e.target.value.trim() === '' ? NaN : Number(e.target.value.replace(',', '.'));
          const others = plan.thresholds.filter((t) => t.productId !== product.id);
          const next = Number.isFinite(v)
            ? [...others, { productId: product.id, threshold: v, positiveWhen: rule?.positiveWhen ?? ('score>=threshold' as const) }]
            : others;
          onChange({ ...plan, thresholds: next.sort((a, b) => a.productId.localeCompare(b.productId)) });
        }}
      />
    </Field>
  );
}

/** A group's value: chosen from the case list's values when the import is loaded, typed otherwise. */
function GroupInput({ label, value, values, onValue }: { label: string; value: string; values: string[] | null; onValue(v: string): void }) {
  if (!values) {
    return (
      <Field label={label}>
        <Input value={value} maxLength={120} onChange={(e) => onValue(e.target.value)} />
      </Field>
    );
  }
  const all = value && !values.includes(value) ? [value, ...values] : values;
  return (
    <Field label={label}>
      <Select value={value} onChange={(e) => onValue(e.target.value)}>
        {value === '' && <option value="">Choose</option>}
        {all.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/**
 * The plan's one pre-specified subgroup (#258 S4; evaluation review §2.3).
 * Changing it after the lock is an amendment, like every analysis setting.
 */
function SubgroupInput({ plan, fields, onChange }: { plan: AnalysisPlan; fields: SubgroupField[] | null; onChange(p: AnalysisPlan): void }) {
  const sg = plan.subgroup;
  const names = fields?.map((f) => f.field) ?? [];
  const options = sg && !names.includes(sg.field) ? [sg.field, ...names] : names;
  const values = sg && fields ? (fields.find((f) => f.field === sg.field)?.values ?? null) : null;
  const put = (patch: Partial<SubgroupPlan>) => sg && onChange({ ...plan, subgroup: { ...sg, ...patch } });
  const product = plan.products.find((p) => p.id === plan.productUnderTest)?.name ?? plan.productUnderTest;
  const ruleReady = sg && sg.groupA !== '' && sg.groupB !== '' && Number.isFinite(sg.margin) && Number.isInteger(sg.minN);
  return (
    <div className="space-y-2 md:col-span-4" data-testid="plan-subgroup">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Pre-specified subgroup" help="One comparison between two groups of a case-list column. Other subgroups stay exploratory.">
          <Select
            value={sg?.field ?? ''}
            onChange={(e) => {
              const field = e.target.value;
              if (!field) return onChange({ ...plan, subgroup: null });
              const vs = fields?.find((f) => f.field === field)?.values ?? [];
              onChange({
                ...plan,
                subgroup: {
                  field,
                  groupA: vs[0] ?? '',
                  groupB: vs[1] ?? '',
                  metric: sg?.metric ?? 'sensitivity',
                  productId: plan.productUnderTest,
                  margin: sg?.margin ?? 0.1,
                  verdictRule: 'newcombe-lower-above-minus-margin',
                  interval: sg?.interval ?? 'newcombe-independent',
                  minN: sg?.minN ?? 30,
                },
              });
            }}
          >
            <option value="">None</option>
            {options.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </Select>
        </Field>
        {sg && (
          <>
            <GroupInput label="Group A (comparison)" value={sg.groupA} values={values} onValue={(v) => put({ groupA: v })} />
            <GroupInput label="Group B (subgroup)" value={sg.groupB} values={values} onValue={(v) => put({ groupB: v })} />
            <Field label="Subgroup measure">
              <Select value={sg.metric} onChange={(e) => put({ metric: e.target.value as SubgroupPlan['metric'] })}>
                <option value="sensitivity">Sensitivity</option>
                <option value="specificity">Specificity</option>
              </Select>
            </Field>
            <NumberInput key={`m-${sg.field}`} label="Margin in percentage points" value={sg.margin} scale={100} onValue={(v) => put({ margin: v })} />
            <NumberInput key={`n-${sg.field}`} label="Fewest per group" help="In the measure’s denominator, per group." value={sg.minN} onValue={(v) => put({ minN: v })} />
            {/* Wide enough for its longest choice; the title gives it whole if it is still cut (UI test 2, finding 14). */}
            <Field label="Subgroup interval" className="md:col-span-2">
              <Select
                value={sg.interval}
                title={sg.interval === 'newcombe-independent' ? 'Newcombe, independent groups' : 'Cluster bootstrap'}
                onChange={(e) => put({ interval: e.target.value as SubgroupPlan['interval'] })}
              >
                <option value="newcombe-independent">Newcombe, independent groups</option>
                <option value="cluster-bootstrap">Cluster bootstrap</option>
              </Select>
            </Field>
          </>
        )}
      </div>
      {sg && ruleReady && (
        <div className="space-y-0.5 text-body-sm text-muted" data-testid="plan-subgroup-rule">
          {subgroupRuleText(sg, { product, alpha: plan.alpha, unit: plan.unitLevel, resampled: plan.bootstrap.cluster }).map((t, i) => (
            <p key={i}>{i >= 1 && i <= 4 ? `${i}. ${t}` : t}</p>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The plan's site case-mix standardisation (#258 S5; evaluation review §2.4).
 * The site column, the case-mix column (or a cross of two), the standard, the
 * measure, the comparison and the cross-check, with the plan in words before
 * the lock. Only column names and values are listed, never counts.
 */
function CaseMixInput({ plan, fields, onChange }: { plan: AnalysisPlan; fields: SubgroupField[] | null; onChange(p: AnalysisPlan): void }) {
  const cm = plan.caseMix;
  const names = fields?.map((f) => f.field) ?? [];
  const withCurrent = (v: string | undefined) => (v && !names.includes(v) ? [v, ...names] : names);
  const siteValues = cm && fields ? (fields.find((f) => f.field === cm.siteField)?.values ?? null) : null;
  const put = (patch: Partial<CaseMixPlan>) => cm && onChange({ ...plan, caseMix: { ...cm, ...patch } });
  const product = plan.products.find((p) => p.id === plan.productUnderTest)?.name ?? plan.productUnderTest;
  const ready = cm && cm.strata.every((s) => s !== '') && (cm.standard === 'pooled' || !!cm.standardSite) && (!cm.comparison || (cm.comparison.a !== '' && cm.comparison.b !== ''));
  const others = (exclude: string[]) => names.filter((n) => !exclude.includes(n));
  return (
    <div className="space-y-2 md:col-span-4" data-testid="plan-casemix">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Site case mix: site column" help="Standardise each site’s measure to one case mix. Declared now; changing it later is an amendment.">
          <Select
            value={cm?.siteField ?? ''}
            onChange={(e) => {
              const siteField = e.target.value;
              if (!siteField) return onChange({ ...plan, caseMix: null });
              const vs = fields?.find((f) => f.field === siteField)?.values ?? [];
              const stratum = cm && cm.strata[0] !== siteField ? cm.strata[0]! : (others([siteField])[0] ?? '');
              onChange({
                ...plan,
                caseMix: {
                  siteField,
                  strata: [stratum],
                  standard: 'pooled',
                  standardSite: null,
                  metric: cm?.metric ?? 'sensitivity',
                  productId: plan.productUnderTest,
                  method: 'direct-standardisation',
                  interval: 'cluster-bootstrap',
                  comparison: vs.length >= 2 ? { a: vs[0]!, b: vs[1]! } : null,
                  crossCheck: vs.length >= 2 ? 'mantel-haenszel' : 'none',
                },
              });
            }}
          >
            <option value="">None</option>
            {withCurrent(cm?.siteField).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </Select>
        </Field>
        {cm && (
          <>
            <Field label="Case-mix column">
              <Select value={cm.strata[0] ?? ''} onChange={(e) => put({ strata: [e.target.value, ...cm.strata.slice(1)].filter((s, i) => i === 0 || s !== e.target.value) })}>
                {cm.strata[0] === '' && <option value="">Choose</option>}
                {withCurrent(cm.strata[0]).filter((f) => f !== cm.siteField).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Crossed with (optional)">
              <Select value={cm.strata[1] ?? ''} onChange={(e) => put({ strata: e.target.value ? [cm.strata[0]!, e.target.value] : [cm.strata[0]!] })}>
                <option value="">None</option>
                {withCurrent(cm.strata[1]).filter((f) => f !== cm.siteField && f !== cm.strata[0]).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Standard case mix">
              <Select
                value={cm.standard === 'site' ? `site:${cm.standardSite ?? ''}` : 'pooled'}
                onChange={(e) => (e.target.value === 'pooled' ? put({ standard: 'pooled', standardSite: null }) : put({ standard: 'site', standardSite: e.target.value.slice(5) }))}
              >
                <option value="pooled">All sites pooled</option>
                {(siteValues ?? (cm.standardSite ? [cm.standardSite] : [])).map((v) => (
                  <option key={v} value={`site:${v}`}>
                    The case mix of {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Case-mix measure">
              <Select value={cm.metric} onChange={(e) => put({ metric: e.target.value as CaseMixPlan['metric'] })}>
                <option value="sensitivity">Sensitivity</option>
                <option value="specificity">Specificity</option>
              </Select>
            </Field>
            <div className="flex items-end pb-1">
              <Checkbox
                label="Compare two sites (site A minus site B)"
                checked={cm.comparison !== null}
                onChange={(e) =>
                  put(
                    e.target.checked
                      ? { comparison: { a: siteValues?.[0] ?? '', b: siteValues?.[1] ?? '' }, crossCheck: 'mantel-haenszel' }
                      : { comparison: null, crossCheck: 'none' },
                  )
                }
              />
            </div>
            {cm.comparison && (
              <>
                <GroupInput label="Site A" value={cm.comparison.a} values={siteValues} onValue={(v) => put({ comparison: { ...cm.comparison!, a: v } })} />
                <GroupInput label="Site B" value={cm.comparison.b} values={siteValues} onValue={(v) => put({ comparison: { ...cm.comparison!, b: v } })} />
                <div className="flex items-end pb-1">
                  <Checkbox
                    label="Mantel-Haenszel cross-check (Sato variance)"
                    checked={cm.crossCheck === 'mantel-haenszel'}
                    onChange={(e) => put({ crossCheck: e.target.checked ? 'mantel-haenszel' : 'none' })}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>
      {cm && ready && (
        <div className="space-y-0.5 text-body-sm text-muted" data-testid="plan-casemix-text">
          {caseMixPlanText(cm, { product, alpha: plan.alpha, unit: plan.unitLevel, resampled: plan.bootstrap.cluster }).map((t, i) => (
            <p key={i}>{t}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export function PlanEditor({
  plan,
  onChange,
  idPrefix = 'plan',
  subgroupFields = null,
  canChangeDomain = false,
  editProducts = false,
}: {
  plan: AnalysisPlan;
  onChange(p: AnalysisPlan): void;
  idPrefix?: string;
  /** The case list's stratum fields and values, when the import is loaded. */
  subgroupFields?: SubgroupField[] | null;
  /** A draft: it can still switch between radiology exams and pathology slides. */
  canChangeDomain?: boolean;
  /** The products are named here (a pathology study), not by the import. */
  editProducts?: boolean;
}) {
  const [more, setMore] = useState(false);
  const set = (patch: Partial<AnalysisPlan>) => onChange({ ...plan, ...patch });
  const unit = countedUnitWord(plan);
  const pathology = plan.domain === 'pathology';
  return (
    <div className="space-y-3" data-testid={`${idPrefix}-editor`}>
      <div className="grid gap-3 md:grid-cols-2">
        {canChangeDomain && (
          <Field label="Evaluates" className="md:col-span-2 md:w-80">
            <Select value={plan.domain} onChange={(e) => onChange(withDomain(plan, e.target.value as AnalysisPlan['domain']))}>
              <option value="radiology">Radiology exams</option>
              <option value="pathology">Pathology slides</option>
            </Select>
          </Field>
        )}
        <Field label="Title">
          <Input value={plan.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Field label="Intended use" help="What the product is used for, as the vendor states it." className="md:col-span-2">
          <Input value={plan.intendedUse} maxLength={300} onChange={(e) => set({ intendedUse: e.target.value })} />
        </Field>
        <Field label="Population" help="Who is in scope, and who is excluded." className="md:col-span-2">
          <Input
            value={plan.population.description}
            maxLength={300}
            onChange={(e) => set({ population: { ...plan.population, description: e.target.value } })}
          />
        </Field>
        <Field label="Sites" help="Comma-separated site codes.">
          <Input
            value={plan.population.sites.join(', ')}
            maxLength={300}
            onChange={(e) =>
              set({
                population: {
                  ...plan.population,
                  sites: e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter((s, i, all) => s !== '' || i < all.length - 1),
                },
              })
            }
          />
        </Field>
      </div>
      <div className="space-y-2">
        {plan.products.map((p, i) => (
          <div key={p.id} className="flex flex-wrap items-end gap-3" data-testid="plan-product">
            {editProducts ? (
              <Field label={`Product ${i + 1}: name`} help={`Plan id ${p.id}`} className="w-48">
                <Input value={p.name} maxLength={80} onChange={(e) => set({ products: plan.products.map((q) => (q.id === p.id ? { ...q, name: e.target.value } : q)) })} />
              </Field>
            ) : (
              <div className="w-48 min-w-0 pb-1.5">
                <span className="block truncate text-body text-fg" title={p.name}>
                  {p.name}
                </span>
                <span className="block text-caption text-subtle">Plan id {p.id}</span>
              </div>
            )}
            <Field label={`Version of ${p.name}`} className="w-40">
              <Input
                value={p.version}
                maxLength={40}
                onChange={(e) => set({ products: plan.products.map((q) => (q.id === p.id ? { ...q, version: e.target.value } : q)) })}
              />
            </Field>
            {!plan.scoring && <ThresholdInput plan={plan} product={p} onChange={onChange} />}
            {editProducts && plan.products.length > 1 && (
              <Button variant="secondary" size="xs" className="mb-0.5" onClick={() => onChange(withProductRemoved(plan, p.id))}>
                Remove {p.name || `product ${i + 1}`}
              </Button>
            )}
          </div>
        ))}
        {editProducts && plan.products.length < 10 && (
          <Button variant="secondary" size="xs" onClick={() => onChange(withProductAdded(plan))}>
            Add a product
          </Button>
        )}
        {plan.scoring ? (
          <p className="text-body-sm text-muted">The reference and every product are read on the scale below, and its cut-offs are the operating points: no threshold is set.</p>
        ) : (
          <p className="text-body-sm text-muted">{`A${unit === 'exam' ? 'n' : ''} ${unit} is positive when its score is at or above the threshold.`}</p>
        )}
      </div>
      {pathology && (
        <Field label="Endpoint" help="Scored: the reference and the products give a score or a grade, read at cut-offs." className="md:w-96">
          <Select
            value={plan.scoring ? 'scored' : 'yes-no'}
            onChange={(e) => onChange(withScoring(plan, e.target.value === 'scored' ? scoringFor('ki67') : null))}
          >
            <option value="yes-no">Yes or no, at a threshold on the product’s score</option>
            <option value="scored">Scored, at cut-offs (Ki-67, HER2, grade)</option>
          </Select>
        </Field>
      )}
      {plan.scoring && <ScoringInput plan={plan as AnalysisPlan & { scoring: ScoringPlan }} idPrefix={idPrefix} onChange={onChange} />}
      {pathology && !plan.scoring && <CellDetectionInput plan={plan} idPrefix={idPrefix} onChange={onChange} />}
      {pathology && <SlideQcInput plan={plan} idPrefix={idPrefix} onChange={onChange} />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {plan.products.length > 1 && (
          <Field label="Product under test">
            <Select value={plan.productUnderTest} onChange={(e) => onChange(withProductUnderTest(plan, e.target.value))}>
              {plan.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Primary endpoint">
          <Select
            value={plan.endpoints.primary.metric}
            onChange={(e) =>
              set({ endpoints: { ...plan.endpoints, primary: { ...plan.endpoints.primary, metric: e.target.value as EndpointMetric, target: null } } })
            }
          >
            {endpointChoices(plan).map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <TargetInput key={plan.endpoints.primary.metric} plan={plan} onChange={onChange} />
        <Field label={`${unit.charAt(0).toUpperCase()}${unit.slice(1)}s with no output`}>
          <Select
            value={plan.failureHandling.primary}
            onChange={(e) => set({ failureHandling: { ...plan.failureHandling, primary: e.target.value as AnalysisPlan['failureHandling']['primary'] } })}
          >
            <option value="intention-to-diagnose">Count against the product</option>
            <option value="exclude">Leave out</option>
          </Select>
        </Field>
        {plan.slideDisplay ? (
          <Field label="Slides shown" help="Display only. Models and exports use the stored pixels.">
            <Select
              value={plan.slideDisplay.colourProfile}
              onChange={(e) => set({ slideDisplay: { colourProfile: e.target.value as 'applied' | 'not-applied' } })}
            >
              <option value="not-applied">As stored</option>
              <option value="applied">Through the slide&apos;s colour profile</option>
            </Select>
          </Field>
        ) : null}
      </div>
      {!more ? (
        <Button variant="secondary" size="xs" onClick={() => setMore(true)}>
          More plan settings
        </Button>
      ) : (
        <div className="grid gap-3 md:grid-cols-4" data-testid={`${idPrefix}-more`}>
          <Field label="Alpha (two-sided)">
            <Input inputMode="decimal" value={String(plan.alpha)} onChange={(e) => set({ alpha: Number(e.target.value) })} />
          </Field>
          <Field label="Bootstrap resamples">
            <Input
              inputMode="numeric"
              value={String(plan.bootstrap.resamples)}
              onChange={(e) => set({ bootstrap: { ...plan.bootstrap, resamples: Number(e.target.value) } })}
            />
          </Field>
          <Field label="Bootstrap seed">
            <Input
              inputMode="numeric"
              value={String(plan.bootstrap.seed)}
              onChange={(e) => set({ bootstrap: { ...plan.bootstrap, seed: Number(e.target.value) } })}
            />
          </Field>
          <Field label="Resample by">
            <Select
              value={plan.bootstrap.cluster}
              onChange={(e) => set({ bootstrap: { ...plan.bootstrap, cluster: e.target.value as AnalysisPlan['bootstrap']['cluster'] } })}
            >
              <option value="patient">Patient</option>
              <option value="unit">Exam</option>
            </Select>
          </Field>
          <Field label="DeLong minimum per class" help="Fewest positive and fewest negative exams for a DeLong test.">
            <Input
              inputMode="numeric"
              value={String(plan.delongMinPerClass)}
              onChange={(e) => set({ delongMinPerClass: Number(e.target.value) })}
            />
          </Field>
          {plan.products.length > 1 && (
            <Field label="Paired comparison" help="Exact McNemar on positives and on negatives, and the paired AUC difference.">
              <Select
                value={plan.vendorPairs[0] ? plan.vendorPairs[0].b : ''}
                onChange={(e) =>
                  set({
                    vendorPairs: e.target.value
                      ? [{ a: plan.productUnderTest, b: e.target.value, tests: ['mcnemar-exact', 'delong-paired'] }]
                      : [],
                  })
                }
              >
                <option value="">None</option>
                {plan.products
                  .filter((p) => p.id !== plan.productUnderTest)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${plan.products.find((q) => q.id === plan.productUnderTest)?.name ?? ''} with ${p.name}`}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
          <div className="flex items-end pb-1.5">
            <Checkbox
              label="Also report the AUC"
              checked={plan.endpoints.secondary.some((e) => e.metric === 'auc' && e.productId === plan.productUnderTest)}
              onChange={(e) =>
                set({
                  endpoints: {
                    ...plan.endpoints,
                    secondary: e.target.checked
                      ? [...plan.endpoints.secondary, { id: 'auc', metric: 'auc', productId: plan.productUnderTest, target: null }]
                      : plan.endpoints.secondary.filter((x) => !(x.metric === 'auc' && x.productId === plan.productUnderTest)),
                  },
                })
              }
            />
          </div>
          <SubgroupInput plan={plan} fields={subgroupFields} onChange={onChange} />
          <CaseMixInput plan={plan} fields={subgroupFields} onChange={onChange} />
          <PrevalenceInput plan={plan} onChange={onChange} />
          <Field label="Notes" className="md:col-span-4" help="Free text. Never patient identifiers.">
            <Input value={plan.notes} maxLength={500} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
        </div>
      )}
    </div>
  );
}
