/**
 * Resolves in a later task of the page's event loop, so the work after it
 * runs as a task of its own instead of being chained (as promise callbacks)
 * onto the task before. Opening a study ran, in one task, the viewport's
 * draw check, the series geometry, the store update and the render that
 * names the study: a long task on a slow machine (#240).
 *
 * A message channel, not a timer: timers are slowed to once a second in a
 * background tab. One channel for every call: making a new one each time
 * took 105 ms once, on a busy machine (its pipe is set up by the browser).
 */
let channel: MessageChannel | null = null;
const waiting: (() => void)[] = [];

export function nextTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return Promise.resolve();
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => waiting.shift()?.();
    // Node (the unit tests): an open port must not keep the process alive.
    (channel.port1 as unknown as { unref?(): void }).unref?.();
    (channel.port2 as unknown as { unref?(): void }).unref?.();
  }
  const ch = channel;
  return new Promise<void>((resolve) => {
    waiting.push(resolve);
    ch.port2.postMessage(null);
  });
}
