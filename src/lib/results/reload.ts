/**
 * Loading a locked study's files again (#258 slice S3). The study store keeps
 * the plan, the data fingerprint and the audit chain, never the rows. After a
 * reload the results page asks for the same files, checks each one against
 * the locked data fingerprint, and refuses one that differs, saying which
 * file and why.
 *
 * Decision 1: a file saved again with other line ends, a byte-order mark or
 * reordered rows has the same content hash and is the same data; any other
 * change is a different file, and a different file would be a new study.
 *
 * No DOM and no storage: the page hands in the bytes it read.
 */
import { parseCellPoints, type ParsedCellPoints } from '../pathology/eval/cell-points';
import { parseExclusions, parseSlideManifest, type ParsedExclusions, type ParsedSlideManifest, type SlideRecord } from '../pathology/eval/slide-manifest';
import {
  parseSlideReference,
  parseSlideScores,
  type ParsedSlideReference,
  type ParsedSlideScoreReference,
  type ParsedSlideScores,
} from '../pathology/eval/slide-scores';
import { parseScoredPositions, parseScoringRegion, type ParsedScoredPositions, type ParsedScoringRegion } from '../pathology/eval/scored-positions';
import { parseQcFlags, type ParsedQcFlags } from '../pathology/eval/slide-qc';
import { joinSlideStudy } from '../pathology/eval/slide-study';
import { sameContent, type DataFingerprint, type FileRole } from '../plan/fingerprint';
import { importFingerprint } from '../plan/from-import';
import type { AnalysisPlan } from '../plan/plan';
import type { EvalUnit } from '../study/eval-unit';
import {
  joinStudy,
  parseBoxes,
  parseCases,
  parseOutput,
  parseReference,
  studyDataFiles,
  type ParsedBoxes,
  type ParsedCases,
  type ParsedOutput,
  type ParsedReference,
  type StudyInput,
} from '../study/import';

/** One file the locked fingerprint lists. */
export interface ExpectedFile {
  /** `<role>` or `<role>:<plan product id>`. */
  key: string;
  role: FileRole;
  productId: string | null;
  /** What the page calls it, for example "Outputs of Product A". */
  label: string;
  size: number;
  bytesSha256: string;
  contentSha256: string;
}

const fileKey = (role: FileRole, productId: string | null) => (productId ? `${role}:${productId}` : role);

function labelOf(role: FileRole, product: string | null, domain: AnalysisPlan['domain']): string {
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

const ORDER: FileRole[] = ['cases', 'slide-manifest', 'reference', 'reference-boxes', 'reference-cells', 'output', 'output-boxes', 'output-cells', 'exclusions', 'scoring-region', 'reference-positions', 'output-positions', 'qc-reference', 'qc-output', 'reader-output'];

/** The files a locked study needs again, in the order the page asks for them. */
export function expectedFiles(fp: DataFingerprint, plan: Pick<AnalysisPlan, 'products' | 'domain' | 'slideQc' | 'scoring'>): ExpectedFile[] {
  // A QC flag file belongs to a slide-QC product (#288 E7), a reader's score file to a reader (#288 E4),
  // the others to a product of the main endpoint.
  const readers = ('scoring' in plan ? plan.scoring?.readers?.readers : undefined) ?? [];
  const productsOf = (role: FileRole): readonly { id: string; name: string }[] =>
    role === 'qc-output' ? (plan.slideQc?.products ?? []) : role === 'reader-output' ? readers : plan.products;
  const name = (role: FileRole, id: string) => productsOf(role).find((p) => p.id === id)?.name ?? id;
  const at = (role: FileRole, id: string | null) => productsOf(role).findIndex((p) => p.id === id);
  return [...fp.files]
    .sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || at(a.role, a.productId) - at(b.role, b.productId))
    .map((f) => ({
      key: fileKey(f.role, f.productId),
      role: f.role,
      productId: f.productId,
      label: labelOf(f.role, f.productId ? name(f.role, f.productId) : null, plan.domain),
      size: f.size,
      bytesSha256: f.bytesSha256,
      contentSha256: f.contentSha256,
    }));
}

export type FileCheck = { ok: true; note: string | null } | { ok: false; message: string };

