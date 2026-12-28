/**
 * The "Slide QC" block of the results page (#288 E7), as plain data: what
 * the plan evaluates and against which reference, what the reference flags,
 * then per QC product its sensitivity, specificity and PPV for any flag and
 * per class, at slide level and (tile flags) at tile level; and the main
 * endpoint on every slide and without the slides the QC reference flags,
 * side by side, the plan's primary named. Every number goes out as a
 * {@link Shown}: its value, the cluster bootstrap interval first, the Wilson
 * interval second, and its n.
 *
 * Pure module.
 */
import type { SlideQcPlan } from '../plan/plan';
import { count } from '../ui/format';
import type { AucMeasure, NotComputedMeasure, ProportionMeasure } from './engine';
import { showAuc, showProportion, type Shown } from './format';
import { cellPrimaryMeasures } from './format-cell-classes';
import { readerComparisonMeasures } from './format-readers';
import type { QcLevelResult, SlideQcResults } from './slide-qc';

export interface PageQcMeasure {
  /** `qc:<product>:<level>:<class or any>:<metric>`. */
  id: string;
  label: string;
  shown: Shown;
}

export interface PageQcLevel {
  level: 'slide' | 'tile';
  heading: string;
  /** What was counted, left out and resampled, in a sentence or two. */
  note: string;
  measures: PageQcMeasure[];
}

export interface PageQcProduct {
  id: string;
  heading: string;
  levels: PageQcLevel[];
}

export interface PageQcView {
  view: 'all-slides' | 'without-flagged';
  label: string;
  primary: boolean;
  /** "8 slides", "4 slides (4 the QC reference flags left out)". */
  slides: string;
  measure: PageQcMeasure | null;
  /** The plan's primary part by cell class (#288 E5), per product, on these slides; absent without cell classes. */
  cellClasses?: { heading: string; measures: PageQcMeasure[] }[];
  /** Readers against the product (#288 E4) on these slides; absent when the plan compares no readers. */
  readers?: { heading: string; measures: PageQcMeasure[] };
  reason: string | null;
}

export interface PageSlideQc {
  heading: 'Slide QC';
  /** The plan's QC section in words. */
  plan: string[];
  /** What the QC reference assessed and flags. */
  reference: string;
  products: PageQcProduct[];
  main: { heading: string; note: string; views: PageQcView[] };
}

const METRICS = [
  ['sensitivity', 'Sensitivity'],
  ['specificity', 'Specificity'],
  ['ppv', 'PPV'],
] as const;

/** The plan's slide-QC section in words, for the plan form and the locked plan. Plan values only: no data, no counts. */
export function slideQcPlanWords(q: SlideQcPlan): { label: string; text: string }[] {
  return [
    { label: 'QC products under test', text: q.products.map((p) => `${p.name}${p.version ? ` ${p.version}` : ''} (id ${p.id})`).join(', ') },
    { label: 'Flag classes', text: q.flagClasses.join(', ') },
    { label: 'Flags given per', text: q.unit === 'tile' ? `Tile of ${q.tileSizePx} × ${q.tileSizePx} level-0 pixels, the tiles of a slide resampled together; slides from their tiles` : 'Whole slide' },
    { label: 'QC reference', text: `The study’s QC reference file, made by: ${q.reference.description.trim()}` },
    {
      label: 'Main endpoint',
      text: `Reported on every slide and without the slides the QC reference flags; primary: ${q.mainEndpoint.primary === 'all-slides' ? 'every slide' : 'without the flagged slides'}`,
    },
  ];
}

const classWords = (k: string | null) => (k === null ? 'any flag' : k);

/** A measure of the main endpoint, whatever its kind. */
function showEndpoint(m: ProportionMeasure | AucMeasure | NotComputedMeasure, alpha: number): Shown {
  if (m.kind === 'proportion') return showProportion(m, alpha);
  if (m.kind === 'auc') return showAuc(m, alpha);
  return { value: 'Not computed', interval: m.reason, other: null, n: '', unit: '' };
}

function levelNote(l: QcLevelResult, tileSize: number | null): string {
  const u = l.level;
  const counted = `${count(l.units, u)} counted, from ${count(l.clusters, l.level === 'tile' ? 'slide' : l.resampled === 'patient' ? 'patient' : 'slide')}`;
  const left = l.noOutput > 0 ? `; ${count(l.noOutput, u)} the QC reference assessed ${l.noOutput === 1 ? 'has' : 'have'} no line from the product and ${l.noOutput === 1 ? 'is' : 'are'} left out` : '';
  const how =
    l.level === 'tile'
      ? `Tiles of ${tileSize ?? 0} × ${tileSize ?? 0} level-0 pixels; the tiles of a slide are resampled together (slide bootstrap).`
      : `A slide carries a class when the slide or any of its tiles does; ${l.resampled === 'patient' ? 'whole patients are resampled (patient bootstrap)' : 'single slides are resampled (slide bootstrap)'}.`;
  return `${counted}${left}. ${how}`;
}

