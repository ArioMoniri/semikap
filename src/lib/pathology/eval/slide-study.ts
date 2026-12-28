/**
 * Join a pathology study's files into evaluation units, and check the data
 * before the plan is locked (#258 slice D2; strict review T3 and T6).
 *
 * The output is the same as the radiology import's: one {@link EvalUnit}
 * per slide (level `slide`, `clusterId` the patient), the files' hashes in
 * the {@link StudyFileHash} shape, and the plan's {@link DataFingerprint},
 * so the results engine takes either domain.
 *
 * The data check holds counts only (strict review T2: no product score, call
 * or result before the lock). It lists, by file row:
 * - problems that keep the plan from being locked: a slide id given twice, one
 *   slide file listed under two slide ids (the same SHA-256), a slide without a
 *   patient when the plan refuses those, a file giving one slide twice, and a
 *   score file for a product the plan does not have;
 * - warnings: one patient at more than one site (with global patient ids: it
 *   stays one patient, so its slides are resampled together), slides with no
 *   SHA-256 (they cannot be checked when opened), slides used as their own
 *   cluster, and patients left out by the exclusion list.
 *
 * {@link aggregateSlides} applies the plan's aggregation rule: slide units
 * become one unit per part (case) or per patient.
 */
import type { DataFingerprint, SlideHash } from '../../plan/fingerprint';
import { buildDataFingerprint } from '../../plan/fingerprint';
import type { AggregationPlan, AnalysisPlan } from '../../plan/plan';
import { byCodePoint } from '../../plan/canonical';
import { maxOf } from '../../stats/extent';
import type { Finding, ImageRef, Point2D } from '../../geometry/types';
import type { EvalUnit, EvalReference, QcAssessed } from '../../study/eval-unit';
import type { ParsedCellPoints } from './cell-points';
import type { ParsedExclusions, ParsedSlideManifest, SlideRecord } from './slide-manifest';
import type { ParsedScoredPositions, ParsedScoringRegion } from './scored-positions';
import { sameScale } from '../../plan/scoring';
import type { ParsedSlideReference, ParsedSlideScoreReference, ParsedSlideScores } from './slide-scores';
import type { ParsedQcFlags } from './slide-qc';
import { rowList, studyFileHash, type StudyFileHash } from './table';

export interface SlideStudyInput {
  manifest: ParsedSlideManifest;
  /** A yes/no reference, or (scored plan) a reference read on the plan's scale. */
  reference: ParsedSlideReference | ParsedSlideScoreReference;
  /** One score file per product. */
  outputs: ParsedSlideScores[];
  exclusions?: ParsedExclusions | null;
  /** The locked scoring region's annotation file (#288 E6): needed when the plan scores an annotated region. */
  scoringRegion?: ParsedScoringRegion | null;
  /** Where the reference and the products scored (#288 E6), each optional. */
  positions?: ParsedScoredPositions[];
  /** One score file per reader the scored plan declares (#288 E4), read on its scale. */
  readerOutputs?: ParsedSlideScores[];
  /** The study's QC reference file (#288 E7): needed when the plan evaluates a slide-QC product. */
  qcReference?: ParsedQcFlags | null;
  /** One flag file per QC product of the plan's `slideQc` (#288 E7). */
  qcOutputs?: ParsedQcFlags[];
  /** The reference's and the products' cell points (#288 E5), on a plan with cell classes. */
  cells?: ParsedCellPoints[];
}

/** Counts per product. No score, call or result. */
export interface ProductCheck {
  productId: string;
  /** Slides in the study with a score from this product. */
  slidesWithScore: number;
  /** Slides in the study with no output from this product (counted, never dropped). */
  slidesWithoutOutput: number;
  /** File rows whose slide is not in the slide list. */
  rowsNotInSlideList: number[];
  /** Groups of file rows that give one slide twice. */
  duplicateRows: number[][];
}

