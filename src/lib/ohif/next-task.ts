/**
 * Resolves in a later task of the page's event loop, so the work after it
 * runs as a task of its own instead of being chained (as promise callbacks)
 * onto the task before. Opening a study ran, in one task, the viewport's
 * draw check, the series geometry, the store update and the render that
 * names the study: a long task on a slow machine (#240).
 *
 * A message channel, not a timer: timers are slowed to once a second in a
 * background tab.
 */
export function nextTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}
