/**
 * Issue #163: the build writes `.br` and `.gz` copies beside compressible
 * files, and scripts/serve.mjs sends them by Accept-Encoding with the
 * original Content-Type, `Content-Encoding` and `Vary`; a Range request gets
 * the original bytes; already-compressed files are left alone; the security
 * headers stay as they were. The served files are copies of real build
 * output shapes (text, a .gz example, a PNG), made up here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRange, pickEncoding, precompressDir } from '../scripts/static-encoding.mjs';

describe('pickEncoding', () => {
  const both = ['br', 'gzip'];
  it('prefers brotli, then gzip, among what the client accepts', () => {
    expect(pickEncoding('gzip, deflate, br, zstd', both)).toBe('br');
    expect(pickEncoding('gzip, deflate', both)).toBe('gzip');
    expect(pickEncoding('br', ['gzip'])).toBeNull();
    expect(pickEncoding('gzip;q=0.5, br;q=0.1', ['gzip'])).toBe('gzip');
  });
  it('honours q=0, a wildcard and identity', () => {
    expect(pickEncoding('br;q=0, gzip', both)).toBe('gzip');
    expect(pickEncoding('br;q=0, gzip;q=0', both)).toBeNull();
    expect(pickEncoding('*', both)).toBe('br');
    expect(pickEncoding('*;q=0', both)).toBeNull();
    expect(pickEncoding('br;q=0, *', both)).toBe('gzip');
    expect(pickEncoding('identity', both)).toBeNull();
    expect(pickEncoding(' BR ; Q=1 ', both)).toBe('br');
  });
  it('sends the file as it is without a header or a copy', () => {
    expect(pickEncoding(undefined, both)).toBeNull();
    expect(pickEncoding('', both)).toBeNull();
    expect(pickEncoding('br, gzip', [])).toBeNull();
  });
});

describe('parseRange', () => {
  it('reads one range of the file', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
    expect(parseRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
  });
  it('refuses a range past the end, ignores what it cannot read', () => {
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
    expect(parseRange('items=0-1', 100)).toBeNull();
    expect(parseRange('bytes=9-1', 100)).toBeNull();
    expect(parseRange(undefined, 100)).toBeNull();
  });
});

const text = 'export const greeting = "The scan opens on this computer.";\n'.repeat(400);

function makeDist(): string {
  const root = mkdtempSync(join(tmpdir(), 'tamias-dist-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), `<!doctype html><title>t</title>${'<p>x</p>'.repeat(300)}`);
  writeFileSync(join(root, 'assets', 'app-abc.js'), text);
  writeFileSync(join(root, 'assets', 'tiny-abc.js'), 'export {};');
  writeFileSync(join(root, 'assets', 'app-abc.js.map'), text);
  // Already compressed: an example volume, and a PNG.
  writeFileSync(join(root, 'assets', 'chest_ct.nii-abc.gz'), gzipSync(Buffer.from(text)));
  writeFileSync(join(root, 'assets', 'logo-abc.png'), Buffer.alloc(4096, 7));
  return root;
}

describe('precompressDir', () => {
  it('keeps no copy that is not at least 10% smaller (random WASM bytes)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tamias-dist-'));
    writeFileSync(join(root, 'noise.wasm'), randomBytes(64 * 1024));
    // Compresses by a few percent only: a third of it is one repeated byte.
    writeFileSync(join(root, 'mostly-noise.wasm'), Buffer.concat([randomBytes(60 * 1024), Buffer.alloc(4 * 1024, 1)]));
    writeFileSync(join(root, 'text.wasm'), Buffer.from(text));
    await precompressDir(root);
    for (const f of ['noise.wasm', 'mostly-noise.wasm']) {
      expect(existsSync(join(root, `${f}.br`)), f).toBe(false);
      expect(existsSync(join(root, `${f}.gz`)), f).toBe(false);
    }
    expect(existsSync(join(root, 'text.wasm.br'))).toBe(true);
  });

  it('writes smaller copies of text files only', async () => {
    const root = makeDist();
    const t = await precompressDir(root);
    expect(t.files).toBe(2);
    const js = join(root, 'assets', 'app-abc.js');
    expect(brotliDecompressSync(readFileSync(`${js}.br`)).toString()).toBe(text);
    expect(gunzipSync(readFileSync(`${js}.gz`)).toString()).toBe(text);
    expect(existsSync(join(root, 'index.html.br'))).toBe(true);
    // The manifest the server checks copies against: content, not file times.
    const manifest = JSON.parse(readFileSync(join(root, 'precompressed.json'), 'utf8'));
    expect(manifest.schema).toBe('tamias.precompressed.v1');
    expect(manifest.files['assets/app-abc.js']).toEqual({ size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
    expect(Object.keys(manifest.files).sort()).toEqual(['assets/app-abc.js', 'index.html']);
    for (const left of ['tiny-abc.js', 'app-abc.js.map', 'chest_ct.nii-abc.gz', 'logo-abc.png']) {
      expect(existsSync(join(root, 'assets', `${left}.br`)), left).toBe(false);
      expect(existsSync(join(root, 'assets', `${left}.gz`)), left).toBe(false);
    }
  });
});

interface Got {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('scripts/serve.mjs', () => {
  let server: ChildProcess;
  let port = 0;
  let root = '';
  beforeAll(async () => {
    root = makeDist();
    // A file changed after the build: its copies are out of date, never sent.
    writeFileSync(join(root, 'assets', 'stale-abc.js'), text);
    // A file only copied after the build (an artifact download, `cp -r`): newer
    // than its copies, the same bytes: its copies are still sent.
    writeFileSync(join(root, 'assets', 'copied-abc.js'), text);
    // An edit that keeps the size: still caught.
    writeFileSync(join(root, 'assets', 'same-size-abc.js'), text);
    await precompressDir(root);
    const later = new Date(Date.now() + 60_000);
    writeFileSync(join(root, 'assets', 'stale-abc.js'), text.toUpperCase());
    writeFileSync(join(root, 'assets', 'same-size-abc.js'), text.replace('scan', 'SCAN'));
    for (const f of ['stale-abc.js', 'copied-abc.js', 'same-size-abc.js']) utimesSync(join(root, 'assets', f), later, later);
    server = spawn(process.execPath, ['scripts/serve.mjs'], {
      env: { ...process.env, TAMIAS_DIST: root, HOST: '127.0.0.1', PORT: String(20000 + Math.floor(Math.random() * 20000)) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    port = await new Promise<number>((resolve, reject) => {
      let out = '';
      server.stdout!.on('data', (c: Buffer) => {
        out += c.toString();
        const m = /TAMIAS_PORT=(\d+)/.exec(out);
        if (m) resolve(Number(m[1]));
      });
      server.on('exit', (code) => reject(new Error(`serve.mjs exited with ${code}`)));
    });
  });
  afterAll(() => {
    server?.kill();
  });

  const security = (h: Got['headers']) => ({
    coop: h['cross-origin-opener-policy'],
    coep: h['cross-origin-embedder-policy'],
    corp: h['cross-origin-resource-policy'],
    nosniff: h['x-content-type-options'],
  });
  const SECURITY = { coop: 'same-origin', coep: 'require-corp', corp: 'same-origin', nosniff: 'nosniff' };

  it('sends the brotli copy to a browser, with the original type', async () => {
    const r = await get(port, '/assets/app-abc.js', { 'accept-encoding': 'gzip, deflate, br, zstd' });
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(r.headers['content-type']).toBe('application/javascript; charset=utf-8');
    expect(r.headers.vary).toBe('Accept-Encoding');
    expect(Number(r.headers['content-length'])).toBe(r.body.length);
    expect(r.body.length).toBeLessThan(text.length / 10);
    expect(brotliDecompressSync(r.body).toString()).toBe(text);
    expect(security(r.headers)).toEqual(SECURITY);
  });

  it('sends gzip where brotli is not accepted, the file itself where neither is', async () => {
    const gz = await get(port, '/assets/app-abc.js', { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.body).toString()).toBe(text);
    const plain = await get(port, '/assets/app-abc.js');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(plain.body.toString()).toBe(text);
  });

  it('compresses the page itself and its SPA fallback', async () => {
    for (const path of ['/', '/index.html', '/review/radiology']) {
      const r = await get(port, path, { 'accept-encoding': 'br' });
      expect(r.headers['content-encoding'], path).toBe('br');
      expect(r.headers['content-type'], path).toBe('text/html; charset=utf-8');
      expect(brotliDecompressSync(r.body).toString(), path).toContain('<title>t</title>');
    }
  });

  it('answers a range with the bytes of the file, not of a copy', async () => {
    const r = await get(port, '/assets/app-abc.js', { 'accept-encoding': 'br', range: 'bytes=7-11' });
    expect(r.status).toBe(206);
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.headers['content-range']).toBe(`bytes 7-11/${text.length}`);
    expect(r.body.toString()).toBe(text.slice(7, 12));
    const past = await get(port, '/assets/app-abc.js', { range: `bytes=${text.length}-` });
    expect(past.status).toBe(416);
    expect(past.headers['content-range']).toBe(`bytes */${text.length}`);
  });

  it('leaves already-compressed files alone', async () => {
    const nii = await get(port, '/assets/chest_ct.nii-abc.gz', { 'accept-encoding': 'br, gzip' });
    expect(nii.headers['content-encoding']).toBeUndefined();
    expect(nii.headers.vary).toBeUndefined();
    expect(gunzipSync(nii.body).toString()).toBe(text);
    const png = await get(port, '/assets/logo-abc.png', { 'accept-encoding': 'br, gzip' });
    expect(png.headers['content-encoding']).toBeUndefined();
    expect(png.headers['content-type']).toBe('image/png');
    expect(security(png.headers)).toEqual(SECURITY);
  });

  it('sends the file itself when it changed after its copies were written', async () => {
    const r = await get(port, '/assets/stale-abc.js', { 'accept-encoding': 'br, gzip' });
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.body.toString()).toBe(text.toUpperCase());
    const same = await get(port, '/assets/same-size-abc.js', { 'accept-encoding': 'br, gzip' });
    expect(same.headers['content-encoding']).toBeUndefined();
    expect(same.body.toString()).toBe(text.replace('scan', 'SCAN'));
  });

  it('still sends the copies of a file only copied after the build (times reset)', async () => {
    for (const [accept, encoding] of [['br', 'br'], ['gzip', 'gzip']] as const) {
      const r = await get(port, '/assets/copied-abc.js', { 'accept-encoding': accept });
      expect(r.headers['content-encoding'], accept).toBe(encoding);
    }
  });

  it('still compresses when the Range header is one it does not use', async () => {
    for (const range of ['bytes=0-1,5-6', 'items=0-1', 'bytes=9-1']) {
      const r = await get(port, '/assets/app-abc.js', { 'accept-encoding': 'br', range });
      expect(r.status, range).toBe(200);
      expect(r.headers['content-encoding'], range).toBe('br');
      expect(brotliDecompressSync(r.body).toString(), range).toBe(text);
    }
  });

  it('answers 400 to a path that is not valid percent-encoding, and keeps serving', async () => {
    for (const path of ['/%E0%A4%A', '/assets/%', '/%ZZ']) {
      const bad = await get(port, path);
      expect(bad.status, path).toBe(400);
      expect(security(bad.headers), path).toEqual(SECURITY);
    }
    const ok = await get(port, '/assets/app-abc.js');
    expect(ok.status).toBe(200);
    expect(ok.body.toString()).toBe(text);
    expect(server.exitCode).toBeNull();
  });

  it('answers 500 to a request it cannot handle, and keeps serving', async () => {
    // A Host header that is not a host: the URL cannot be built.
    const bad = await get(port, '/assets/app-abc.js', { host: '[bad' });
    expect(bad.status).toBe(500);
    const ok = await get(port, '/assets/app-abc.js');
    expect(ok.status).toBe(200);
    expect(ok.body.toString()).toBe(text);
    expect(server.exitCode).toBeNull();
  });

  it('answers HEAD with the headers only', async () => {
    const r = await get(port, '/assets/app-abc.js', { 'accept-encoding': 'br' }, 'HEAD');
    expect(r.status).toBe(200);
    expect(r.headers['content-encoding']).toBe('br');
    expect(Number(r.headers['content-length'])).toBeGreaterThan(0);
    expect(r.body.length).toBe(0);
  });
});
