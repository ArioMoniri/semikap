/**
 * The files of a pathology study, read and joined the same way before the
 * lock (the draft's data, #258 D2) and after it (loading a locked study's
 * files again, `results/reload.ts`).
 *
 * {@link slideFilesFor} lists the files a plan needs: the slide list, the
 * reference and each product's scores always, then each reader's scores,
 * the scoring region and positions, the cell files and the QC files when the
 * plan has readers, an annotated region, cell classes or a slide-QC product.
 * {@link parseSlideFile} reads one with the profile's salt and the plan's
 * scale; {@link joinSlideFiles} joins them with `joinSlideStudy`, which
 * gives the data check and the data fingerprint the lock records.
 *
 * No DOM and no storage: the page hands in the bytes it read.
 */
import type { FileRole } from '../../plan/fingerprint';
import type { AnalysisPlan } from '../../plan/plan';
import { parseCellPoints, type ParsedCellPoints } from './cell-points';
import { parseExclusions, parseSlideManifest, type ParsedExclusions, type ParsedSlideManifest } from './slide-manifest';
import { parseSlideReference, parseSlideScores, type ParsedSlideReference, type ParsedSlideScoreReference, type ParsedSlideScores } from './slide-scores';
import { parseScoredPositions, parseScoringRegion, type ParsedScoredPositions, type ParsedScoringRegion } from './scored-positions';
import { parseQcFlags, type ParsedQcFlags } from './slide-qc';
import { joinSlideStudy, type SlideStudy } from './slide-study';
import type { PickedTable } from './table';

export type ParsedSlideFile =
  | ParsedSlideManifest
  | ParsedSlideReference
  | ParsedSlideScoreReference
  | ParsedSlideScores
  | ParsedExclusions
  | ParsedScoringRegion
  | ParsedScoredPositions
  | ParsedQcFlags
  | ParsedCellPoints;

/** The key of a study file: `<role>` or `<role>:<plan id>`. */
export const studyFileKey = (role: FileRole, productId: string | null) => (productId ? `${role}:${productId}` : role);

/** What the page calls a study file, for example "Scores of Product A". */
export function studyFileLabel(role: FileRole, product: string | null, domain: AnalysisPlan['domain']): string {
  switch (role) {
    case 'cases':
      return 'Case list';
    case 'slide-manifest':
      return 'Slide list';
    case 'reference':
      return 'Reference';
    case 'output':
      return `${domain === 'pathology' ? 'Scores' : 'Outputs'} of ${product}`;
    case 'reference-boxes':
      return 'Reference boxes';
    case 'output-boxes':
      return `Boxes of ${product}`;
    case 'exclusions':
      return 'Exclusion list';
    case 'scoring-region':
      return 'Scoring region';
    case 'reference-positions':
      return 'Reference positions';
    case 'output-positions':
      return `Positions of ${product}`;
    case 'qc-reference':
      return 'QC reference';
    case 'qc-output':
      return `QC flags of ${product}`;
    case 'reference-cells':
      return 'Reference cells';
    case 'output-cells':
      return `Cells of ${product}`;
    case 'reader-output':
      return `Scores of ${product}`;
  }
}

/** One file a pathology plan takes before the lock. */
export interface SlideFileSlot {
  key: string;
  role: FileRole;
  productId: string | null;
  label: string;
  /** The lock waits for every required file; an optional one is part of the data only when loaded. */
  required: boolean;
  /** Point and region files are GeoJSON; the rest are tables. */
  points: boolean;
}

/** The files the plan takes, in the order the page asks for them. */
export function slideFilesFor(plan: AnalysisPlan): SlideFileSlot[] {
  const out: SlideFileSlot[] = [];
  const add = (role: FileRole, who: { id: string; name: string } | null, required: boolean, points = false) =>
    out.push({ key: studyFileKey(role, who?.id ?? null), role, productId: who?.id ?? null, label: studyFileLabel(role, who?.name ?? null, 'pathology'), required, points });
  add('slide-manifest', null, true);
  add('reference', null, true);
  for (const p of plan.products) add('output', p, true);
  for (const r of plan.scoring?.readers?.readers ?? []) add('reader-output', r, true);
  if (plan.scoring?.region.source === 'annotated-region') {
    add('scoring-region', null, true, true);
    add('reference-positions', null, false, true);
    for (const p of plan.products) add('output-positions', p, false, true);
  }
  if (plan.detection?.cellClasses) {
    add('reference-cells', null, true, true);
    for (const p of plan.products) add('output-cells', p, true, true);
  }
  if (plan.slideQc) {
    add('qc-reference', null, true);
    for (const p of plan.slideQc.products) add('qc-output', p, true);
  }
  add('exclusions', null, false);
  return out;
}