/** Compare one file loaded again with the file the plan was locked with. */
export function checkReloaded(expected: ExpectedFile, got: { size: number; bytesSha256: string; contentSha256: string }): FileCheck {
  if (got.contentSha256 === expected.contentSha256) {
    return {
      ok: true,
      note:
        got.bytesSha256 === expected.bytesSha256
          ? null
          : 'Saved again (other line ends, row or column order): its content is the content the plan was locked with.',
    };
  }
  const size = got.size === expected.size ? `the same size, ${got.size} bytes` : `${got.size} bytes instead of ${expected.size}`;
  return {
    ok: false,
    message:
      `${expected.label}: refused. This is not the file the plan was locked with: its content hash is ${got.contentSha256.slice(0, 12)}… ` +
      `instead of ${expected.contentSha256.slice(0, 12)}… (${size}). Load the file the study was locked on; different data would be a new study.`,
  };
}

/**
 * The last check, once every file is read and joined: the fingerprint the
 * files make must say what the locked one says. Null when it does.
 */
export function fingerprintProblem(locked: DataFingerprint, rebuilt: DataFingerprint | null): string | null {
  if (!rebuilt) return 'These files cannot be joined into the locked study; see the problems above.';
  if (sameContent(locked, rebuilt)) return null;
  return 'Together these files do not match the locked data fingerprint (a slide list entry or a file is missing or extra). Load exactly the files the study was locked on.';
}

// ---------------------------------------------------------------------------
// Reading the files and joining them
// ---------------------------------------------------------------------------

/** The rows a locked study's results are computed from. Never stored. */
export interface LoadedRows {
  units: EvalUnit[];
  /** The slides behind slide units (pathology), for the plan's aggregation rule; null for radiology. */
  slides: SlideRecord[] | null;
}

export interface PickedFile {
  name: string;
  bytes: Uint8Array;
}

type Parsed =
  | ParsedCases
  | ParsedReference
  | ParsedOutput
  | ParsedBoxes
  | ParsedSlideManifest
  | ParsedSlideReference
  | ParsedSlideScoreReference
  | ParsedSlideScores
  | ParsedExclusions
  | ParsedScoringRegion
  | ParsedScoredPositions
  | ParsedQcFlags
  | ParsedCellPoints;

/** One file read again: whether it is the locked file, and what it says (kept only in memory). */
export interface ReadFile {
  check: FileCheck;
  parsed: Parsed | null;
}

/** The plan's slide-QC section; a QC file of a plan without one is refused. */
function qcPlanOf(plan: AnalysisPlan): NonNullable<AnalysisPlan['slideQc']> {
  if (!plan.slideQc) throw new Error('The plan evaluates no slide-QC product.');
  return plan.slideQc;
}

/** Read one file the locked study lists, with the profile's salt, and compare it with the locked file. */
export async function readLockedFile(e: ExpectedFile, file: PickedFile, salt: string, plan: AnalysisPlan): Promise<ReadFile> {
  const product = plan.products.find((p) => p.id === e.productId);
  const named = product ? { name: product.name, version: product.version } : { name: 'reference' };
  let parsed: Parsed;
  let hash: { size: number; bytesSha256: string; contentSha256: string };
  try {
    if (plan.domain === 'pathology') {
      const ids = plan.slideIds;
      if (!ids) throw new Error('A pathology plan needs its slide id rules.');
      const picked = { name: file.name, bytes: file.bytes };
      const cellPlan = plan.detection && 'cellClasses' in plan.detection ? plan.detection.cellClasses! : null;
      if ((e.role === 'reference-cells' || e.role === 'output-cells') && !cellPlan) throw new Error('The plan has no cell classes, so it takes no cell file.');
      const p =
        e.role === 'reference-cells' || e.role === 'output-cells'
          ? await parseCellPoints(picked, salt, e.role === 'output-cells' ? e.productId! : null, cellPlan!)
          : e.role === 'slide-manifest'
          ? await parseSlideManifest(picked, salt, ids)
          : e.role === 'reference'
            ? await parseSlideReference(picked, salt, plan.scoring?.scale ?? null)
            : e.role === 'output' || e.role === 'reader-output'
              ? await parseSlideScores(picked, salt, e.productId!, plan.scoring?.scale ?? null, e.role)
              : e.role === 'scoring-region'
                ? await parseScoringRegion(picked, salt, plan.scoring!.region)
                : e.role === 'reference-positions' || e.role === 'output-positions'
                  ? await parseScoredPositions(picked, salt, e.productId)
                  : e.role === 'qc-reference' || e.role === 'qc-output'
                    ? await parseQcFlags(picked, salt, qcPlanOf(plan), e.role === 'qc-output' ? e.productId : null)
                    : await parseExclusions(picked, salt, ids);
      parsed = p;
      hash = p.file;
    } else {
      const p =
        e.role === 'cases'
          ? await parseCases(file.name, file.bytes, salt)
          : e.role === 'reference'
            ? await parseReference(file.name, file.bytes, salt)
            : e.role === 'output'
              ? await parseOutput(file.name, file.bytes, salt, named)
              : await parseBoxes(file.name, file.bytes, salt, named, e.role === 'reference-boxes' ? 'reference-boxes' : 'output-boxes');
      parsed = p;
      hash = p.hash;
    }
  } catch (err) {
    return { check: { ok: false, message: `${e.label}: ${(err as Error).message}` }, parsed: null };
  }
  const check = checkReloaded(e, hash);
  return { check, parsed: check.ok ? parsed : null };
}

