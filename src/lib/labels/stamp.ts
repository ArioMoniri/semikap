/**
 * Which label list a benchmark result was scored with: the list's id and a
 * hash of what decides how labels match (values, names, synonyms and which
 * labels are retired). Colours, guidelines, the order and the list's name are
 * left out: they do not change a score.
 *
 * Evaluate compares the stamps of the results it shows and notes when they
 * were scored with a different list, or with several. Results stored before
 * stamps existed carry none; they are unknown and never noted on their own.
 * Pure.
 */
import type { BenchmarkRecord } from '../benchmark/types';
import type { LabelList } from './lists';

export interface LabelListStamp {
  /** The list, or null when no list was in use (labels matched by value). */
  labelListId: string | null;
  /** Hash of the list's labels when scored; absent with no list. */
  labelSchemaHash?: string;
}

/** FNV-1a, 32 bits, as 8 hex digits: enough to tell two versions of one list apart. */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function labelListStamp(list: LabelList | null): LabelListStamp {
  if (!list) return { labelListId: null };
  const labels = [...list.schema.labels]
    .sort((a, b) => a.value - b.value)
    .map((l) => [l.value, l.name, [...(l.synonyms ?? [])].sort(), !!l.retired]);
  return { labelListId: list.id, labelSchemaHash: fnv1a(JSON.stringify(labels)) };
}

const keyOf = (s: LabelListStamp) => (s.labelListId === null ? 'none' : `${s.labelListId}:${s.labelSchemaHash ?? ''}`);

/**
 * True when the stamped results were scored with more than one list (or
 * version of a list), or all with one that is not `current`. Unstamped
 * results are left out.
 */
export function scoredUnderOtherList(records: readonly BenchmarkRecord[], current: LabelListStamp): boolean {
  const keys = new Set<string>();
  for (const r of records) if (r.labelListId !== undefined) keys.add(keyOf({ labelListId: r.labelListId, ...(r.labelSchemaHash ? { labelSchemaHash: r.labelSchemaHash } : {}) }));
  if (keys.size === 0) return false;
  return keys.size > 1 || !keys.has(keyOf(current));
}
