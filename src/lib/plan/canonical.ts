/**
 * Canonical JSON: one string per value, so equal values hash equal.
 *
 * Two forms live here.
 *
 * - {@link canonical} is the legacy form that frozen comparisons (issue #97)
 *   were hashed with. It moved here from benchmark/freeze.ts unchanged, byte
 *   for byte, so every recorded freeze hash still verifies. Do not change it.
 * - {@link canonicalV2} is the form for new callers: locked analysis plans and
 *   their data fingerprints (#258, decision 1). It is stricter, and simple to
 *   reproduce outside TAMIAS.
 */

/**
 * Legacy canonical form. JSON with sorted keys at every depth; NaN and
 * ±Infinity are kept as strings, so they hash too. Keys sort by UTF-16 code
 * unit (`Array.prototype.sort`), strings are not normalised, and `undefined`
 * reads as `null` (an object key whose value is `undefined` is left out).
 */
export function canonical(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? JSON.stringify(v) : JSON.stringify(String(v));
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** Compare two strings by Unicode code point (not by UTF-16 code unit), as Python's `sorted()` does. */
export function byCodePoint(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * Canonical form v2, for locked plans and data fingerprints.
 *
 * Rules (each one is tested in tests/plan-canonical.test.ts):
 * - Output is JSON with no whitespace.
 * - Every string, and every object key, is normalised to Unicode NFC first,
 *   so "é" typed as one code point or as "e" plus a combining accent hashes
 *   the same. Two keys that become equal after NFC are refused.
 * - Object keys are sorted by Unicode code point, after NFC.
 * - Numbers use JavaScript's shortest round-trip form (`JSON.stringify`):
 *   `1.0` is `1`, `1e21` is `1e+21`, and `-0` is `0`. NaN and ±Infinity are
 *   refused: a plan or fingerprint that holds one is a bug, not a value.
 * - `null` is `null`. An object key whose value is `undefined` is left out,
 *   so `{a: undefined}` equals `{}` but not `{a: null}`. `undefined` inside an
 *   array, or at the top level, is refused, because JSON cannot keep it apart
 *   from `null` there.
 * - Only plain JSON values are accepted: booleans, numbers, strings, arrays
 *   and plain objects. Anything else (bigint, function, symbol, Date, Map,
 *   typed arrays, class instances) is refused with a TypeError.
 * - Error messages give the position of the bad value (`$.<key 0>[1]`),
 *   never a key or a string from the data, so they are safe to log.
 */
export function canonicalV2(v: unknown): string {
  return encodeV2(v, '$');
}

function encodeV2(v: unknown, path: string): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) throw new TypeError(`canonicalV2: ${path} is not a finite number`);
      return JSON.stringify(v);
    case 'string':
      return JSON.stringify(v.normalize('NFC'));
    case 'undefined':
      throw new TypeError(`canonicalV2: ${path} is undefined`);
    case 'object':
      break;
    default:
      throw new TypeError(`canonicalV2: ${path} is a ${typeof v}`);
  }
  if (Array.isArray(v)) return `[${v.map((x, i) => encodeV2(x, `${path}[${i}]`)).join(',')}]`;
  const proto = Object.getPrototypeOf(v) as unknown;
  if (proto !== Object.prototype && proto !== null) throw new TypeError(`canonicalV2: ${path} is not a plain object`);
  const o = v as Record<string, unknown>;
  const entries = new Map<string, unknown>();
  for (const k of Object.keys(o)) {
    if (o[k] === undefined) continue;
    const nk = k.normalize('NFC');
    if (entries.has(nk)) throw new TypeError(`canonicalV2: ${path} has two keys that are equal after NFC`);
    entries.set(nk, o[k]);
  }
  return `{${[...entries.keys()]
    .sort(byCodePoint)
    .map((k, i) => `${JSON.stringify(k)}:${encodeV2(entries.get(k), `${path}.<key ${i}>`)}`)
    .join(',')}}`;
}
