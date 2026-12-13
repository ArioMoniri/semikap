/**
 * Add `value` to the list kept under `key`, creating the list on first use.
 * Keys keep the order of their first value and each list the order values
 * were added, as `m.set(k, [...(m.get(k) ?? []), v])` did, but each call
 * costs O(1) instead of copying the whole list (issue #161: 23 s against
 * 22 ms for 50,000 values under one key).
 */
export function pushTo<K, V>(groups: Map<K, V[]>, key: K, value: V): void {
  const list = groups.get(key);
  if (list) list.push(value);
  else groups.set(key, [value]);
}