/**
 * Join the files read again (every expected file, each accepted by
 * {@link readLockedFile}) into the study's units, and check the joined files
 * against the locked fingerprint as a whole.
 */
export function joinLockedFiles(plan: AnalysisPlan, locked: DataFingerprint, files: ReadonlyMap<string, Parsed>): { rows: LoadedRows } | { problem: string } {
  const get = <T extends Parsed>(key: string) => files.get(key) as T | undefined;
  try {
    if (plan.domain === 'pathology') {
      const manifest = get<ParsedSlideManifest>('slide-manifest');
      const reference = get<ParsedSlideReference | ParsedSlideScoreReference>('reference');
      if (!manifest || !reference) return { problem: 'Load the slide list and the reference.' };
      const outputs = plan.products.flatMap((p) => {
        const o = get<ParsedSlideScores>(fileKey('output', p.id));
        return o ? [o] : [];
      });
      const positions = [get<ParsedScoredPositions>('reference-positions'), ...plan.products.map((p) => get<ParsedScoredPositions>(fileKey('output-positions', p.id)))].filter(
        (x): x is ParsedScoredPositions => !!x,
      );
      const qcOutputs = (plan.slideQc?.products ?? []).flatMap((p) => {
        const o = get<ParsedQcFlags>(fileKey('qc-output', p.id));
        return o ? [o] : [];
      });
      const cells = [get<ParsedCellPoints>('reference-cells'), ...plan.products.map((p) => get<ParsedCellPoints>(fileKey('output-cells', p.id)))].filter((c): c is ParsedCellPoints => c !== undefined);
      const s = joinSlideStudy(
        {
          manifest,
          reference,
          outputs,
          exclusions: get<ParsedExclusions>('exclusions') ?? null,
          scoringRegion: get<ParsedScoringRegion>('scoring-region') ?? null,
          positions,
          readerOutputs: (plan.scoring?.readers?.readers ?? []).flatMap((r) => {
            const o = get<ParsedSlideScores>(fileKey('reader-output', r.id));
            return o ? [o] : [];
          }),
          qcReference: get<ParsedQcFlags>('qc-reference') ?? null,
          qcOutputs,
          ...(cells.length > 0 ? { cells } : {}),
        },
        plan,
      );
      if (s.check.problems.length > 0) return { problem: s.check.problems.join(' ') };
      const problem = fingerprintProblem(locked, s.fingerprint);
      return problem ? { problem } : { rows: { units: s.units, slides: s.slides } };
    }
    const cases = get<ParsedCases>('cases');
    const reference = get<ParsedReference>('reference');
    if (!cases || !reference) return { problem: 'Load the case list and the reference.' };
    const input: StudyInput = {
      cases,
      reference,
      products: plan.products.flatMap((p) => {
        const output = get<ParsedOutput>(fileKey('output', p.id));
        const boxes = get<ParsedBoxes>(fileKey('output-boxes', p.id));
        return output ? [{ output, ...(boxes ? { boxes } : {}) }] : [];
      }),
      ...(get<ParsedBoxes>('reference-boxes') ? { referenceBoxes: get<ParsedBoxes>('reference-boxes')! } : {}),
    };
    const joined = joinStudy(input);
    const problem = fingerprintProblem(locked, importFingerprint(studyDataFiles(input), plan.products));
    return problem ? { problem } : { rows: { units: joined.units, slides: null } };
  } catch (err) {
    return { problem: (err as Error).message };
  }
}
