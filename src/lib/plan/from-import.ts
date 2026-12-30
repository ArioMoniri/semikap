/**
 * From the study import (D1, `src/lib/study/import.ts`) to the analysis plan
 * (P1): the plan's products, and the data fingerprint the lock hashes.
 *
 * D1 names a product by the name the person typed ("Product A"); P1's
 * fingerprint and plan fields refer to a product by its short plan id
 * ("A"). The mapping is explicit and by name: each imported output file must
 * belong to a plan product of that name, and each plan product must have an
 * outputs file. Nothing is guessed.
 */
import { byCodePoint } from './canonical';
import { buildDataFingerprint, PRODUCT_ROLES, type DataFingerprint, type FileFingerprint } from './fingerprint';
import type { ProductRef } from './plan';
import type { StudyFileHash } from '../study/import';

const nfc = (s: string) => s.trim().normalize('NFC');

/** Plan ids are letters, A to Z, then A2, B2 and so on. */
function idAt(i: number): string {
  const letter = String.fromCharCode(65 + (i % 26));
  return i < 26 ? letter : `${letter}${Math.floor(i / 26) + 1}`;
}

/**
 * The plan's products after an import: one per imported product, in import
 * order. A product keeps its plan id (and the version typed in the plan)
 * when its name is unchanged; a new product gets the first id not in use. A
 * version given in the import replaces the plan's.
 */
export function planProductsFromImport(existing: readonly ProductRef[], imported: readonly { product: string; version: string }[]): ProductRef[] {
  const byName = new Map(existing.map((p) => [nfc(p.name), p]));
  const kept = imported.map((x) => byName.get(nfc(x.product)) ?? null);
  const used = new Set(kept.flatMap((p) => (p ? [p.id] : [])));
  let next = 0;
  return imported.map((x, i) => {
    const old = kept[i];
    let id = old?.id;
    if (!id) {
      while (used.has(idAt(next))) next++;
      id = idAt(next);
      used.add(id);
    }
    return { id, name: nfc(x.product), version: nfc(x.version) || old?.version || '' };
  });
}

/**
 * The data fingerprint of an import, with each product file keyed by its
 * plan product id. Throws when an output file's product is not in the plan,
 * or a plan product has no outputs file.
 */
export function importFingerprint(files: readonly StudyFileHash[], products: readonly ProductRef[]): DataFingerprint {
  const idOf = new Map(products.map((p) => [nfc(p.name), p.id]));
  const out: FileFingerprint[] = files.map((f) => {
    let productId: string | null = null;
    if (PRODUCT_ROLES.has(f.role)) {
      const name = nfc(f.product ?? '');
      const id = idOf.get(name);
      if (!id) throw new Error(`The outputs of ${name} belong to no product in the plan.`);
      productId = id;
    }
    return {
      role: f.role,
      productId,
      format: f.role.endsWith('boxes') ? 'boxes-content-v1' : 'table-content-v1',
      size: f.size,
      bytesSha256: f.bytesSha256,
      contentSha256: f.contentSha256,
    };
  });
  for (const p of products) {
    if (!out.some((f) => f.role === 'output' && f.productId === p.id)) throw new Error(`${p.name} in the plan has no outputs file.`);
  }
  return buildDataFingerprint(out);
}

/** A field a pre-specified subgroup can be read from, with the values the case list has for it. */
export interface SubgroupField {
  field: string;
  values: string[];
}

/**
 * The stratum fields of the imported units, each with its values in
 * code-point order, for the plan's subgroup choice. Values only: no counts,
 * so nothing about the outcome is shown before the lock.
 */
export function subgroupFields(units: readonly { strata: Record<string, string> }[]): SubgroupField[] {
  const by = new Map<string, Set<string>>();
  for (const u of units) {
    for (const [k, v] of Object.entries(u.strata)) {
      const set = by.get(k) ?? new Set<string>();
      set.add(v);
      by.set(k, set);
    }
  }
  return [...by.keys()].sort(byCodePoint).map((field) => ({ field, values: [...by.get(field)!].sort(byCodePoint) }));
}
