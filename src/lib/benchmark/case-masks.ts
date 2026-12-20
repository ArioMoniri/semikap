/**
 * The image and both models' masks of each case a "Run on images"
 * comparison scored, kept for this session so the comparison page can open
 * a case in Review with both masks (#155). In memory only: nothing is
 * written to storage, and a reload forgets them (the page then says so).
 * Masks are kept gzip-compressed; the image is the File the person picked
 * (a reference, not a copy). The oldest cases are let go past
 * {@link MAX_CASES}.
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
const byRecord = new Map<string, CaseMasks>();
const order: CaseMasks[] = [];

async function gzip(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The mask of a kept model, decompressed. */
export async function caseMaskLabels(m: CaseMaskModel): Promise<Uint8Array> {
  const stream = new Blob([m.labels]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Keep a case under the ids of the records made from it. */
export async function keepCaseMasks(
  recordIds: readonly string[],
  c: Omit<CaseMasks, 'models'> & { models: Array<Omit<CaseMaskModel, 'labels'> & { mask: Uint8Array }> }
): Promise<void> {
  if (recordIds.length === 0) return;
  const entry: CaseMasks = {
    caseId: c.caseId,
    image: c.image,
    dims: c.dims,
    affineRas: c.affineRas,
    models: await Promise.all(c.models.map(async ({ mask, ...m }) => ({ ...m, labels: await gzip(mask) }))),
  };
  for (const id of recordIds) byRecord.set(id, entry);
  order.push(entry);
  while (order.length > MAX_CASES) {
    const old = order.shift()!;
    for (const [id, e] of byRecord) if (e === old) byRecord.delete(id);
  }
}

/** The kept case one of these records was made from, or null. */
export function caseMasksFor(recordIds: readonly string[]): CaseMasks | null {
  for (const id of recordIds) {
    const e = byRecord.get(id);
    if (e) return e;
  }
  return null;
}
