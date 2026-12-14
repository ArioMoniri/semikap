/**
 * Inputs that stay the same object when nothing a view reads has changed, so
 * the work memoised on them (the paired tests, bootstrap intervals) is not
 * redone: while a page is hidden, and when a list is rebuilt with the same items.
 */

import { useState } from 'react';

/** `value` while `shown`; while hidden, the value it had when last shown. */
export function useLastShown<T>(value: T, shown: boolean): T {
  const [last, setLast] = useState(value);
  if (shown && last !== value) setLast(value);
  return shown ? value : last;
}

/** The previous array while `list` holds the same items in the same order. */
export function useSameItems<T>(list: readonly T[]): readonly T[] {
  const [kept, setKept] = useState(list);
  const same = kept === list || (kept.length === list.length && kept.every((x, i) => x === list[i]));
  if (!same) setKept(list);
  return same ? kept : list;
}
