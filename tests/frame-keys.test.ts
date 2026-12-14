import { describe, expect, it } from 'vitest';
import { frameKeyRelay, modalBlocksShellKeys, type RelayFrame, type RelayWindow } from '../src/lib/ui/frame-keys';

/** A fake frame whose window can navigate (same WindowProxy, new document). */
function fakeFrame() {
  const listeners = new Set<unknown>();
  let added = 0;
  const win = {
    document: {} as object,
    closed: false,
    addEventListener: (_t: string, l: unknown) => {
      added++;
      listeners.add(l);
    },
    removeEventListener: (_t: string, l: unknown) => void listeners.delete(l),
  } satisfies RelayWindow;
  const frame: RelayFrame = { contentWindow: win };
  return {
    frame,
    win,
    listeners,
    added: () => added,
    /** location.replace(): the proxy stays, the document and its listeners do not. */
    navigate() {
      win.document = {};
      listeners.clear();
    },
  };
}

const onKey = () => undefined;

describe('frame key relay (review M1)', () => {
  it('listens once per document', () => {
    const f = fakeFrame();
    const relay = frameKeyRelay(onKey);
    relay.attach(f.frame);
    relay.attach(f.frame);
    expect(f.added()).toBe(1);
    expect(f.listeners.has(onKey)).toBe(true);
  });

  it('listens again after the viewer restarts in the same frame', () => {
    const f = fakeFrame();
    const relay = frameKeyRelay(onKey);
    relay.attach(f.frame);
    f.navigate();
    expect(f.listeners.size).toBe(0);
    relay.attach(f.frame);
    expect(f.listeners.has(onKey)).toBe(true);
    expect(relay.size()).toBe(1);
  });

  it('ignores a frame without a window and a cross-origin frame', () => {
    const relay = frameKeyRelay(onKey);
    relay.attach({ contentWindow: null });
    const crossOrigin = {
      get document(): object {
        throw new DOMException('Blocked', 'SecurityError');
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    relay.attach({ contentWindow: crossOrigin });
    expect(relay.size()).toBe(0);
  });

  it('drops windows of removed frames and detaches from the rest', () => {
    const a = fakeFrame();
    const b = fakeFrame();
    const relay = frameKeyRelay(onKey);
    relay.attach(a.frame);
    a.win.closed = true;
    relay.attach(b.frame);
    expect(relay.size()).toBe(1);
    relay.detachAll();
    expect(b.listeners.size).toBe(0);
    expect(relay.size()).toBe(0);
  });
});

describe('shell keys while a modal dialog is open', () => {
  const doc = (present: string[]) => ({
    querySelector: (sel: string) => (sel === '[aria-modal="true"]:not([data-command-palette])' && present.includes('sheet') ? {} : null),
  });
  it('are blocked by a modal sheet, not by the palette or nothing', () => {
    expect(modalBlocksShellKeys(doc(['sheet']))).toBe(true);
    expect(modalBlocksShellKeys(doc([]))).toBe(false);
  });
});
