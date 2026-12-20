import { describe, expect, it, vi } from 'vitest';
import { CLOSE_QUESTION, guardWindowClose, type CloseRequest } from '../src/lib/desktop/close-guard';

/**
 * The desktop window's close request (#152): with masks or measurements not
 * exported, closing asks first, as a reload does in the browser. The Tauri
 * window is a stand-in that records the handler the guard registers, as
 * `getCurrentWindow().onCloseRequested` does.
 */
function fakeWindow() {
  let handler: ((e: CloseRequest) => void | Promise<void>) | null = null;
  const unlisten = vi.fn();
  return {
    win: {
      onCloseRequested: vi.fn(async (h: (e: CloseRequest) => void | Promise<void>) => {
        handler = h;
        return unlisten;
      }),
    },
    unlisten,
    /** The user closes the window: true when it closes. */
    async close(): Promise<boolean> {
      let prevented = false;
      await handler!({ preventDefault: () => void (prevented = true) });
      return !prevented;
    },
  };
}

describe('desktop window close (#152)', () => {
  it('closes without a question when nothing is unsaved', async () => {
    const w = fakeWindow();
    const ask = vi.fn(() => true);
    await guardWindowClose(w.win, { unsaved: () => [], ask });
    expect(await w.close()).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks while work is unsaved: Cancel keeps the window, OK closes it', async () => {
    const w = fakeWindow();
    const answers = [false, true];
    const ask = vi.fn(() => answers.shift()!);
    await guardWindowClose(w.win, { unsaved: () => ['segmentation:1'], ask });
    expect(await w.close()).toBe(false);
    expect(await w.close()).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledWith(CLOSE_QUESTION);
  });

  it('waits for an answer given later (a dialog of the app)', async () => {
    const w = fakeWindow();
    await guardWindowClose(w.win, { unsaved: () => ['measurements'], ask: () => Promise.resolve(false) });
    expect(await w.close()).toBe(false);
  });

  it('a check that fails does not keep the window from closing', async () => {
    const w = fakeWindow();
    await guardWindowClose(w.win, {
      unsaved: () => {
        throw new Error('viewer gone');
      },
      ask: () => false,
    });
    expect(await w.close()).toBe(true);
  });

  it('gives back the stop function of the listener', async () => {
    const w = fakeWindow();
    const stop = await guardWindowClose(w.win, { unsaved: () => [], ask: () => true });
    stop();
    expect(w.unlisten).toHaveBeenCalled();
  });
});