/** Read one pathology study file with the profile's salt, on the plan's scale. Throws with the reader's plain message when it is refused. */
export async function parseSlideFile(role: FileRole, productId: string | null, file: PickedTable, salt: string, plan: AnalysisPlan): Promise<ParsedSlideFile> {
  const ids = plan.slideIds;
  if (!ids) throw new Error('A pathology plan needs its slide id rules.');
  const cellPlan = plan.detection && 'cellClasses' in plan.detection ? plan.detection.cellClasses! : null;
  switch (role) {
    case 'reference-cells':
    case 'output-cells':
      if (!cellPlan) throw new Error('The plan has no cell classes, so it takes no cell file.');
      return parseCellPoints(file, salt, role === 'output-cells' ? productId : null, cellPlan);
    case 'slide-manifest':
      return parseSlideManifest(file, salt, ids);
    case 'reference':
      return parseSlideReference(file, salt, plan.scoring?.scale ?? null);
    case 'output':
    case 'reader-output':
      return parseSlideScores(file, salt, productId!, plan.scoring?.scale ?? null, role);
    case 'scoring-region':
      if (!plan.scoring) throw new Error('The plan scores no region.');
      return parseScoringRegion(file, salt, plan.scoring.region);
    case 'reference-positions':
    case 'output-positions':
      return parseScoredPositions(file, salt, productId);
    case 'qc-reference':
    case 'qc-output':
      if (!plan.slideQc) throw new Error('The plan evaluates no slide-QC product.');
      return parseQcFlags(file, salt, plan.slideQc, role === 'qc-output' ? productId : null);
    default:
      return parseExclusions(file, salt, ids);
  }
}

/** Join the pathology files read for a plan (keyed by {@link studyFileKey}). The slide list and the reference are needed. */
export function joinSlideFiles(plan: AnalysisPlan, files: ReadonlyMap<string, ParsedSlideFile>): SlideStudy | { problem: string } {
  const get = <T extends ParsedSlideFile>(key: string) => files.get(key) as T | undefined;
  const manifest = get<ParsedSlideManifest>('slide-manifest');
  const reference = get<ParsedSlideReference | ParsedSlideScoreReference>('reference');
  if (!manifest || !reference) return { problem: 'Load the slide list and the reference.' };
  const each = <T extends ParsedSlideFile>(role: FileRole, list: readonly { id: string }[]) =>
    list.flatMap((p) => {
      const o = get<T>(studyFileKey(role, p.id));
      return o ? [o] : [];
    });
  const positions = [get<ParsedScoredPositions>('reference-positions'), ...each<ParsedScoredPositions>('output-positions', plan.products)].filter((x): x is ParsedScoredPositions => !!x);
  const cells = [get<ParsedCellPoints>('reference-cells'), ...each<ParsedCellPoints>('output-cells', plan.products)].filter((c): c is ParsedCellPoints => c !== undefined);
  return joinSlideStudy(
    {
      manifest,
      reference,
      outputs: each<ParsedSlideScores>('output', plan.products),
      exclusions: get<ParsedExclusions>('exclusions') ?? null,
      scoringRegion: get<ParsedScoringRegion>('scoring-region') ?? null,
      positions,
      readerOutputs: each<ParsedSlideScores>('reader-output', plan.scoring?.readers?.readers ?? []),
      qcReference: get<ParsedQcFlags>('qc-reference') ?? null,
      qcOutputs: each<ParsedQcFlags>('qc-output', plan.slideQc?.products ?? []),
      ...(cells.length > 0 ? { cells } : {}),
    },
    plan,
  );
}