export interface SlideDataCheck {
  /** Slides in the study (after duplicates and exclusions are taken out). */
  slides: number;
  patients: number;
  parts: number;
  sites: number;
  /** Slides with a SHA-256 in the slide list. */
  slidesWithSha256: number;
  /** Slides with no patient id, each its own cluster. */
  slidesWithoutPatient: number;
  /**
   * Reference counts. A scored reference has no positive or negative before
   * the cut-offs are applied: `scored` counts the slides with a reference
   * score (absent for a yes/no reference), and `positive` and `negative` are 0.
   */
  reference: { positive: number; negative: number; missing: number; scored?: number; rowsNotInSlideList: number[]; duplicateRows: number[][] };
  products: ProductCheck[];
  /** Patients and their slides left out by the exclusion list; null without one. */
  excluded: { patients: number; slides: number } | null;
  leakage: {
    /** Slide-list rows of each patient seen at more than one site. */
    patientsAtSeveralSites: number[][];
    /** Slide-list rows that list one slide file (one SHA-256) under different slide ids. */
    sameSlideUnderSeveralIds: number[][];
  };
  /** Groups of slide-list rows with the same slide id. */
  duplicateSlideRows: number[][];
  /** Why the plan cannot be locked on this data. Empty when it can. */
  problems: string[];
  /** Things to know before locking. */
  notes: string[];
}

export interface SlideStudy {
  /** One unit per slide, sorted by slide key. */
  units: EvalUnit[];
  /** The slides behind the units, in the same order. */
  slides: SlideRecord[];
  /** Every file's hashes, D1 shape. */
  files: StudyFileHash[];
  /** The plan's data fingerprint; null while {@link SlideDataCheck.problems} is not empty. */
  fingerprint: DataFingerprint | null;
  check: SlideDataCheck;
}

const STRATA: readonly (keyof SlideRecord)[] = ['site', 'scanner', 'scannerModel', 'stain', 'stainBatch', 'specimen', 'tissue', 'magnification'];

