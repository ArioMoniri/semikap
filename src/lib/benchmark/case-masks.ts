/**
 * The image and both models' masks of each case a "Run on images"
 * comparison scored, kept for this session so the comparison page can open
 * a case in Review with both masks (#155). In memory only: nothing is
 * written to storage, and a reload forgets them (the page then says so).
 * Masks are kept gzip-compressed; the image is the File the person picked
 * (a reference, not a copy). The oldest cases are let go past
 * {@link MAX_CASES} cases or {@link MAX_BYTES} of kept masks, and all of them
 * when the profile changes ({@link clearCaseMasks}); a deleted comparison's
 * cases go with it ({@link forgetCaseMasks}).
 */
import type { Affine, Vec3 } from '../ohif/geometry';

export interface CaseMaskModel {
  /** `name@version`, as the records name the model. */
  id: string;
  name: string;
  /** The mask on the image's own grid, gzip-compressed. */
  labels: Uint8Array<ArrayBuffer>;
  /** Label value → name, as the model (or its mapping) names them. */
  names: Record<number, string>;
}

export interface CaseMasks {
  caseId: string;
  image: File;
  dims: Vec3;
  affineRas: Affine;
  models: CaseMaskModel[];
}

const MAX_CASES = 200;
/** Compressed mask bytes kept at most, over all cases. */
const MAX_BYTES = 256 * 1024 * 1024;
const byRecord = new Map<string, CaseMasks>();
let order: CaseMasks[] = [];
let keptBytes = 0;

const bytesOf = (e: CaseMasks) => e.models.reduce((n, m) => n + m.labels.byteLength, 0);

function drop(e: CaseMasks): void {
  const i = order.indexOf(e);
  if (i < 0) return;
  order.splice(i, 1);
  keptBytes -= bytesOf(e);
  for (const [id, x] of byRecord) if (x === e) byRecord.delete(id);
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The mask of a kept model, decompressed. */
export async function caseMaskLabels(m: CaseMaskModel): Promise<Uint8Array> {
  const stream = new Blob([m.labels]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Keep a case under the ids of the records made from it. `limits` replaces
 * {@link MAX_CASES} and {@link MAX_BYTES} (tests).
 */
export async function keepCaseMasks(
  recordIds: readonly string[],
  c: Omit<CaseMasks, 'models'> & {
    models: Array<Omit<CaseMaskModel, 'labels'> & { mask: Uint8Array }>;
  },
  limits: { cases?: number; bytes?: number } = {}
): Promise<void> {
  if (recordIds.length === 0) return;
  const entry: CaseMasks = {
    caseId: c.caseId,
    image: c.image,
    dims: c.dims,
    affineRas: c.affineRas,
    models: await Promise.all(
      c.models.map(async ({ mask, ...m }) => ({ ...m, labels: await gzip(mask) }))
    ),
  };
  forgetCaseMasks(recordIds);
  for (const id of recordIds) byRecord.set(id, entry);
  order.push(entry);
  keptBytes += bytesOf(entry);
  const maxCases = limits.cases ?? MAX_CASES;
  const maxBytes = limits.bytes ?? MAX_BYTES;
  // The newest case stays even when it alone is over the byte limit.
  while (order.length > 1 && (order.length > maxCases || keptBytes > maxBytes)) drop(order[0]!);
}

/** An entry no record points at any more is let go. */
function forgetIfUnused(id: string, e: CaseMasks): void {
  byRecord.delete(id);
  for (const x of byRecord.values()) if (x === e) return;
  drop(e);
}

/** Let go of the cases of these records (a deleted comparison's). */
export function forgetCaseMasks(recordIds: readonly string[]): void {
  for (const id of recordIds) {
    const e = byRecord.get(id);
    if (e) forgetIfUnused(id, e);
  }
}

/** Let go of every kept case (the profile changed). */
export function clearCaseMasks(): void {
  byRecord.clear();
  order = [];
  keptBytes = 0;
}

/** The kept case one of these records was made from, or null. */
export function caseMasksFor(recordIds: readonly string[]): CaseMasks | null {
  for (const id of recordIds) {
    const e = byRecord.get(id);
    if (e) return e;
  }
  return null;
}