/** The slide-QC block of a version's results, worded for the page. */
export function slideQcPage(
  q: SlideQcResults,
  alpha: number,
  /** For readers against the product (#288 E4): the products' names and the primary cut-off in words (" at the 30% cut-off"). */
  scored: { names: ReadonlyMap<string, string>; cutText: string } = { names: new Map(), cutText: '' },
): PageSlideQc {
  const tiles = q.unit === 'tile';
  const plan = [
    `QC products under test: ${q.products.map((p) => `${p.name}${p.version ? ` ${p.version}` : ''}`).join(', ')}.`,
    `Flag classes: ${q.flagClasses.join(', ')}. Flags are given per ${tiles ? `tile (${q.tileSizePx} × ${q.tileSizePx} level-0 pixels), and per slide from its tiles` : 'whole slide'}.`,
    `QC reference: the study’s QC reference file, made by: ${q.referenceDescription.trim()}.`,
    'TAMIAS does not flag slides itself: it compares the products’ flags with the reference’s.',
  ];
  const any = q.reference.flagged[0]!;
  const per = q.reference.flagged
    .slice(1)
    .map((f) => `${f.flagClass}: ${count(f.slides, 'slide')}${tiles ? ` (${count(f.tiles ?? 0, 'tile')})` : ''}`)
    .join('; ');
  const reference =
    `The QC reference assessed ${q.reference.assessedSlides} of ${count(q.reference.slides, 'slide')}${tiles ? ` (${count(q.reference.tiles ?? 0, 'tile')})` : ''} ` +
    `and flags ${count(any.slides, 'slide')}${tiles ? ` (${count(any.tiles ?? 0, 'tile')})` : ''}: ${per}.`;

  const products: PageQcProduct[] = q.products.map((p) => ({
    id: p.productId,
    heading: `${p.name}${p.version ? ` ${p.version}` : ''}`,
    levels: p.levels.map((l) => ({
      level: l.level,
      heading: l.level === 'tile' ? 'Per tile, clustered by slide' : 'Per slide',
      note: `${levelNote(l, q.tileSizePx)}${l.level === 'tile' && p.tilesNotInReference > 0 ? ` ${count(p.tilesNotInReference, 'tile')} the product lists ${p.tilesNotInReference === 1 ? 'is' : 'are'} not among the reference’s tiles and ${p.tilesNotInReference === 1 ? 'is' : 'are'} not used.` : ''}`,
      measures: l.classes.flatMap((c) =>
        METRICS.map(([key, label]) => ({
          id: `qc:${p.productId}:${l.level}:${c.flagClass ?? 'any'}:${key}`,
          label: `${label}, ${classWords(c.flagClass)}`,
          shown: showProportion(c[key], alpha),
        })),
      ),
    })),
  }));

  const primary = q.mainEndpoint.views.find((v) => v.primary)!;
  const views: PageQcView[] = q.mainEndpoint.views.map((v) => {
    const a = v.endpoint?.analyses.find((x) => x.role === 'primary') ?? null;
    return {
      view: v.view,
      label: v.view === 'all-slides' ? 'Every slide' : 'Without the slides the QC reference flags',
      primary: v.primary,
      slides: v.view === 'all-slides' ? count(v.slides, 'slide') : `${count(v.slides, 'slide')} (${q.mainEndpoint.flaggedSlides} flagged by the QC reference left out)`,
      measure: a ? { id: `qc:main:${v.view}`, label: a.measure.kind === 'not-computed' ? a.measure.metric : a.measure.label, shown: showEndpoint(a.measure, alpha) } : null,
      ...(v.cellClasses
        ? {
            cellClasses: v.cellClasses.map((x) => {
              const m = cellPrimaryMeasures(x.classes, `qc:main:${v.view}:cells:${x.productId}`, alpha, v.units.severalUnitsPerCluster);
              return { heading: `By cell class, ${m.part} (the plan’s primary part), ${x.name}${x.version ? ` ${x.version}` : ''}`, measures: m.measures };
            }),
          }
        : {}),
      ...(v.readers
        ? { readers: { heading: 'Readers against the product on these slides (product − readers’ mean)', measures: readerComparisonMeasures(v.readers, scored.names, scored.cutText, `qc:main:${v.view}:readers`) } }
        : {}),
      reason: v.reason,
    };
  });
  return {
    heading: 'Slide QC',
    plan,
    reference,
    products,
    main: {
      heading: 'Primary endpoint with and without the slides the QC reference flags',
      note: `The plan names ${primary.view === 'all-slides' ? 'every slide' : 'the slides the QC reference does not flag'} as primary; the verdict is read from it. Both are computed by the same results engine, primary analysis.`,
      views,
    },
  };
}