function strataOf(s: SlideRecord): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of STRATA) {
    const v = s[k];
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

const groupRows = <T>(items: readonly T[], key: (x: T) => string | null, row: (x: T) => number): number[][] => {
  const m = new Map<string, number[]>();
  for (const x of items) {
    const k = key(x);
    if (k !== null) m.set(k, [...(m.get(k) ?? []), row(x)]);
  }
  return [...m.values()].filter((r) => r.length > 1).map((r) => [...r].sort((a, b) => a - b)).sort((a, b) => a[0]! - b[0]!);
};

/**
 * Join the files of a pathology study. `plan` gives the products and the
 * slide id rules; the manifest, reference and scores must have been read
 * with the same profile salt.
 */
export function joinSlideStudy(
  input: SlideStudyInput,
  plan: Pick<AnalysisPlan, 'products' | 'slideIds' | 'scoring' | 'slideQc'> & Partial<Pick<AnalysisPlan, 'detection' | 'matching'>>,
): SlideStudy {
  if (!plan.slideIds) throw new Error('A pathology plan needs its slide id rules (slideIds).');
  const problems: string[] = [];
  const notes: string[] = [];
  const all = input.manifest.slides;

  // Same slide id on two rows: none of them is used.
  const duplicateSlideRows = groupRows(all, (s) => s.slideKey, (s) => s.row);
  const dupKeys = new Set(all.filter((s) => duplicateSlideRows.some((g) => g.includes(s.row))).map((s) => s.slideKey));
  if (duplicateSlideRows.length > 0) {
    problems.push(`Slide list: ${duplicateSlideRows.map((g) => rowList(g)).join('; ')} give the same slide id. Each slide must be listed once.`);
  }
  // One slide file under two slide ids: it would be counted twice.
  const sameSlideUnderSeveralIds = groupRows(
    all.filter((s, i, xs) => xs.findIndex((y) => y.slideKey === s.slideKey && y.sha256 === s.sha256) === i),
    (s) => s.sha256,
    (s) => s.row,
  );
  if (sameSlideUnderSeveralIds.length > 0) {
    problems.push(`Slide list: ${sameSlideUnderSeveralIds.map((g) => rowList(g)).join('; ')} have the same slide SHA-256 under different slide ids: one slide file is listed more than once.`);
  }

  // Exclusions (for example a product's training patients).
  const excludedKeys = input.exclusions?.patientKeys ?? new Set<string>();
  const kept = all.filter((s) => !dupKeys.has(s.slideKey) && !(s.patientKey && excludedKeys.has(s.patientKey)));
  const excluded = input.exclusions
    ? {
        patients: new Set(all.filter((s) => s.patientKey && excludedKeys.has(s.patientKey)).map((s) => s.patientKey)).size,
        slides: all.filter((s) => !dupKeys.has(s.slideKey) && s.patientKey && excludedKeys.has(s.patientKey)).length,
      }
    : null;
  if (excluded && excluded.slides > 0) notes.push(`${excluded.slides} slide(s) of ${excluded.patients} patient(s) on the exclusion list were left out.`);

  const withoutPatient = kept.filter((s) => s.patientKey === null);
  if (withoutPatient.length > 0) {
    const rows = rowList(withoutPatient.map((s) => s.row));
    if (plan.slideIds.slidesWithoutPatient === 'refuse') problems.push(`Slide list: ${rows} have no patient id. Add it, or let the plan use such slides as their own cluster.`);
    else notes.push(`${withoutPatient.length} slide(s) have no patient id and are used as their own cluster.`);
  }

  // One patient at two sites (global ids only: per-site ids make them two patients).
  const sitesOf = new Map<string, Set<string>>();
  for (const s of kept) if (s.patientKey && s.site) sitesOf.set(s.patientKey, (sitesOf.get(s.patientKey) ?? new Set()).add(s.site));
  const multiSite = new Set([...sitesOf].filter(([, v]) => v.size > 1).map(([k]) => k));
  const patientsAtSeveralSites = groupRows(
    kept.filter((s) => s.patientKey && multiSite.has(s.patientKey)),
    (s) => s.patientKey,
    (s) => s.row,
  );
  if (patientsAtSeveralSites.length > 0) {
    notes.push(
      `${patientsAtSeveralSites.length} patient(s) have slides at more than one site (${patientsAtSeveralSites.map((g) => rowList(g)).join('; ')}). Each stays one patient, so its slides are resampled together.`,
    );
  }

  const noSha = kept.filter((s) => s.sha256 === null).length;
  if (noSha > 0) notes.push(`${noSha} slide(s) have no SHA-256 in the slide list, so they cannot be checked when opened.`);

  const keptKeys = new Set(kept.map((s) => s.slideKey));
  const allKeys = new Set(all.map((s) => s.slideKey));
  const notIn = (values: Map<string, { row: number }>) =>
    [...values]
      .filter(([k]) => !allKeys.has(k))
      .map(([, v]) => v.row)
      .sort((a, b) => a - b);

  // Reference. A scored plan needs every file read on its scale.
  const ref = input.reference;
  const scale = plan.scoring?.scale ?? null;
  const onScale = (fileScale: ParsedSlideScores['scale'] | undefined) => (scale ? !!fileScale && sameScale(fileScale, scale) : fileScale === undefined);
  const OTHER_SCALE = 'it was read on another scale than the plan’s. Read it again with the plan’s scale.';
  const refScale = 'scale' in ref ? ref.scale : undefined;
  if (!onScale(refScale)) problems.push(`Reference file: ${OTHER_SCALE}`);
  if (ref.duplicates.length > 0) problems.push(`Reference file: ${ref.duplicates.map((d) => rowList(d.rows)).join('; ')} give one slide twice.`);
  const refDup = new Set(ref.duplicates.map((d) => d.slideKey));
  const reference: SlideDataCheck['reference'] = {
    positive: 0,
    negative: 0,
    missing: 0,
    ...(refScale ? { scored: 0 } : {}),
    rowsNotInSlideList: notIn(ref.values),
    duplicateRows: ref.duplicates.map((d) => d.rows),
  };
  const refOf = (k: string): boolean | number | null => (refDup.has(k) ? null : (ref.values.get(k)?.value ?? null));
  for (const s of kept) {
    const v = refOf(s.slideKey);
    if (v === true) reference.positive++;
    else if (v === false) reference.negative++;
    else if (typeof v === 'number') reference.scored!++;
    else reference.missing++;
  }
  const referenceOf = (k: string): EvalReference => {
    const v = refOf(k);
    return refScale ? { positive: null, score: typeof v === 'number' ? v : null } : { positive: typeof v === 'boolean' ? v : null };
  };

  // Products.
  const productIds = new Set(plan.products.map((p) => p.id));
  const seen = new Set<string>();
  const products: ProductCheck[] = [];
  for (const o of input.outputs) {
    if (!productIds.has(o.productId)) problems.push(`Score file for ${JSON.stringify(o.productId)}: the plan has no such product.`);
    if (seen.has(o.productId)) problems.push(`Two score files are for ${JSON.stringify(o.productId)}. Give one file per product.`);
    if (!onScale(o.scale)) problems.push(`Score file for ${JSON.stringify(o.productId)}: ${OTHER_SCALE}`);
    seen.add(o.productId);
    if (o.duplicates.length > 0) problems.push(`Score file for ${JSON.stringify(o.productId)}: ${o.duplicates.map((d) => rowList(d.rows)).join('; ')} give one slide twice.`);
    const dup = new Set(o.duplicates.map((d) => d.slideKey));
    let withScore = 0;
    for (const k of keptKeys) if (!dup.has(k) && o.values.get(k)?.value != null) withScore++;
    products.push({
      productId: o.productId,
      slidesWithScore: withScore,
      slidesWithoutOutput: keptKeys.size - withScore,
      rowsNotInSlideList: notIn(o.values),
      duplicateRows: o.duplicates.map((d) => d.rows),
    });
  }
  products.sort((a, b) => byCodePoint(a.productId, b.productId));

  // Cell points (#288 E5): the reference's cells and each product's, on a plan with cell classes.
  const d = plan.detection ?? null;
  const cellPlan = d && 'cellClasses' in d ? d.cellClasses! : null;
  const cellFiles = input.cells ?? [];
  const refCells = cellFiles.find((c) => c.productId === null) ?? null;
  if (cellPlan && !refCells) problems.push('Reference cells: the plan reads the class of each cell; load the reference’s cell file.');
  if (!cellPlan && cellFiles.length > 0) problems.push('Cell files: the plan has no cell classes, so it takes no cell files.');
  const seenCells = new Set<string>();
  for (const cf of cellFiles) {
    const who = cf.productId === null ? 'the reference' : JSON.stringify(cf.productId);
    if (cf.productId !== null && !productIds.has(cf.productId)) problems.push(`Cell file for ${who}: the plan has no such product.`);
    if (seenCells.has(cf.productId ?? '')) problems.push(`Two cell files are for ${who}. Give one file each.`);
    seenCells.add(cf.productId ?? '');
    const outside = [...cf.cells.keys()].filter((k) => !allKeys.has(k)).length;
    if (outside > 0) notes.push(`Cell file for ${who}: ${outside} slide(s) are not in the slide list and are not used.`);
  }
  if (cellPlan && plan.matching?.unit === 'um') {
    const noMpp = kept.filter((s) => s.mpp === null);
    if (noMpp.length > 0) problems.push(`Slide list: ${rowList(noMpp.map((s) => s.row))} have no µm per pixel. The plan matches cells within a distance in µm; give each slide its µm per pixel.`);
  }
  const productOf = new Map(plan.products.map((p) => [p.id, p]));
  const cellsOn = (s: SlideRecord, cf: ParsedCellPoints): Finding[] => {
    // The slide list gives no level-0 size, and the matcher needs none: the frame is the slide's, unbounded.
    const image: ImageRef = { kind: 'slide-level0', slideKey: s.slideKey, dims: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], mppX: s.mpp?.x ?? 1, mppY: s.mpp?.y ?? 1, mppSource: 'sidecar', reader: 'tamias' };
    const who = cf.productId ?? 'reference';
    const version = cf.productId === null ? '' : (productOf.get(cf.productId)?.version ?? '');
    return (cf.cells.get(s.slideKey) ?? []).map((c) => ({
      id: `${who}:${c.id}`,
      image,
      shape: { kind: 'point', x: c.x, y: c.y },
      label: c.label,
      ...(c.score !== undefined ? { score: c.score } : {}),
      product: who,
      version,
      source: { format: 'geojson', fileSha256: cf.file.bytesSha256, index: Number(c.id.split('.')[0]) - 1 },
    }));
  };
  const cellsOf = (s: SlideRecord): Pick<EvalUnit, 'findings'> => {
    if (!cellPlan) return {};
    const findings: Record<string, Finding[]> = {};
    for (const cf of cellFiles) if (cf.productId !== null && productIds.has(cf.productId)) findings[cf.productId] = cellsOn(s, cf);
    return { findings };
  };

  // Where the slides were scored (#288 E6): the locked region file and the positions files.
  const region = plan.scoring?.region ?? null;
  const regionFile = input.scoringRegion ?? null;
  if (region?.source === 'annotated-region') {
    if (!regionFile) problems.push('Scoring region file: the plan scores an annotated region; load the annotation file it locks.');
    else if (regionFile.file.bytesSha256 !== region.annotationSha256) problems.push('Scoring region file: it is not the annotation file the plan locks (its SHA-256 differs).');
    else if (regionFile.label !== region.label) problems.push('Scoring region file: it was read for another region label than the plan’s.');
  } else if (regionFile) problems.push('Scoring region file: the plan scores the whole slide, so it takes no region file.');
  const positions = input.positions ?? [];
  const seenPositions = new Set<string>();
  for (const pf of positions) {
    const who = pf.productId === null ? 'the reference' : JSON.stringify(pf.productId);
    if (!plan.scoring) problems.push('Positions file: positions are checked against a scored plan’s region only.');
    if (pf.productId !== null && !productIds.has(pf.productId)) problems.push(`Positions file for ${who}: the plan has no such product.`);
    if (seenPositions.has(pf.productId ?? '')) problems.push(`Two positions files are for ${who}. Give one file each.`);
    seenPositions.add(pf.productId ?? '');
    const outside = [...pf.positions.keys()].filter((k) => !allKeys.has(k)).length;
    if (outside > 0) notes.push(`Positions file for ${who}: ${outside} slide(s) are not in the slide list and are not used.`);
  }
  const regionOf = (s: SlideRecord): Pick<EvalUnit, 'scoringRegion'> =>
    regionFile && region?.source === 'annotated-region' ? { scoringRegion: { polygons: regionFile.regions.get(s.slideKey) ?? [], mpp: s.mpp ? { x: s.mpp.x, y: s.mpp.y } : null } } : {};
  const positionsOf = (s: SlideRecord): Pick<EvalUnit, 'scoredPositions'> => {
    if (positions.length === 0) return {};
    const ref = positions.find((p) => p.productId === null);
    const products: Record<string, Point2D[]> = {};
    for (const p of positions) if (p.productId !== null) products[p.productId] = [...(p.positions.get(s.slideKey) ?? [])];
    return { scoredPositions: { ...(ref ? { reference: [...(ref.positions.get(s.slideKey) ?? [])] } : {}), products } };
  };

  // Readers (#288 E4): one score file each, on the plan's scale, for exactly the readers the plan declares.
  const declaredReaders = plan.scoring?.readers?.readers ?? [];
  const readerFiles = input.readerOutputs ?? [];
  const readerIds = new Set(declaredReaders.map((r) => r.id));
  const seenReaders = new Set<string>();
  for (const o of readerFiles) {
    const who = declaredReaders.find((r) => r.id === o.productId)?.name ?? JSON.stringify(o.productId);
    if (!readerIds.has(o.productId)) problems.push(`Reader score file for ${who}: the plan has no such reader.`);
    if (seenReaders.has(o.productId)) problems.push(`Two score files are for ${who}. Give one file per reader.`);
    if (!onScale(o.scale)) problems.push(`Reader score file for ${who}: ${OTHER_SCALE}`);
    if (o.duplicates.length > 0) problems.push(`Reader score file for ${who}: ${o.duplicates.map((d) => rowList(d.rows)).join('; ')} give one slide twice.`);
    seenReaders.add(o.productId);
  }
  for (const r of declaredReaders) if (!seenReaders.has(r.id)) problems.push(`Reader score file for ${r.name}: the plan compares this reader; load the reader’s scores.`);
  const readersOf = (s: SlideRecord): Pick<EvalUnit, 'readerScores'> => {
    if (declaredReaders.length === 0) return {};
    const out: Record<string, number | null> = {};
    for (const o of readerFiles) out[o.productId] = o.duplicates.some((d) => d.slideKey === s.slideKey) ? null : (o.values.get(s.slideKey)?.value ?? null);
    return { readerScores: out };
  };
  // Slide QC (#288 E7): the QC reference and one flag file per QC product.
  const qc = plan.slideQc ?? null;
  const qcRef = input.qcReference ?? null;
  const qcOut = input.qcOutputs ?? [];
  if (qc) {
    if (!qcRef) problems.push('QC reference file: the plan evaluates a slide-QC product; load the study’s QC reference file.');
    const qcIds = new Set(qc.products.map((p) => p.id));
    const seenQc = new Set<string>();
    for (const o of qcOut) {
      const who = JSON.stringify(o.productId);
      if (o.productId === null || !qcIds.has(o.productId)) problems.push(`QC flag file for ${who}: the plan has no such QC product.`);
      else if (seenQc.has(o.productId)) problems.push(`Two QC flag files are for ${who}. Give one file per QC product.`);
      seenQc.add(o.productId ?? '');
    }
    for (const p of qc.products) if (!seenQc.has(p.id)) problems.push(`QC flag file for ${JSON.stringify(p.id)}: none was loaded. Load the flags this QC product gave.`);
    for (const f of [qcRef, ...qcOut]) {
      if (!f) continue;
      if (f.unit !== qc.unit) problems.push(`${f.productId === null ? 'QC reference file' : `QC flag file for ${JSON.stringify(f.productId)}`}: it was read for ${f.unit === 'tile' ? 'tiles' : 'whole slides'}, but the plan flags ${qc.unit === 'tile' ? 'tiles' : 'whole slides'}.`);
      const outside = [...f.slides.keys()].filter((k) => !allKeys.has(k)).length;
      if (outside > 0) notes.push(`${f.productId === null ? 'QC reference file' : `QC flag file for ${JSON.stringify(f.productId)}`}: ${outside} slide(s) are not in the slide list and are not used.`);
    }
    const notAssessed = kept.filter((s) => qcRef && !qcRef.slides.has(s.slideKey)).length;
    if (qcRef && notAssessed > 0) notes.push(`QC reference file: ${notAssessed} slide(s) have no line, so they are not assessed for QC and are not flagged.`);
  } else if (qcRef || qcOut.length > 0) problems.push('QC files: the plan evaluates no slide-QC product, so it takes no QC reference or flag file.');
  const qcOf = (s: SlideRecord): Pick<EvalUnit, 'slideQc'> => {
    if (!qc) return {};
    const products: Record<string, QcAssessed[] | null> = {};
    for (const p of qc.products) products[p.id] = structuredClone(qcOut.find((o) => o.productId === p.id)?.slides.get(s.slideKey) ?? null);
    return { slideQc: { reference: structuredClone(qcRef?.slides.get(s.slideKey) ?? null), products } };
  };

  const slides = [...kept].sort((a, b) => byCodePoint(a.slideKey, b.slideKey));
  const units: EvalUnit[] = slides.map((s) => {
    const scores: Record<string, number | null> = {};
    for (const o of input.outputs) {
      const dup = o.duplicates.some((d) => d.slideKey === s.slideKey);
      scores[o.productId] = dup ? null : (o.values.get(s.slideKey)?.value ?? null);
    }
    const reference = referenceOf(s.slideKey);
    return {
      unitId: s.slideKey,
      clusterId: s.clusterKey,
      level: 'slide',
      strata: strataOf(s),
      reference: cellPlan && refCells ? { ...reference, findings: cellsOn(s, refCells) } : reference,
      scores,
      ...regionOf(s),
      ...positionsOf(s),
      ...qcOf(s),
      ...cellsOf(s),
      ...readersOf(s),
    };
  });

  const fileFps = [
    input.manifest.file,
    ref.file,
    ...input.outputs.map((o) => o.file),
    ...(input.exclusions ? [input.exclusions.file] : []),
    ...(regionFile ? [regionFile.file] : []),
    ...positions.map((p) => p.file),
    ...(qcRef ? [qcRef.file] : []),
    ...qcOut.map((o) => o.file),
    ...cellFiles.map((c) => c.file),
    ...readerFiles.map((o) => o.file),
  ];
  let fingerprint: DataFingerprint | null = null;
  if (problems.length === 0) {
    const hashes: SlideHash[] = all.filter((s) => s.sha256 !== null).map((s) => ({ slideKey: s.slideKey, size: s.size, sha256: s.sha256! }));
    fingerprint = buildDataFingerprint(fileFps, hashes);
  }

  const check: SlideDataCheck = {
    slides: kept.length,
    patients: new Set(kept.map((s) => s.clusterKey)).size,
    parts: new Set(kept.filter((s) => s.partKey).map((s) => s.partKey)).size,
    sites: new Set(kept.filter((s) => s.site).map((s) => s.site)).size,
    slidesWithSha256: kept.length - noSha,
    slidesWithoutPatient: withoutPatient.length,
    reference,
    products,
    excluded,
    leakage: { patientsAtSeveralSites, sameSlideUnderSeveralIds },
    duplicateSlideRows,
    problems,
    notes,
  };
  return { units, slides, files: fileFps.map(studyFileHash), fingerprint, check };
}

