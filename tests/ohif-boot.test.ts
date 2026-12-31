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
  describe('a viewer part or worker whose load failed is asked for again (sections 10 and 11, #255)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Node has no ErrorEvent: the browser's, as far as these tests use it. */
    class ErrorEvent extends Event {
      message: string;
      filename = '';
      lineno = 0;
      colno = 0;
      error: unknown = undefined;
      constructor(type: string, init: EventInit & { message?: string } = {}) {
        super(type, init);
        this.message = init.message ?? '';
      }
    }

    interface FakeEl {
      tagName: string;
      src?: string;
      href?: string;
      rel?: string;
      type?: string;
      parentNode: FakeParent | null;
      nextSibling: FakeEl | null;
      onload: ((e: unknown) => void) | null;
      onerror: ((e: unknown) => void) | null;
      [k: string]: unknown;
    }
    interface FakeParent {
      children: FakeEl[];
      appendChild(el: FakeEl): void;
      insertBefore(el: FakeEl, ref: FakeEl | null): void;
      removeChild(el: FakeEl): void;
    }

    function setup(o: { controlled?: boolean } = {}) {
      vi.useFakeTimers();
      const listeners: Array<{ type: string; fn: (e: unknown) => void; capture?: boolean }> = [];
      const head: FakeParent = {
        children: [],
        appendChild(el) {
          el.parentNode = head;
          head.children.push(el);
        },
        insertBefore(el, ref) {
          el.parentNode = head;
          const i = ref ? head.children.indexOf(ref) : -1;
          head.children.splice(i < 0 ? head.children.length : i, 0, el);
        },
        removeChild(el) {
          el.parentNode = null;
          head.children = head.children.filter((c) => c !== el);
        },
      };
      const make = (tag: string): FakeEl => ({ tagName: tag.toUpperCase(), parentNode: null, nextSibling: null, onload: null, onerror: null });
      const fetched: string[] = [];
      let fetchFails = 0;
      const made: NativeWorker[] = [];
      class NativeWorker extends EventTarget {
        posted: unknown[][] = [];
        terminated = false;
        constructor(public url: string) {
          super();
          made.push(this);
        }
        postMessage(...args: unknown[]) {
          this.posted.push(args);
        }
        terminate() {
          this.terminated = true;
        }
      }
      const win: Record<string, unknown> = {
        location: { href: 'http://app.test/ohif/', origin: 'http://app.test' },
        navigator: { serviceWorker: { controller: o.controlled === false ? null : {} } },
        fetch: (url: string) => {
          fetched.push(url);
          return fetchFails-- > 0 ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('self.x = 1;'));
        },
        addEventListener: (type: string, fn: (e: unknown) => void, capture?: boolean) => listeners.push({ type, fn, capture }),
        Worker: NativeWorker,
      };
      win.parent = {};
      const document = { head, createElement: make };
      runInNewContext(SRC, {
        window: win,
        document,
        URL,
        Response,
        Promise,
        Date,
        XMLHttpRequest: FakeXhr,
        EventTarget,
        Event,
        ErrorEvent,
        MessageEvent,
        setInterval,
        clearInterval,
        setTimeout,
        clearTimeout,
      });
      const capture = listeners.find((l) => l.type === 'error' && l.capture)!;
      /** An error event for `target`, as it travels down: did it stop here? */
      const fail = (target: FakeEl) => {
        let stopped = false;
        capture.fn({ type: 'error', target, stopImmediatePropagation: () => (stopped = true) });
        return stopped;
      };
      /** A chunk as OHIF's loader adds it: its own load and error handlers, in the head. */
      const chunk = (tag: 'script' | 'link', url: string) => {
        const el = make(tag);
        const heard: string[] = [];
        if (tag === 'script') el.src = url;
        else {
          el.rel = 'stylesheet';
          el.type = 'text/css';
          el.href = url;
        }
        el.onload = (e) => heard.push(`load ${(e as { type: string }).type}`);
        el.onerror = (e) => heard.push(`error ${(e as { type: string }).type}`);
        head.appendChild(el);
        return { el, heard };
      };
      const retries = () => head.children.filter((c) => c.__tamiasRetryOf);
      return { win, head, fail, chunk, retries, fetched, made, failFetches: (n: number) => (fetchFails = n) };
    }

    it('asks again for a script chunk whose load failed; the loader hears only that it loaded', () => {
      const t = setup();
      const url = 'http://app.test/ohif/2169.bundle.86edb6746bb9155a.js';
      const { el, heard } = t.chunk('script', url);
      // The error goes no further: the loader (and the shell's watcher) do not hear of it.
      expect(t.fail(el)).toBe(true);
      expect(t.retries()).toHaveLength(0);
      vi.advanceTimersByTime(200);
      const [again] = t.retries();
      expect(again).toMatchObject({ tagName: 'SCRIPT', src: url });
      again!.onload!({ type: 'load', target: again });
      expect(heard).toEqual(['load load']);
      expect(t.retries()).toHaveLength(0);
      expect(t.win.__tamiasAssetFailures).toEqual([]);
    });

    it('asks four times in all, about 5 s; then the loader hears the last error and the failure is recorded', () => {
      const t = setup();
      const url = 'http://app.test/ohif/6489.bundle.95cb243641a61a2f.js';
      const { el, heard } = t.chunk('script', url);
      t.fail(el);
      for (const ms of [200, 600, 1500, 3000]) {
        vi.advanceTimersByTime(ms - 1);
        expect(t.retries()).toHaveLength(0);
        vi.advanceTimersByTime(1);
        const [again] = t.retries();
        expect(again).toBeDefined();
        expect(t.fail(again!)).toBe(true);
        expect(t.retries()).toHaveLength(0);
      }
      vi.advanceTimersByTime(10_000);
      expect(t.retries()).toHaveLength(0);
      expect(heard).toEqual(['error error']);
      expect((t.win.__tamiasAssetFailures as Array<{ url: string }>).map((f) => f.url)).toEqual([url]);
    });

    it('asks again for a stylesheet chunk; the one that loaded takes the place of the one that failed', () => {
      const t = setup();
      const url = 'http://app.test/ohif/6214.css';
      const { el, heard } = t.chunk('link', url);
      expect(t.fail(el)).toBe(true);
      vi.advanceTimersByTime(200);
      const [again] = t.retries();
      expect(again).toMatchObject({ tagName: 'LINK', rel: 'stylesheet', type: 'text/css', href: url });
      again!.onload!({ type: 'load', target: again });
      expect(heard).toEqual(['load load']);
      expect(t.head.children).toEqual([again]);
    });

    it('leaves a part alone that the loader stopped waiting for (its own timeout)', () => {
      const t = setup();
      const { el } = t.chunk('script', 'http://app.test/ohif/89.bundle.4f864ebcebaeef9b.js');
      t.fail(el);
      el.onload = el.onerror = null;
      vi.advanceTimersByTime(10_000);
      expect(t.retries()).toHaveLength(0);
    });

    it('records at once, and does not ask again for, a file of the page itself (no loader waits for it)', () => {
      const t = setup();
      const el = { tagName: 'SCRIPT', src: 'http://app.test/ohif/app-config.js', parentNode: null, nextSibling: null, onload: null, onerror: null };
      expect(t.fail(el)).toBe(false);
      vi.advanceTimersByTime(10_000);
      expect(t.retries()).toHaveLength(0);
      expect((t.win.__tamiasAssetFailures as Array<{ url: string }>).map((f) => f.url)).toEqual(['http://app.test/ohif/app-config.js']);
    });

    it('starts a viewer worker once its script is fetched, asked again if that fails; messages wait in order', async () => {
      const t = setup();
      t.failFetches(1);
      const W = t.win.Worker as new (u: unknown, o?: unknown) => Worker;
      const url = new URL('http://app.test/ohif/histogram-worker.bundle.ec5f0cf05ce3909c.js');
      const w = new W(url, { name: 'histogram-worker' });
      expect(w instanceof (t.win.Worker as typeof Worker)).toBe(true);
      const heard: unknown[] = [];
      w.onmessage = (e) => heard.push(e.data);
      w.postMessage('first');
      w.postMessage('second', []);
      expect(t.made).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(200);
      expect(t.fetched).toEqual([url.href, url.href]);
      expect(t.made.map((m) => m.url)).toEqual([url.href]);
      expect(t.made[0]!.posted).toEqual([['first'], ['second', []]]);
      w.postMessage('third');
      expect(t.made[0]!.posted).toHaveLength(3);
      // What the worker says reaches the viewer through the same object.
      t.made[0]!.dispatchEvent(new MessageEvent('message', { data: 'answer' }));
      expect(heard).toEqual(['answer']);
    });

    it('relays the real worker\'s messages and errors, and terminate stops a worker that has not started yet', async () => {
      const t = setup();
      const W = t.win.Worker as new (u: unknown, o?: unknown) => Worker;
      const w = new W('http://app.test/ohif/8547.bundle.b9477cca94f45255.js');
      const heard: string[] = [];
      w.addEventListener('message', (e) => heard.push(`message ${(e as MessageEvent).data}`));
      w.onerror = () => heard.push('error');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.made).toHaveLength(1);
      t.made[0]!.dispatchEvent(new MessageEvent('message', { data: 'done' }));
      t.made[0]!.dispatchEvent(new Event('error'));
      expect(heard).toEqual(['message done', 'error']);
      w.terminate();
      expect(t.made[0]!.terminated).toBe(true);
      const second = new W('http://app.test/ohif/1644.bundle.237f0ac59d5e9b04.js');
      second.postMessage('never');
      second.terminate();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.made).toHaveLength(1);
    });

    it('starts a new worker when the script load of the first was cut off after all, and sends it what the first was sent', async () => {
      const t = setup();
      const W = t.win.Worker as new (u: unknown, o?: unknown) => Worker;
      const w = new W('http://app.test/ohif/histogram-worker.bundle.ec5f0cf05ce3909c.js', { name: 'histogram-worker' });
      const heard: string[] = [];
      w.addEventListener('message', (e) => heard.push(`message ${(e as MessageEvent).data}`));
      w.addEventListener('error', () => heard.push('error'));
      w.postMessage('compute');
      await vi.advanceTimersByTimeAsync(0);
      expect(t.made).toHaveLength(1);
      w.postMessage('more');
      // Its script did not load: a plain error event, before it said anything.
      t.made[0]!.dispatchEvent(new Event('error', { cancelable: true }));
      expect(t.made[0]!.terminated).toBe(true);
      expect(heard).toEqual([]);
      w.postMessage('meanwhile');
      await vi.advanceTimersByTimeAsync(200);
      expect(t.made).toHaveLength(2);
      expect(t.made[1]!.posted).toEqual([['compute'], ['more'], ['meanwhile']]);
      t.made[1]!.dispatchEvent(new MessageEvent('message', { data: 'done' }));
      // Once it has answered, an error is the worker's own: said, not hidden.
      t.made[1]!.dispatchEvent(new Event('error', { cancelable: true }));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.made).toHaveLength(2);
      expect(heard).toEqual(['message done', 'error']);
    });

    it('does not start it again when a message moved something to it, or the error is its own code\'s', async () => {
      const t = setup();
      const W = t.win.Worker as new (u: unknown, o?: unknown) => Worker;
      const moved = new W('http://app.test/ohif/8547.bundle.b9477cca94f45255.js');
      const heard: string[] = [];
      moved.onerror = () => heard.push('moved: error');
      await vi.advanceTimersByTimeAsync(0);
      const buffer = new ArrayBuffer(8);
      moved.postMessage(buffer, [buffer]);
      t.made[0]!.dispatchEvent(new Event('error', { cancelable: true }));
      const thrown = new W('http://app.test/ohif/1644.bundle.237f0ac59d5e9b04.js');
      thrown.onerror = (e) => heard.push(`thrown: ${(e as ErrorEvent).message}`);
      await vi.advanceTimersByTimeAsync(0);
      t.made[1]!.dispatchEvent(new ErrorEvent('error', { message: 'x is not defined', cancelable: true }));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.made).toHaveLength(2);
      expect(heard).toEqual(['moved: error', 'thrown: x is not defined']);
    });

    it('makes plain workers outside the viewer, or where no service worker controls the document (the desktop app)', () => {
      const t = setup();
      const W = t.win.Worker as new (u: unknown, o?: unknown) => Worker;
      new W('blob:http://app.test/1234');
      new W('http://app.test/assets/sam.worker-abc.js');
      expect(t.made).toHaveLength(2);
      expect(t.fetched).toEqual([]);
      const d = setup({ controlled: false });
      new (d.win.Worker as new (u: unknown) => Worker)('http://app.test/ohif/8547.bundle.b9477cca94f45255.js');
      expect(d.made).toHaveLength(1);
      expect(d.fetched).toEqual([]);
    });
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
