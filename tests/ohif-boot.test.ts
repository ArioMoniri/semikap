import { describe, expect, it } from 'vitest';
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
    /** A viewport element inside a cell whose marker box is empty, or shows letters. */
    function setup() {
      const listeners: Array<{ type: string; fn: (e: unknown) => void; capture?: boolean }> = [];
      const box = { letters: false, querySelector: (sel: string) => (sel === '.orientation-marker' && box.letters ? {} : null) };
      const cell = { querySelector: (sel: string) => (sel === '.ViewportOrientationMarkers' && cell.hasBox ? box : null), parentElement: null, hasBox: true };
      const el = { nodeType: 1, isConnected: true, parentElement: cell, querySelector: () => null };
      const camera = { focalPoint: [1, 2, 3] };
      const setCamera: unknown[] = [];
      const vp = { imageIds: ['img:a1', 'img:a2'], getImageIds: () => vp.imageIds, getCamera: () => camera, setCamera: (c: unknown) => setCamera.push(c) };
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
      const render = async () => {
        rendered[0]!.fn({ target: el });
        await new Promise((r) => setTimeout(r, 350));
      };
      return { box, cell, vp, camera, setCamera, render };
    }

    it('sends one camera event, the camera set to itself, when a drawn viewport shows no letters', async () => {
      const { setCamera, camera, render } = setup();
      await render();
      expect(setCamera).toEqual([camera]);
    });

    it('leaves a viewport alone that shows its letters, or whose markers are turned off', async () => {
      const shown = setup();
      shown.box.letters = true;
      await shown.render();
      expect(shown.setCamera).toEqual([]);
      const off = setup();
      off.cell.hasBox = false;
      await off.render();
      expect(off.setCamera).toEqual([]);
    });

    it('waits for the burst of renders, and gives up on a series after three tries', async () => {
      const { setCamera, render, vp } = setup();
      // Renders close together (a viewport opening) are one check.
      void render();
      void render();
      await render();
      expect(setCamera).toHaveLength(1);
      for (let i = 0; i < 4; i++) await render();
      expect(setCamera).toHaveLength(3);
      // The next series in the same viewport gets its own tries.
      vp.imageIds = ['img:b1'];
      await render();
      expect(setCamera).toHaveLength(4);
    });
  });
});