/** One part (case) or patient made from its slides by the plan's aggregation rule. */
export interface AggregatedUnit {
  /** The part key or the patient (cluster) key. */
  unitId: string;
  clusterId: string;
  level: 'case' | 'patient';
  /** The slide units combined, by unit id, sorted. */
  slideIds: string[];
  /** Stratum values shared by every slide of the group; a field that differs is left out. */
  strata: Record<string, string>;
  reference: EvalReference;
  scores: Record<string, number | null>;
}

/**
 * Combine slide units into parts or patients by the plan's rule:
 * - score: the highest (`max`, `any-positive`) or the mean (`mean`) slide
 *   score. A group in which any slide has no output has no output itself (a
 *   technical failure of part of a case is a failure of the case).
 * - reference: positive when any slide is positive; otherwise unknown when
 *   any slide has no reference; otherwise negative.
 * Slides without a part are their own part. Order-independent: groups and
 * their slides are taken in code-point order of their keys.
 */
export function aggregateSlides(units: readonly EvalUnit[], slides: readonly Pick<SlideRecord, 'slideKey' | 'partKey'>[], rule: AggregationPlan): AggregatedUnit[] {
  const slideOf = new Map(slides.map((s) => [s.slideKey, s]));
  const groups = new Map<string, EvalUnit[]>();
  for (const u of units) {
    const s = slideOf.get(u.unitId);
    if (!s) throw new Error('A unit has no slide in the slide list.');
    const g = rule.to === 'patient' ? u.clusterId : (s.partKey ?? s.slideKey);
    groups.set(g, [...(groups.get(g) ?? []), u]);
  }
  const products = [...new Set(units.flatMap((u) => Object.keys(u.scores)))].sort(byCodePoint);
  return [...groups.keys()].sort(byCodePoint).map((g) => {
    const us = [...groups.get(g)!].sort((a, b) => byCodePoint(a.unitId, b.unitId));
    const refs = us.map((u) => u.reference.positive);
    const positive = refs.includes(true) ? true : refs.includes(null) ? null : false;
    const scores: Record<string, number | null> = {};
    for (const p of products) {
      const xs = us.map((u) => u.scores[p] ?? null);
      if (xs.some((x) => x === null)) scores[p] = null;
      else scores[p] = rule.rule === 'mean' ? (xs as number[]).reduce((a, b) => a + b, 0) / xs.length : maxOf(xs as number[]);
    }
    const strata: Record<string, string> = {};
    for (const [k, v] of Object.entries(us[0]!.strata)) if (us.every((u) => u.strata[k] === v)) strata[k] = v;
    const clusters = new Set(us.map((u) => u.clusterId));
    return {
      unitId: g,
      clusterId: clusters.size === 1 ? us[0]!.clusterId : g,
      level: rule.to,
      slideIds: us.map((u) => u.unitId),
      strata,
      reference: { positive },
      scores,
    };
  });
}
