import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const SRC = readFileSync('ohif/tamias-boot.js', 'utf8');

/** Minimal XMLHttpRequest: `respond` decides what each request gets. */
class FakeXhr {
  static respond: (url: string) => number | 'error' | 'abort' = () => 200;
  status = 0;
  private url = '';
  private listeners = new Map<string, Array<() => void>>();
  open(_method: string, url: string) {
    this.url = url;
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  send() {
    const r = FakeXhr.respond(this.url);
    const fire = (t: string) => (this.listeners.get(t) ?? []).forEach((f) => f());
    if (r === 'error' || r === 'abort') fire(r);
    else {
      this.status = r;
      fire('load');
    }
    fire('loadend');
  }
}

const PROXY = 'https://proxy.imaging.datacommons.cancer.gov/current/x/dicomWeb';

function boot(registry: Map<string, string> | null, respond: (url: string) => Promise<Response> = () => Promise.resolve(new Response('network'))) {
  const calls: string[] = [];
  const parent: Record<string, unknown> = registry ? { __TAMIAS_OHIF__: { manifests: registry } } : {};
  const win: Record<string, unknown> = {
    location: { href: 'http://app.test/ohif/segmentation', origin: 'http://app.test' },
    fetch: (input: string) => {
      calls.push(input);
      return respond(input);
    },
  };
  win.parent = parent;
  runInNewContext(SRC, { window: win, URL, Response, Promise, Date, XMLHttpRequest: FakeXhr, setInterval, clearInterval });
  return { win, calls };
}

describe('ohif/tamias-boot.js', () => {
  it('sets PUBLIC_URL and the dynamic import helper', () => {
    const { win } = boot(null);
    expect(win.PUBLIC_URL).toBe('/ohif/');
    expect(typeof win.browserImportFunction).toBe('function');
  });

  it('answers manifest fetches from the parent registry without touching the network', async () => {
    const reg = new Map([['abc', '{"studies":[]}']]);
    const { win, calls } = boot(reg);
    const res = await (win.fetch as (u: string) => Promise<Response>)('http://app.test/ohif/__tamias__/abc.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ studies: [] });
    expect(calls).toEqual([]);
  });

  it('answers manifests on the non-http fallback origin (desktop tauri://) from memory too', async () => {
    const reg = new Map([['abc', '{"studies":[1]}']]);
    const { win, calls } = boot(reg);
    const f = win.fetch as (u: string) => Promise<Response>;
    const res = await f('http://tamias-local.invalid/ohif/__tamias__/abc.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ studies: [1] });
    expect((await f('http://tamias-local.invalid/ohif/__tamias__/nope.json')).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('404s unknown manifest ids and passes everything else through', async () => {
    const { win, calls } = boot(new Map());
    const f = win.fetch as (u: string) => Promise<Response>;
    expect((await f('/ohif/__tamias__/missing.json')).status).toBe(404);
    expect(await (await f('/ohif/app-config.js')).text()).toBe('network');
    // Other origins are never intercepted.
    await f('https://proxy.imaging.datacommons.cancer.gov/ohif/__tamias__/x.json');
    expect(calls).toEqual(['/ohif/app-config.js', 'https://proxy.imaging.datacommons.cancer.gov/ohif/__tamias__/x.json']);
  });

  it('answers OHIF AI model requests that missed Cache Storage with a clear 404, offline', async () => {
    const { win, calls } = boot(new Map());
    const f = win.fetch as (u: string) => Promise<Response>;
    const res = await f('/ohif/__tamias__/ai/sam-b/sam_vit_b_01ec64.decoder.onnx');
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/not installed/i);
    expect(calls).toEqual([]);
  });

  it('makes a late slice change on a destroyed stack viewport a no-op instead of an uncaught error', async () => {
    const { win } = boot(null);
    // OHIF scrolls with a 40 ms debounce; the viewport can be destroyed (a
    // SEG replaced it) before the timer fires.
    class StackViewport {
      isDisabled = false;
      index = 0;
      setImageIdIndex(i: number) {
        if (this.isDisabled) throw new Error('The stack viewport has been destroyed and is no longer usable.');
        this.index = i;
        return Promise.resolve(`img:${i}`);
      }
    }
    win.cornerstone = { StackViewport };
    await new Promise((r) => setTimeout(r, 150));
    const live = new StackViewport();
    expect(await live.setImageIdIndex(3)).toBe('img:3');
    expect(live.index).toBe(3);
    const dead = new StackViewport();
    dead.isDisabled = true;
    await expect(dead.setImageIdIndex(5)).resolves.toBeUndefined();
    expect(dead.index).toBe(0);
  });

  it('records failed requests to the IDC image proxy for the shell (fetch and XHR)', async () => {
    const { win } = boot(new Map(), (url) =>
      url.includes('/forbidden') ? Promise.resolve(new Response('quota', { status: 403 })) : url.includes('/down') ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('ok'))
    );
    const f = win.fetch as (u: string) => Promise<Response>;
    expect((await f(`${PROXY}/studies/1/series/2/metadata/forbidden`)).status).toBe(403);
    await expect(f(`${PROXY}/down`)).rejects.toThrow('Failed to fetch');
    await f(`${PROXY}/studies`);
    await f('https://example.org/forbidden'); // not the proxy
    const XHR = (win as { XMLHttpRequest?: typeof FakeXhr }).XMLHttpRequest ?? FakeXhr;
    FakeXhr.respond = (url) => (url.endsWith('/frames/1') ? 503 : url.endsWith('/frames/2') ? 'error' : url.endsWith('/frames/3') ? 'abort' : 200);
    for (const n of [1, 2, 3, 4]) {
      const x = new XHR();
      x.open('GET', `${PROXY}/studies/1/frames/${n}`);
      x.send();
    }
    const errors = (win as { __tamiasHttpErrors?: Array<{ status: number; at: number }> }).__tamiasHttpErrors ?? [];
    expect(errors.map((e) => e.status)).toEqual([403, 0, 503, 0]);
    expect(errors.every((e) => typeof e.at === 'number')).toBe(true);
  });

  it('says it ran, and records the viewer scripts and stylesheets that fail to load, from the start of the document (#124)', () => {
    const listeners: Array<{ type: string; fn: (e: unknown) => void; capture?: boolean }> = [];
    const win: Record<string, unknown> = {
      location: { href: 'http://app.test/ohif/', origin: 'http://app.test' },
      fetch: () => Promise.resolve(new Response('')),
      addEventListener: (type: string, fn: (e: unknown) => void, capture?: boolean) => listeners.push({ type, fn, capture }),
    };
    win.parent = {};
    runInNewContext(SRC, { window: win, URL, Response, Promise, Date, XMLHttpRequest: FakeXhr, setInterval, clearInterval });
    expect(win.__tamiasBoot).toBe(true);
    const capture = listeners.filter((l) => l.type === 'error' && l.capture);
    expect(capture).toHaveLength(1);
    const fail = (target: unknown) => capture[0]!.fn({ target });
    fail({ tagName: 'SCRIPT', src: 'http://app.test/ohif/app-config.js' });
    fail({ tagName: 'LINK', rel: 'stylesheet', href: 'http://app.test/ohif/app.bundle.css' });
    // Not the viewer's own files, or not ones it needs to start: not recorded.
    fail({ tagName: 'LINK', rel: 'icon', href: 'http://app.test/ohif/assets/favicon.ico' });
    fail({ tagName: 'SCRIPT', src: 'https://elsewhere.test/ohif/x.js' });
    fail({ tagName: 'IMG', src: 'http://app.test/ohif/assets/logo.png' });
    fail(null);
    const failures = win.__tamiasAssetFailures as Array<{ url: string; at: number }>;
    expect(failures.map((f) => f.url)).toEqual(['http://app.test/ohif/app-config.js', 'http://app.test/ohif/app.bundle.css']);
    expect(failures.every((f) => typeof f.at === 'number')).toBe(true);
  });
  describe('orientation markers that missed their camera event (section 7)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    interface FakeNode {
      parentElement: FakeNode | null;
      querySelector(sel: string): unknown;
      querySelectorAll(sel: string): unknown[];
    }

    /**
     * One viewport element in its pane (the pane holds the marker box, empty
     * or with letters), inside a grid that holds a second viewport and its
     * own box with letters.
     */
    function setup() {
      vi.useFakeTimers();
      const listeners: Array<{ type: string; fn: (e: unknown) => void; capture?: boolean }> = [];
      const box = { letters: false, querySelector: (sel: string) => (sel === '.orientation-marker' && box.letters ? {} : null) };
      const otherBox = { querySelector: (sel: string) => (sel === '.orientation-marker' ? {} : null) };
      const grid: FakeNode = {
        parentElement: null,
        querySelector: (sel: string) => (sel === '.ViewportOrientationMarkers' ? (pane.hasBox ? box : otherBox) : null),
        querySelectorAll: (sel: string) => (sel === '[data-viewport-uid]' ? [el, {}] : []),
      };
      const pane: FakeNode & { hasBox: boolean } = {
        hasBox: true,
        parentElement: grid,
        querySelector: (sel: string) => (sel === '.ViewportOrientationMarkers' && pane.hasBox ? box : null),
        querySelectorAll: (sel: string) => (sel === '[data-viewport-uid]' ? [el] : []),
      };
      const el = { nodeType: 1, isConnected: true, parentElement: pane, querySelector: () => null, querySelectorAll: () => [] };
      const camera = { focalPoint: [1, 2, 3] };
      const setCamera: unknown[] = [];
      const vp = {
        imageIds: ['img:a1', 'img:a2'],
        getImageIds: () => vp.imageIds,
        getCamera: (): unknown => camera,
        setCamera: (c: unknown) => setCamera.push(c),
      };
      const win: Record<string, unknown> = {
        location: { href: 'http://app.test/ohif/', origin: 'http://app.test' },
        fetch: () => Promise.resolve(new Response('')),
        addEventListener: (type: string, fn: (e: unknown) => void, capture?: boolean) => listeners.push({ type, fn, capture }),
        cornerstone: { getEnabledElement: (e: unknown) => (e === el ? { viewport: vp } : undefined) },
      };
      win.parent = {};
      runInNewContext(SRC, { window: win, URL, Response, Promise, Date, XMLHttpRequest: FakeXhr, setInterval, clearInterval, setTimeout, clearTimeout });
      const rendered = listeners.filter((l) => l.type === 'CORNERSTONE_IMAGE_RENDERED' && l.capture);
      expect(rendered).toHaveLength(1);
      const render = () => rendered[0]!.fn({ target: el });
      const at = (ms: number) => vi.advanceTimersByTime(ms);
      return { el, box, pane, vp, camera, setCamera, render, at };
    }

    it('first looks 300 ms after the first draw, and then sends one camera event, the camera set to itself', () => {
      const { setCamera, camera, render, at } = setup();
      render();
      at(100);
      render(); // the burst of draws of an open does not move the first look
      at(100);
      render();
      at(99);
      expect(setCamera).toEqual([]);
      at(1);
      expect(setCamera).toEqual([camera]);
    });

    it('leaves a viewport alone that shows its letters, or whose markers are turned off', () => {
      const shown = setup();
      shown.box.letters = true;
      shown.render();
      shown.at(130_000);
      expect(shown.setCamera).toEqual([]);
      const off = setup();
      off.pane.hasBox = false;
      off.render();
      off.at(130_000);
      expect(off.setCamera).toEqual([]);
    });

    it('never takes the box of another viewport in the grid for its own', () => {
      const { pane, render, at, setCamera } = setup();
      pane.hasBox = false; // the grid above holds the other viewport and its box with letters
      render();
      at(10_000);
      expect(setCamera).toEqual([]);
      // The pane's own box appears later and is empty: it gets its event.
      pane.hasBox = true;
      at(5_000);
      expect(setCamera).toHaveLength(1);
    });

    it('looks again without a draw: a box that appears, or an overlay that starts listening, after a look still gets its letters', () => {
      const { pane, box, render, at, setCamera } = setup();
      pane.hasBox = false;
      render();
      at(300);
      expect(setCamera).toHaveLength(0);
      pane.hasBox = true; // the overlay mounts after the first look; nothing draws again
      at(700); // the look at 1 s
      expect(setCamera).toHaveLength(1);
      // That event came before the overlay listened: the box stays empty, so it tries again.
      at(1_000); // 2 s
      expect(setCamera).toHaveLength(2);
      box.letters = true;
      at(60_000);
      expect(setCamera).toHaveLength(2);
    });

    it('stops two minutes after the first draw when the box stays empty (an image without orientation)', () => {
      const { render, at, setCamera } = setup();
      render();
      at(4_000);
      expect(setCamera).toHaveLength(4); // 0.3, 1, 2 and 4 s
      at(116_000);
      const sent = setCamera.length;
      expect(sent).toBe(4 + 23); // then every 5 s up to 120 s
      at(600_000);
      render(); // later draws of the same series do not start it again
      at(600_000);
      expect(setCamera).toHaveLength(sent);
    });

    it('watches the next series in the same viewport afresh, and a viewport that went away not at all', () => {
      const { el, vp, box, render, at, setCamera } = setup();
      render();
      at(300);
      expect(setCamera).toHaveLength(1);
      box.letters = true;
      at(1_000);
      vp.imageIds = ['img:b1'];
      box.letters = false;
      render();
      at(300);
      expect(setCamera).toHaveLength(2);
      el.isConnected = false;
      at(130_000);
      expect(setCamera).toHaveLength(2);
    });

    it('watches again when the letters went away after they showed (OHIF mounted a new overlay)', () => {
      const { box, render, at, setCamera } = setup();
      box.letters = true;
      render();
      at(300);
      expect(setCamera).toHaveLength(0);
      box.letters = false;
      render();
      at(300);
      expect(setCamera).toHaveLength(1);
    });

    it('never throws into the viewer when a viewport is torn down mid-look', () => {
      const { vp, render, at } = setup();
      vp.getCamera = () => {
        throw new Error('The viewport has been destroyed');
      };
      expect(() => render()).not.toThrow();
      expect(() => at(10_000)).not.toThrow();
    });
  });
});
