/**
 * What Monitor › Alerts should open and focus when it next shows: a firing
 * that Home's alert card asked to decide on, or the audit log that Settings ›
 * Activity log links to. A request in memory, handed over without a router
 * change (the same idea as the Term popover's open state in term-open.ts):
 * the caller sets it, then navigates; Alerts takes it once it can act on it.
 * Monitor can stay mounted while hidden, so a mounted Alerts subscribes.
 * Nothing is stored, and a page reload forgets it.
 */

export type AlertsFocus = { kind: 'firing'; key: string } | { kind: 'audit' };

/** A request no one took within this long is dropped, so it cannot act later unasked. */
export const FOCUS_TTL_MS = 10_000;

let request: AlertsFocus | null = null;
let requestedAt = 0;
const listeners = new Set<() => void>();

/** Ask Alerts to open and focus this the next time it shows. */
export function requestAlertsFocus(r: AlertsFocus, now: number = Date.now()): void {
  request = r;
  requestedAt = now;
  for (const l of [...listeners]) l();
}

/** Call `listener` on each new request; returns the unsubscribe. */
export function onAlertsFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The waiting request, without taking it (Alerts may still be reading the audit log). */
export function peekAlertsFocus(now: number = Date.now()): AlertsFocus | null {
  if (request && now - requestedAt > FOCUS_TTL_MS) request = null;
  return request;
}

/** Forget the request: done, or it named a firing that is not there. */
export function clearAlertsFocus(): void {
  request = null;
}
