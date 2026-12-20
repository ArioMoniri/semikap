import { describe, expect, it, vi } from 'vitest';
import { askInApp, closeQuestion, guardWindowClose, useCloseAsk, type CloseQuestion, type CloseRequest } from '../src/lib/desktop/close-guard';

/**
 * The desktop window's close request (#152): with masks or measurements not
 * exported, closing asks first, in a dialog of the app (on macOS the
 * WebView's window.confirm answers Cancel at once without showing anything,
 * so the window could never close). The Tauri window is a stand-in that
 * records the handler the guard registers, as
 * `getCurrentWindow().onCloseRequested` does, and destroys itself as Tauri
 * does when the handler did not prevent the close.
 */
function fakeWindow() {
  let handler: ((e: CloseRequest) => void | Promise<void>) | null = null;
  const unlisten = vi.fn();
  const destroy = vi.fn(async () => undefined);
  return {
    win: {
      onCloseRequested: vi.fn(async (h: (e: CloseRequest) => void | Promise<void>) => {
        handler = h;
        return unlisten;
      }),
      destroy,
    },
    unlisten,
    destroy,
    /** The user clicks the close button: true when the window closes right away (as Tauri does without preventDefault). */
    async close(): Promise<boolean> {
      let prevented = false;
      await handler!({ preventDefault: () => void (prevented = true) });
      return !prevented;
    },
  };
}

/** An answer the test gives later, as a person clicking in the dialog. */
function laterAnswer() {
  const asked: CloseQuestion[] = [];
  let answer: ((ok: boolean) => void) | null = null;
  return {
    asked,
    ask: vi.fn((q: CloseQuestion) => {
      asked.push(q);
      return new Promise<boolean>((r) => (answer = r));
    }),
    answer: (ok: boolean) => answer!(ok),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('desktop window close (#152)', () => {
  it('closes without a question when nothing is unsaved', async () => {
    const w = fakeWindow();
    const ask = vi.fn(async () => true);
    await guardWindowClose(w.win, { unsaved: () => [], ask });
    expect(await w.close()).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('keeps the window open and asks in the app; Close destroys the window', async () => {
    const w = fakeWindow();
    const a = laterAnswer();
    await guardWindowClose(w.win, { unsaved: () => ['segmentation:1', 'segmentation:2'], ask: a.ask, keptForRestore: () => true });
    expect(await w.close()).toBe(false);
    expect(a.asked).toEqual([closeQuestion(['segmentation:1', 'segmentation:2'], true)]);
    expect(a.asked[0]!.title).toBe('Close Tamias?');
    expect(a.asked[0]!.description).toBe('2 masks are not exported. They are kept on this computer for Restore your work.');
    expect(w.destroy).not.toHaveBeenCalled();
    a.answer(true);
    await flush();
    expect(w.destroy).toHaveBeenCalledTimes(1);
  });

  it('Cancel keeps the window; the next close asks again', async () => {
    const w = fakeWindow();
    const a = laterAnswer();
    let t = 0;
    await guardWindowClose(w.win, { unsaved: () => ['measurements'], ask: a.ask, now: () => t });
    expect(await w.close()).toBe(false);
    a.answer(false);
    await flush();
    expect(w.destroy).not.toHaveBeenCalled();
    t += 1000;
    expect(await w.close()).toBe(false);
    expect(a.ask).toHaveBeenCalledTimes(2);
  });

  it('a second close within 5 seconds while the question is open closes; later it keeps waiting for the answer', async () => {
    const w = fakeWindow();
    const a = laterAnswer();
    let t = 0;
    await guardWindowClose(w.win, { unsaved: () => ['segmentation:1'], ask: a.ask, now: () => t });
    expect(await w.close()).toBe(false);
    t = 4_000;
    expect(await w.close()).toBe(true);
    expect(a.ask).toHaveBeenCalledTimes(1);

    const w2 = fakeWindow();
    const b = laterAnswer();
    t = 0;
    await guardWindowClose(w2.win, { unsaved: () => ['segmentation:1'], ask: b.ask, now: () => t });
    expect(await w2.close()).toBe(false);
    t = 6_000;
    expect(await w2.close()).toBe(false);
    expect(b.ask).toHaveBeenCalledTimes(1);
  });

  it('closes when asking fails (throws, or the answer fails)', async () => {
    const w = fakeWindow();
    await guardWindowClose(w.win, {
      unsaved: () => ['segmentation:1'],
      ask: () => {
        throw new Error('no dialog');
      },
    });
    await w.close();
    await flush();
    expect(w.destroy).toHaveBeenCalledTimes(1);

    const w2 = fakeWindow();
    await guardWindowClose(w2.win, { unsaved: () => ['segmentation:1'], ask: () => Promise.reject(new Error('gone')) });
    await w2.close();
    await flush();
    expect(w2.destroy).toHaveBeenCalledTimes(1);

    const w3 = fakeWindow();
    await guardWindowClose(w3.win, {
      unsaved: () => ['segmentation:1'],
      ask: async () => true,
      keptForRestore: () => {
        throw new Error('viewer gone');
      },
    });
    expect(await w3.close()).toBe(true);
  });

  it('a check that fails does not keep the window from closing', async () => {
    const w = fakeWindow();
    await guardWindowClose(w.win, {
      unsaved: () => {
        throw new Error('viewer gone');
      },
      ask: async () => false,
    });
    expect(await w.close()).toBe(true);
  });

  it('gives back the stop function of the listener', async () => {
    const w = fakeWindow();
    const stop = await guardWindowClose(w.win, { unsaved: () => [], ask: async () => true });
    stop();
    expect(w.unlisten).toHaveBeenCalled();
  });

  it('says plainly what is lost and what is kept', () => {
    expect(closeQuestion(['segmentation:1'], true).description).toBe('1 mask is not exported. It is kept on this computer for Restore your work.');
    expect(closeQuestion(['segmentation:1'], false).description).toBe('1 mask is not exported. It is lost when Tamias closes.');
    expect(closeQuestion(['segmentation:1', 'measurements'], true).description).toBe(
      '1 mask is not exported. It is kept on this computer for Restore your work. Measurements and slide work not exported are lost.'
    );
    expect(closeQuestion(['measurements'], true).description).toBe('Measurements or slide work are not exported. They are lost when Tamias closes.');
    expect(closeQuestion(['segmentation:1'], true).confirmLabel).toBe('Close Tamias');
  });
});

describe('the in-app close question (#152)', () => {
  it('shows the question until it is answered, and answers Close or Cancel', async () => {
    const q = closeQuestion(['segmentation:1'], true);
    const first = askInApp(q);
    expect(useCloseAsk.getState().question).toEqual(q);
    useCloseAsk.getState().answer!(true);
    expect(await first).toBe(true);
    expect(useCloseAsk.getState().question).toBeNull();
    const second = askInApp(q);
    useCloseAsk.getState().answer!(false);
    expect(await second).toBe(false);
  });

  it('a new question answers the one still open with Cancel', async () => {
    const q = closeQuestion(['segmentation:1'], true);
    const first = askInApp(q);
    const second = askInApp(q);
    expect(await first).toBe(false);
    useCloseAsk.getState().answer!(true);
    expect(await second).toBe(true);
  });
});
