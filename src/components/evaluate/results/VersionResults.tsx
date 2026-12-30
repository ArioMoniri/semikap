/**
 * One locked version's results (#258 S3): the scope line, the verdict, every
 * product's measures (the primary analysis first, the sensitivity analysis
 * labelled), every vendor pair's tests, the matching tolerance and the
 * hashes. A scored endpoint (#288 E2) shows its agreement at the primary
 * cut-off first, labelled primary, then the other cut-offs and the
 * continuous scale, each labelled secondary. It renders a {@link PageVersion} and nothing else; every number in
 * it comes worded by lib/results/format.ts with its interval, n and unit.
 *
 * Every component here carries `data-result` (strict review T2).
 */
import type { PageAnalysis, PageCaseMix, PageMeasure, PagePair, PageProduct, PageSubgroup, PageVersion } from '../../../lib/results/page';
import type { PageTable, Verdict } from '../../../lib/results/format';
import type { PageReaders } from '../../../lib/results/format-readers';
import type { PageRegionCheck } from '../../../lib/results/format-region';
import type { PageScoredProduct, ScoredSection } from '../../../lib/results/format-scored';
import type { PageCellClassProduct } from '../../../lib/results/format-cell-classes';
import type { PagePredictive } from '../../../lib/results/format-predictive';
import type { PageSlideQc } from '../../../lib/results/format-slide-qc';
import { InlineMessage } from '../../ui/Panel';
import { HashLine } from '../HashLine';

/** One number: its label and value, then its interval, the other interval and its n. */
/**
 * A label that breaks between words, never at a hyphen inside one: "site =
 * site-a" and "30% cut-off" stay whole on a line (UI test 2, finding 14). The
 * text is unchanged; hyphenated words are only kept on one line.
 */
function Unbroken({ text }: { text: string }) {
  const parts = text.split(/(\s+)/);
  return (
    <>
      {parts.map((w, i) =>
        w.includes('-') ? (
          <span key={i} className="whitespace-nowrap">
            {w}
          </span>
        ) : (
          w
        )
      )}
    </>
  );
}

function MeasureRow({ m }: { m: PageMeasure }) {
  return (
    <div
      className="grid gap-x-4 gap-y-0.5 border-b border-line py-1.5 last:border-b-0 md:grid-cols-[minmax(9rem,13rem)_minmax(0,1fr)]"
      data-result="measure"
      data-measure={m.id}
      data-unit={m.shown.unit}
    >
      <div className="min-w-0">
        <div className="text-body-sm text-muted">
          <Unbroken text={m.label} />
        </div>
        <div className="break-words text-body font-medium tabular-nums text-fg" data-cell="value">
          {m.shown.value}
        </div>
      </div>
      {/* Prose, not a figure column: proportional figures, so a hyphen is not given a digit's width ("reference-positive", "Mid-p"; UI re-check N1). */}
      <div className="min-w-0 space-y-0.5 text-body-sm normal-nums" data-cells="prose">
        <div className="break-words text-fg" data-cell="interval">
          {m.shown.interval}
        </div>
        {m.shown.other && (
          <div className="break-words text-muted" data-cell="other">
            {m.shown.other}
          </div>
        )}
        <div className="break-words text-subtle" data-cell="n">
          {m.shown.n}
        </div>
      </div>
    </div>
  );
}

/**
 * PPV and NPV of one analysis (#288 E10): the study's own first, then the
 * values at the plan's declared prevalences, labelled secondary, with the
 * statement that those prevalences come from the plan and their sources.
 */
