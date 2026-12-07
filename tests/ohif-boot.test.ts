import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const SRC = readFileSync('ohif/tamias-boot.js', 'utf8');

function boot(registry: Map<string, string> | null) {
  const calls: string[] = [];
  const parent: Record<string, unknown> = registry ? { __TAMIAS_OHIF__: { manifests: registry } } : {};
  const win: Record<string, unknown> = {
    location: { href: 'http://app.test/ohif/segmentation', origin: 'http://app.test' },
    fetch: (input: string) => {
      calls.push(input);
      return Promise.resolve(new Response('network'));
    },
  };
  win.parent = parent;
  runInNewContext(SRC, { window: win, URL, Response, Promise });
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
});
