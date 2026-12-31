/**
 * A3: streaming a slide from a DICOMweb server. Unit parts (multipart
 * parsing, slide references, the server allowlist, the build-time server
 * list and its CSP) on their own; then a real slide: the CPTAC-COAD series
 * d77f85fb-b172-4077-90d2-1c48b07c53a8 (CC BY 4.0, see
 * tests/fixtures/pathology/dicom-wsi/SOURCES.json) streamed from the IDC's
 * public DICOMweb proxy, against the same level read from its DICOM file
 * (downloaded from the IDC open-data bucket at test time to the system temp
 * folder). Both network parts are skipped when the hosts cannot be reached.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configuredDicomwebServers, withDicomwebConnectSources } from '../scripts/dicomweb-servers.mjs';
import { fetchFrame, multipartBoundary, parseMultipart, searchSlideSeries, seriesMetadata, transferSyntaxOf } from '../src/lib/pathology/dicomweb/client';
import {
  assertDicomwebServerAllowed,
  checkServerUrl,
  IDC_DICOMWEB,
  requestDesktopServer,
  setAllowedDicomwebServers,
} from '../src/lib/pathology/dicomweb/servers';
import { decodeDicomwebSlide, encodeDicomwebSlide } from '../src/lib/pathology/tilesources/dicomweb-ref';
import { createDicomWsiTileLoader } from '../src/lib/pathology/tilesources/dicom-wsi';
import { createDicomwebWsiTileLoader } from '../src/lib/pathology/tilesources/dicomweb-wsi';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const enc = new TextEncoder();

afterEach(() => {
  vi.unstubAllGlobals();
  setAllowedDicomwebServers([]);
});

describe('multipart answers', () => {
  it('reads the boundary, quoted or not, and the transfer syntax', () => {
    expect(multipartBoundary('multipart/related; boundary=abc123; type="application/octet-stream"')).toBe('abc123');
    expect(multipartBoundary('multipart/related; type="image/jp2"; boundary="a b"')).toBe('a b');
    expect(transferSyntaxOf('image/jp2; transfer-syntax=1.2.840.10008.1.2.4.91')).toBe('1.2.840.10008.1.2.4.91');
    expect(transferSyntaxOf('multipart/related; transfer-syntax=*')).toBeNull();
  });

  it('splits parts and keeps their bytes exactly, including CR LF inside them', () => {
    const a = new Uint8Array([0xff, 0x4f, 0x0d, 0x0a, 0x2d, 0x2d, 0x00, 0xd9]);
    const b = new Uint8Array([1, 2, 3]);
    const body = new Uint8Array([
      ...enc.encode('--XYZ\r\nContent-Type: image/jp2; transfer-syntax=1.2.840.10008.1.2.4.91\r\n\r\n'),
      ...a,
      ...enc.encode('\r\n--XYZ\r\nContent-Type: application/octet-stream\r\n\r\n'),
      ...b,
      ...enc.encode('\r\n--XYZ--\r\n'),
    ]);
    const parts = parseMultipart(body, 'multipart/related; boundary=XYZ');
    expect(parts.map((p) => Array.from(p.body))).toEqual([Array.from(a), Array.from(b)]);
    expect(parts[0]!.headers['content-type']).toMatch(/transfer-syntax=1\.2\.840\.10008\.1\.2\.4\.91/);
    expect(() => parseMultipart(body.subarray(0, 40), 'multipart/related; boundary=XYZ')).toThrow(/not closed|end of headers/);
  });
});

describe('slide references', () => {
  const ref = { server: IDC_DICOMWEB, study: '1.2.3', series: '4.5.6' };
  it('round-trips and refuses anything else', () => {
    expect(decodeDicomwebSlide(encodeDicomwebSlide(ref))).toEqual(ref);
    expect(decodeDicomwebSlide(enc.encode('{"kind":"tamias.dicomweb-slide","version":1,"server":"x","study":"1;2","series":"3"}'))).toBeNull();
    expect(decodeDicomwebSlide(enc.encode('{"a":1}'))).toBeNull();
    expect(decodeDicomwebSlide(new Uint8Array([0x49, 0x49, 0x2a, 0]))).toBeNull();
  });

  it('is never opened against a server that is not allowed, and nothing is fetched', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const bytes = encodeDicomwebSlide({ ...ref, server: 'https://elsewhere.example.org/dicom-web' });
    await expect(openSlide({ bytes, filename: 'x' })).rejects.toThrow(/elsewhere\.example\.org is not one this app may contact/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('servers', () => {
  it('allows the IDC, and others only once added', () => {
    expect(() => assertDicomwebServerAllowed(IDC_DICOMWEB)).not.toThrow();
    expect(() => assertDicomwebServerAllowed('https://pacs.example.org/dicom-web')).toThrow(/not one this app may contact/);
    setAllowedDicomwebServers(['https://pacs.example.org/dicom-web/']);
    expect(() => assertDicomwebServerAllowed('https://pacs.example.org/dicom-web')).not.toThrow();
  });

  it('checks a typed address', () => {
    expect(checkServerUrl(' https://pacs.example.org/dicom-web/ ')).toBe('https://pacs.example.org/dicom-web');
    expect(checkServerUrl('http://localhost:8042/dicom-web')).toBe('http://localhost:8042/dicom-web');
    expect(() => checkServerUrl('http://pacs.example.org/dicom-web')).toThrow(/https/);
    expect(() => checkServerUrl('https://user:pw@pacs.example.org/')).toThrow(/user name/);
    expect(() => checkServerUrl('https://pacs.example.org/?token=1')).toThrow(/\?/);
    expect(() => checkServerUrl('pacs')).toThrow(/full address/);
  });

  it('asks the desktop shell to add a server (its own dialog), with the address checked first', async () => {
    const calls: Array<[string, unknown]> = [];
    const invoke = (async (cmd: string, args?: unknown) => {
      calls.push([cmd, args]);
      return [{ name: 'Lab', url: 'https://pacs.example.org/dicom-web' }];
    }) as never;
    const list = await requestDesktopServer('p1', ' Lab ', 'https://pacs.example.org/dicom-web/', invoke);
    expect(list).toEqual([{ name: 'Lab', url: 'https://pacs.example.org/dicom-web', kind: 'desktop' }]);
    expect(calls).toEqual([['dicomweb_add_server', { profile: 'p1', name: 'Lab', url: 'https://pacs.example.org/dicom-web' }]]);
    await expect(requestDesktopServer('p1', 'x', 'ftp://a', invoke)).rejects.toThrow(/https/);
    expect(calls).toHaveLength(1);
  });
});

describe('self-hosted server list (build time)', () => {
  const html = readFileSync('index.html', 'utf8');
  const connect = (h: string) => /http-equiv="Content-Security-Policy"\s+content="[^"]*?connect-src ([^;]*);/.exec(h)![1]!.split(/\s+/);

  it('is empty by default, and the page is unchanged (the public build stays IDC only)', () => {
    expect(configuredDicomwebServers({}, () => '')).toEqual([]);
    expect(withDicomwebConnectSources(html, [])).toBe(html);
  });

  it('adds exactly the listed origins to connect-src and nothing else', () => {
    const servers = configuredDicomwebServers(
      { TAMIAS_DICOMWEB_SERVERS: '[{"name":"PACS","url":"https://pacs.example.org/dicom-web/"},{"name":"Archive","url":"https://pacs.example.org/archive"}]' },
      () => ''
    );
    expect(servers).toEqual([
      { name: 'PACS', url: 'https://pacs.example.org/dicom-web' },
      { name: 'Archive', url: 'https://pacs.example.org/archive' },
    ]);
    const out = withDicomwebConnectSources(html, servers);
    const added = connect(out).filter((s) => !connect(html).includes(s));
    expect(added).toEqual(['https://pacs.example.org']);
    // Every other directive is the same.
    const others = (h: string) => /content="([^"]+)"/.exec(h.slice(h.indexOf('http-equiv="Content-Security-Policy"')))![1]!.split(';').filter((d) => !d.trim().startsWith('connect-src'));
    expect(others(out)).toEqual(others(html));
  });

  it('refuses unsafe entries', () => {
    const bad = (v: string) => () => configuredDicomwebServers({ TAMIAS_DICOMWEB_SERVERS: v }, () => '');
    expect(bad('[{"name":"a","url":"http://pacs.example.org"}]')).toThrow(/https/);
    expect(bad('[{"name":"a","url":"https://u:p@pacs.example.org"}]')).toThrow(/user name/);
    expect(bad('[{"name":"","url":"https://pacs.example.org"}]')).toThrow(/name/);
    expect(bad('{"name":"a"}')).toThrow(/array/);
    expect(bad('[x')).toThrow(/JSON/);
    expect(configuredDicomwebServers({ TAMIAS_DICOMWEB_SERVERS_FILE: 'f.json' }, () => '[{"name":"F","url":"https://f.example.org/dw"}]')).toEqual([
      { name: 'F', url: 'https://f.example.org/dw' },
    ]);
  });
});

describe('a real slide streamed from the IDC', () => {
  const STUDY = '2.25.197804901342611105211373781614158762651';
  const SERIES = '1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.2.0';
  const FOLDER = 'd77f85fb-b172-4077-90d2-1c48b07c53a8';
  const LEVEL_FILE = 'c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm'; // VOLUME 2880 x 1545, JPEG 2000
  let local: Uint8Array | null = null;
  let online = true;
  beforeAll(async () => {
    try {
      const meta = await fetch(`${IDC_DICOMWEB}/studies/${STUDY}/series/${SERIES}/metadata`, { headers: { Accept: 'application/dicom+json' } });
      online = meta.ok;
      const cache = join(tmpdir(), 'tamias-test-idc', FOLDER);
      mkdirSync(cache, { recursive: true });
      const path = join(cache, LEVEL_FILE);
      if (!existsSync(path)) {
        const r = await fetch(`https://idc-open-data.s3.amazonaws.com/${FOLDER}/${LEVEL_FILE}`);
        if (!r.ok) throw new Error(String(r.status));
        writeFileSync(path, new Uint8Array(await r.arrayBuffer()));
      }
      local = new Uint8Array(readFileSync(path));
    } catch {
      online = false;
    }
  }, 120_000);

  it('lists the series as a slide series and reads its metadata without patient attributes kept', async (ctx) => {
    if (!online) ctx.skip();
    const found = await searchSlideSeries(IDC_DICOMWEB, { study: STUDY });
    const s = found.find((x) => x.series === SERIES)!;
    expect(s).toBeDefined();
    expect(Object.keys(s).sort()).toEqual(['date', 'description', 'instances', 'series', 'study']);
    const meta = await seriesMetadata(IDC_DICOMWEB, STUDY, SERIES);
    expect(meta.length).toBe(6);
    const frame = await fetchFrame(IDC_DICOMWEB, STUDY, SERIES, '1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.28.0', 1);
    expect(frame.transferSyntax).toBe('1.2.840.10008.1.2.4.91');
    // A JPEG 2000 codestream: SOC then SIZ.
    expect(Array.from(frame.bytes.subarray(0, 4))).toEqual([0xff, 0x4f, 0xff, 0x51]);
  }, 120_000);

  it('gives the same pixels as the local file, fetching only the frames read', async (ctx) => {
    if (!online || !local) ctx.skip();
    const realFetch = globalThis.fetch;
    const frames: string[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (/\/frames\//.test(url)) frames.push(url.slice(url.lastIndexOf('/instances/')));
      return realFetch(url, init);
    });
    const remote = await createDicomwebWsiTileLoader({ server: IDC_DICOMWEB, study: STUDY, series: SERIES }, 'IDC slide', { decodePool: null });
    expect(remote.meta.levels).toBe(3);
    expect(remote.meta.levelDims[2]).toEqual([2880, 1545]);
    expect(frames).toEqual([]);
    const file = await createDicomWsiTileLoader(local!, LEVEL_FILE, [], { decodePool: null });
    expect(file.meta.width).toBe(2880);
    // A 512 x 512 region of the 2880 x 1545 level, read on that level (downsample 16 of level 0).
    const ds = remote.meta.downsamples[2]!;
    const a = await remote.readRegion(1024 * ds, 512 * ds, 512 * ds, 512 * ds, 512, 512);
    const b = await file.readRegion(1024, 512, 512, 512, 512, 512);
    let diff = 0;
    for (let i = 0; i < a.rgba.length; i++) diff += Math.abs(a.rgba[i]! - b.rgba[i]!);
    expect(diff).toBe(0);
    // 256 px tiles: the region covers 3 x 3 of them (1024 is a tile edge, 1536 too), no more.
    expect(new Set(frames).size).toBeLessThanOrEqual(9);
    expect(frames.every((f) => f.includes('.28.0/frames/'))).toBe(true);
  }, 180_000);
});