function PredictiveBlock({ p }: { p: PagePredictive }) {
  return (
    <div className="space-y-1" data-result="predictive" data-predictive={p.id}>
      <h6 className="text-body-sm font-medium text-fg">{p.heading}</h6>
      <p className="text-caption text-subtle" data-result="predictive-study-note">
        {p.studyNote}
      </p>
      <div className="rounded-sm border border-line px-2">
        {p.study.map((m) => (
          <MeasureRow key={m.id} m={m} />
        ))}
      </div>
      <div className="space-y-1 pt-1" data-result="predictive-declared" data-role="secondary">
        <h6 className="text-body-sm font-medium text-muted">{p.declaredHeading}</h6>
        <p className="text-caption text-subtle" data-result="predictive-declared-note">
          {p.declaredNote}
        </p>
        <ul className="list-disc space-y-0.5 pl-5 text-caption text-subtle" data-result="predictive-sources">
          {p.sources.map((t) => (
            <li key={t} className="break-words">
              {t}
            </li>
          ))}
        </ul>
        <div className="rounded-sm border border-line px-2">
          {p.declared.map((m) => (
            <MeasureRow key={m.id} m={m} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** One analysis (primary, or the labelled sensitivity analysis) of a product or a pair. */
function AnalysisBlock({ a, extra }: { a: PageAnalysis; extra?: string }) {
  return (
    <div className="space-y-1" data-result="analysis" data-role={a.role} data-rule={a.failureRule}>
      <h5 className={a.role === 'primary' ? 'text-body-sm font-medium text-fg' : 'text-body-sm font-medium text-muted'}>{a.title}</h5>
      {(a.rule || extra) && <p className="text-caption text-subtle">{[a.rule, extra].filter(Boolean).join(' ')}</p>}
      {a.table && <CountsTable table={a.table} kind="two-by-two" />}
      <div className="rounded-sm border border-line px-2">
        {a.measures.length > 0 ? (
          a.measures.map((m) => <MeasureRow key={m.id} m={m} />)
        ) : (
          <p className="py-1.5 text-body-sm text-muted">Nothing to compute: the plan gives no threshold and no AUC endpoint here.</p>
        )}
      </div>
      {a.predictive && <PredictiveBlock p={a.predictive} />}
    </div>
  );
}

function ProductBlock({ p }: { p: PageProduct }) {
  return (
    <section className="space-y-2" data-result="product" data-product={p.id} aria-label={`Results of ${p.heading}`}>
      <h4 className="text-body font-medium text-fg">{p.heading}</h4>
      <p className="text-body-sm text-muted">
        {p.threshold} {p.failures}
      </p>
      {p.analyses.map((a) => (
        <AnalysisBlock key={a.failureRule} a={a} />
      ))}
    </section>
  );
}

/** Readers against the product (#288 E4): the comparisons first (the primary one framed), then each reader, then inter-reader agreement. */
function ReadersBlock({ r }: { r: PageReaders }) {
  return (
    <section className="space-y-3" data-result="readers" aria-label={r.heading}>
      <h4 className="text-body font-medium text-fg">{r.heading}</h4>
      <p className="text-caption text-subtle">{r.note}</p>
      {r.comparisons.map((c) => (
        <div
          key={c.role}
          className={c.role === 'primary' ? 'space-y-1 rounded-sm border border-line-strong p-2' : 'space-y-1'}
          data-result="readers-comparison"
          data-role={c.role}
        >
          <h5 className={c.role === 'primary' ? 'text-body font-semibold text-fg' : 'text-body-sm font-medium text-muted'}>{c.title}</h5>
          <div className="rounded-sm border border-line px-2">
            {c.measures.map((m) => (
              <MeasureRow key={m.id} m={m} />
            ))}
          </div>
        </div>
      ))}
      <div className="space-y-1" data-result="readers-each">
        <h5 className="text-body-sm font-medium text-muted">Secondary: each reader against the reference</h5>
        <div className="rounded-sm border border-line px-2">
          {r.readers.map((m) => (
            <MeasureRow key={m.id} m={m} />
          ))}
        </div>
      </div>
      <div className="space-y-1" data-result="readers-between">
        <h5 className="text-body-sm font-medium text-muted">Context: agreement between the readers</h5>
        <div className="rounded-sm border border-line px-2">
          <MeasureRow m={r.interReader} />
        </div>
      </div>
    </section>
  );
}

/** The scoring region check (#288 E6): one line per reader or product, and a table of the slides outside the region. */
function RegionCheckBlock({ c }: { c: PageRegionCheck }) {
  return (
    <section className="space-y-1 rounded-sm border border-line p-2" data-result="region-check" data-all-inside={c.allInside ? 'true' : 'false'} aria-label={c.heading}>
      <h4 className="text-body font-medium text-fg">{c.heading}</h4>
      <p className="text-caption text-subtle">{c.rule}</p>
      {c.sources.map((s) => (
        <div key={s.name} className="space-y-1" data-result="region-source" data-status={s.status}>
          <p className={s.status === 'outside' ? 'text-body-sm font-medium text-fg' : 'text-body-sm text-muted'}>{s.line}</p>
          {s.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="text-body-sm normal-nums [&_td]:tabular-nums" aria-label={`Slides where ${s.name} scored outside the region`}>
                <thead>
                  <tr className="text-left text-muted">
                    <th scope="col" className="px-2 py-0.5 font-normal">
                      Slide
                    </th>
                    <th scope="col" className="px-2 py-0.5 text-right font-normal">
                      Items
                    </th>
                    <th scope="col" className="px-2 py-0.5 text-right font-normal">
                      Inside
                    </th>
                    <th scope="col" className="px-2 py-0.5 text-right font-normal">
                      Outside
                    </th>
                    <th scope="col" className="px-2 py-0.5 font-normal">
                      Farthest outside
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((r) => (
                    <tr key={r.slideKey} className="border-t border-line" data-slide={r.slideKey}>
                      <td className="px-2 py-0.5 font-mono text-caption">
                        {r.slideKey}
                        {r.excluded ? ' (left out)' : ''}
                      </td>
                      <td className="px-2 py-0.5 text-right">{r.items}</td>
                      <td className="px-2 py-0.5 text-right">{r.inside}</td>
                      <td className="px-2 py-0.5 text-right">{r.outside}</td>
                      <td className="px-2 py-0.5">{r.distance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

/**
 * A table of counts, the reference down and the product across: an ordinal
 * scale's confusion table (#288 E3), or a yes/no study's or a cut-off's 2 × 2
 * (UI test 2, finding 16). The diagonal, where they agree, is in bold.
 */
function CountsTable({ table, kind }: { table: PageTable; kind: 'confusion' | 'two-by-two' }) {
  return (
    <div className="overflow-x-auto">
      <table className="text-body-sm normal-nums [&_td]:tabular-nums" data-result={kind} aria-label={table.caption}>
        <caption className="pb-1 text-left text-caption text-subtle">{table.caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="px-2 py-0.5 text-left font-normal text-muted">
              Reference \ Product
            </th>
            {table.cols.map((l) => (
              <th key={l} scope="col" className="px-2 py-0.5 text-right font-medium text-fg">
                {l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.counts.map((row, i) => (
            <tr key={table.rows[i]} className="border-t border-line">
              <th scope="row" className="px-2 py-0.5 text-left font-medium text-fg">
                {table.rows[i]}
              </th>
              {row.map((v, j) => (
                <td key={table.cols[j]} className={i === j ? 'px-2 py-0.5 text-right font-medium text-fg' : 'px-2 py-0.5 text-right text-muted'} data-cell={`${i}-${j}`}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One section of a scored or a cell-class block: framed when primary, with its note, table and analyses. */
function SectionBlock({ s, kind }: { s: ScoredSection; kind: 'scored-section' | 'cell-class-section' }) {
  return (
    <div className={s.role === 'primary' ? 'space-y-2 rounded-sm border border-line-strong p-2' : 'space-y-2'} data-result={kind} data-role={s.role} data-section={s.id}>
      <h5 className={s.role === 'primary' ? 'text-body font-semibold text-fg' : 'text-body-sm font-medium text-muted'}>{s.heading}</h5>
      {s.note && <p className="text-caption text-subtle">{s.note}</p>}
      {s.table && <CountsTable table={{ caption: s.table.caption, rows: s.table.levels, cols: s.table.levels, counts: s.table.counts }} kind="confusion" />}
      {s.analyses.map((a) => (
        <AnalysisBlock key={a.failureRule + a.title} a={a} />
      ))}
    </div>
  );
}

/** A scored endpoint's agreement for one product: the primary cut-off first, then the secondary sections. */
function ScoredBlock({ p }: { p: PageScoredProduct }) {
  return (
    <section className="space-y-3" data-result="scored" data-product={p.id} aria-label={`Results of ${p.heading}`}>
      <h4 className="text-body font-medium text-fg">{p.heading}</h4>
      <p className="text-body-sm text-muted">{p.failures}</p>
      {p.sections.map((s) => (
        <SectionBlock key={s.id} s={s} kind="scored-section" />
      ))}
    </section>
  );
}

/** By cell class (#288 E5), for one product: the plan's class rule, then the primary part first and the others labelled secondary. */
function CellClassBlock({ p }: { p: PageCellClassProduct }) {
  return (
    <section className="space-y-3" data-result="cell-class" data-product={p.id} aria-label={`Results of ${p.heading}`}>
      <h4 className="text-body font-medium text-fg">{p.heading}</h4>
      <div className="space-y-0.5 text-caption text-subtle" data-result="cell-class-plan">
        {p.plan.map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
      <p className="text-body-sm text-muted">{p.failures}</p>
      {p.sections.map((s) => (
        <SectionBlock key={s.id} s={s} kind="cell-class-section" />
      ))}
    </section>
  );
}

function PairBlock({ p }: { p: PagePair }) {
  return (
    <section className="space-y-2" data-result="pair" data-pair={p.id} aria-label={p.heading}>
      <h4 className="text-body font-medium text-fg">{p.heading}</h4>
      {p.analyses.map((a) => (
        <AnalysisBlock key={a.failureRule} a={a} extra={a.units} />
      ))}
    </section>
  );
}

/** The plan's pre-specified subgroup: its verdict, the rule it was decided by, and its numbers. */
function SubgroupBlock({ s }: { s: PageSubgroup }) {
  const [intro, ...rest] = s.rule;
  const steps = rest.slice(0, -1);
  const tail = rest[rest.length - 1];
  return (
    <section className="space-y-2" data-result="subgroup" aria-label={s.heading}>
      <h4 className="text-body font-medium text-fg">{s.heading}</h4>
      <div className="space-y-0.5 rounded-sm border border-line-strong bg-raised p-2" data-result="subgroup-verdict" data-verdict={s.verdict.kind}>
        <p className="text-body font-semibold text-fg" data-testid="subgroup-verdict-headline">
          {s.verdict.headline}
        </p>
        {s.verdict.detail && <p className="text-body-sm text-muted">{s.verdict.detail}</p>}
        {s.verdict.note && <p className="text-body-sm text-muted">{s.verdict.note}</p>}
      </div>
      <div className="space-y-0.5 text-caption text-subtle" data-result="subgroup-rule">
        <p>{intro}</p>
        <ol className="list-decimal space-y-0.5 pl-5">
          {steps.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
        {tail && <p>{tail}</p>}
      </div>
      {s.analyses.map((a) => (
        <AnalysisBlock key={a.failureRule} a={a} />
      ))}
    </section>
  );
}

/**
 * The plan's site case-mix standardisation (#258 S5): the plan in words, the
 * caution, then per analysis the stratum rows first, crude and standardised
 * side by side per site, the comparison and its cross-check, and what was
 * left out or not estimable, named (medical review §4 and P6).
 */
function CaseMixBlock({ c }: { c: PageCaseMix }) {
  return (
    <section className="space-y-2" data-result="casemix" aria-label={c.heading}>
      <h4 className="text-body font-medium text-fg">{c.heading}</h4>
      <p className="text-body-sm text-fg" data-result="casemix-caution">
        {c.caution}
      </p>
      <div className="space-y-0.5 text-caption text-subtle" data-result="casemix-plan">
        {c.plan.map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
      {c.analyses.map((a) => (
        <div key={a.failureRule} className="space-y-1">
          <AnalysisBlock a={a} />
          {a.notes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-body-sm text-muted" data-result="casemix-notes" data-rule={a.failureRule}>
              {a.notes.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}

function VerdictBox({ verdict, endpoint }: { verdict: Verdict; endpoint: string }) {
  return (
    <div className="space-y-0.5 rounded-sm border border-line-strong bg-raised p-2" data-result="verdict" data-verdict={verdict.kind}>
      <p className="text-caption text-muted">{endpoint}</p>
      <p className="text-body font-semibold text-fg" data-testid="verdict-headline">
        {verdict.headline}
      </p>
      {verdict.detail && <p className="text-body-sm text-muted">{verdict.detail}</p>}
    </div>
  );
}

function Hashes({ page, digest }: { page: PageVersion; digest: string | null }) {
  return (
    <div className="space-y-1 border-t border-line pt-2" data-result="hashes">
      {page.hashes.map((h) => (
        <HashLine key={h.label} label={h.label} hash={h.value} testId={`v${page.version}-${h.label.toLowerCase().replace(/ /g, '-')}`} />
      ))}
      {digest && <HashLine label="Results digest" hash={digest} testId={`v${page.version}-results-digest`} />}
      <p className="text-caption text-subtle">
        The results digest is the SHA-256 of these numbers: the same plan and files give the same digest on any machine.
      </p>
    </div>
  );
}

/**
 * The primary endpoint on every slide and without the slides the QC
 * reference flags (#288 E7), side by side, the plan's primary named.
 */
function QcMainEndpoint({ main }: { main: PageSlideQc['main'] }) {
  return (
    <section className="space-y-2" data-result="qc-main" aria-label={main.heading}>
      <h4 className="text-body-sm font-medium text-fg">{main.heading}</h4>
      <p className="text-caption text-subtle" data-result="qc-main-note">
        {main.note}
      </p>
      {/* Side by side only where each card keeps room for its intervals (UI test 2, finding 14); stacked below 1280 px. */}
      <div className="grid gap-3 xl:grid-cols-2">
        {main.views.map((v) => (
          <div key={v.view} className="space-y-1 rounded-sm border border-line p-2" data-result="qc-view" data-view={v.view} data-primary={v.primary ? 'true' : 'false'}>
            <p className="text-body-sm font-medium text-fg">
              {v.label}
              {v.primary ? ' (primary)' : ' (secondary)'}
            </p>
            <p className="text-caption text-subtle" data-cell="slides">
              {v.slides}
            </p>
            {v.measure ? <MeasureRow m={v.measure} /> : <p className="text-body-sm text-muted">{v.reason}</p>}
            {v.cellClasses?.map((c) => (
              <div key={c.heading} className="space-y-1" data-result="qc-view-cells">
                <p className="text-caption text-subtle">{c.heading}</p>
                <div className="rounded-sm border border-line px-2">
                  {c.measures.map((m) => (
                    <MeasureRow key={m.id} m={m} />
                  ))}
                </div>
              </div>
            ))}
            {v.readers && (
              <div className="space-y-1" data-result="qc-view-readers">
                <p className="text-caption text-subtle">{v.readers.heading}</p>
                <div className="rounded-sm border border-line px-2">
                  {v.readers.measures.map((m) => (
                    <MeasureRow key={m.id} m={m} />
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The slide-QC block (#288 E7): the plan's QC section, what the reference flags, and each QC product's measures. */
function SlideQcBlock({ q }: { q: PageSlideQc }) {
  return (
    <section className="space-y-2" data-result="slide-qc" aria-label={q.heading}>
      <h4 className="text-body font-medium text-fg">{q.heading}</h4>
      <div className="space-y-0.5 text-caption text-subtle" data-result="qc-plan">
        {q.plan.map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
      <p className="text-body-sm text-fg" data-result="qc-reference">
        {q.reference}
      </p>
      {q.products.map((p) => (
        <section key={p.id} className="space-y-2" data-result="qc-product" data-product={p.id} aria-label={`Slide QC of ${p.heading}`}>
          <h5 className="text-body-sm font-medium text-fg">{p.heading}</h5>
          {p.levels.map((l) => (
            <div key={l.level} className="space-y-1" data-result="qc-level" data-level={l.level}>
              <p className="text-body-sm font-medium text-muted">{l.heading}</p>
              <p className="text-caption text-subtle" data-result="qc-level-note">
                {l.note}
              </p>
              <div>
                {l.measures.map((m) => (
                  <MeasureRow key={m.id} m={m} />
                ))}
              </div>
            </div>
          ))}
        </section>
      ))}
    </section>
  );
}

/** The results of one version, with its own red banner when it is an amendment made after results were seen. */
export function VersionResults({ page, digest }: { page: PageVersion; digest: string | null }) {
  return (
    <section
      className="space-y-3 rounded-sm border border-line bg-raised p-3"
      data-result="version"
      data-version={page.version}
      data-primary={page.primary ? 'true' : 'false'}
      aria-label={`Results of version ${page.version}`}
    >
      {page.banner && (
        <div className="rounded-sm border border-danger bg-danger/10 p-2" data-result="version-banner">
          <InlineMessage tone="danger" role="note">
            {page.banner}
          </InlineMessage>
        </div>
      )}
      <h3 className="text-body font-medium text-fg">{page.label.startsWith('Version ') ? page.label : `Version ${page.version}: ${page.label}`}</h3>
      <VerdictBox verdict={page.verdict} endpoint={page.endpoint} />
      <p className="text-body-sm text-fg" data-result="scope" data-testid={`v${page.version}-scope`}>
        {page.scope}
      </p>
      <p className="text-caption text-subtle">{page.intervalNote}</p>
      {page.slideQc && <QcMainEndpoint main={page.slideQc.main} />}
      {page.regionCheck && <RegionCheckBlock c={page.regionCheck} />}
      {page.scored.map((p) => (
        <ScoredBlock key={p.id} p={p} />
      ))}
      {page.readers && <ReadersBlock r={page.readers} />}
      {page.products.map((p) => (
        <ProductBlock key={p.id} p={p} />
      ))}
      {page.pairs.map((p) => (
        <PairBlock key={p.id} p={p} />
      ))}
      {page.subgroup && <SubgroupBlock s={page.subgroup} />}
      {page.caseMix && <CaseMixBlock c={page.caseMix} />}
      {page.detection.map((p) => (
        <ProductBlock key={p.id} p={p} />
      ))}
      {page.cellClasses?.map((p) => (
        <CellClassBlock key={p.id} p={p} />
      ))}
      {page.slideQc && <SlideQcBlock q={page.slideQc} />}
      {(page.tolerance || page.notComputed.length > 0) && (
        <div className="space-y-1 text-body-sm text-muted" data-result="matching">
          {page.tolerance && <p data-testid={`v${page.version}-tolerance`}>Matching: {page.tolerance}</p>}
          {page.notComputed.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </div>
      )}
      <Hashes page={page} digest={digest} />
    </section>
  );
}

/** A version before its numbers are computed (or while its files are loaded again): its label and banner only. */
export function VersionPending({ version, label, banner, primary }: { version: number; label: string; banner: string | null; primary: boolean }) {
  return (
    <section
      className="space-y-2 rounded-sm border border-line bg-raised p-3"
      data-result="version"
      data-version={version}
      data-primary={primary ? 'true' : 'false'}
      aria-label={`Results of version ${version}`}
    >
      {banner && (
        <div className="rounded-sm border border-danger bg-danger/10 p-2" data-result="version-banner">
          <InlineMessage tone="danger" role="note">
            {banner}
          </InlineMessage>
        </div>
      )}
      <h3 className="text-body font-medium text-fg">{label.startsWith('Version ') ? label : `Version ${version}: ${label}`}</h3>
      <p className="text-body-sm text-muted">Not computed yet: the results need the study’s files.</p>
    </section>
  );
}
