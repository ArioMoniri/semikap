import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page, Route } from '@playwright/test';

/**
 * Record-and-replay of the IDC archive (its API and DICOMweb proxy) for the
 * specs that open real public studies.
 *
 * Each IDC request is answered from E2E_IDC_CACHE (CI caches that folder, see
 * .github/workflows/ci.yml). A request not in the folder is sent to IDC once
 * and its answer saved there, so later runs need no network. With
 * E2E_IDC_OFFLINE=1 a missing answer fails the request instead (to check a
 * recording is complete). The data are public, de-identified archive images;
 * they are not kept in this repository because of their size (a CT series
 * is about 70 MB).
 *
 * Every other host is refused, as in the other IDC specs.
 */

const IDC_HOSTS = new Set(['proxy.imaging.datacommons.cancer.gov', 'api.imaging.datacommons.cancer.gov']);

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

/** Headers worth replaying (content type, with its multipart boundary). */
const KEEP = ['content-type'];

interface Recorded {
  status: number;
  headers: Record<string, string>;
}

export interface IdcRecording {
  /** IDC requests answered from the folder. */
  replayed: number;
  /** IDC requests sent to IDC and saved. */
  recorded: number;
  /** Requests to other hosts (refused) and IDC requests missing offline. */
  refused: string[];
  /**
   * Resolves once no IDC request has been on its way for `quietMs`. Await it
   * before a step that would cancel the viewer's loading, and at the end of
   * a test, so every run asks for (and records) the same answers.
   */
  idle(quietMs?: number, timeoutMs?: number): Promise<void>;
}

function idcCacheDir(): string {
  return process.env.E2E_IDC_CACHE ?? join(tmpdir(), 'tamias-e2e-idc');
}

export async function recordIdc(page: Page, baseURL: string): Promise<IdcRecording> {
  const origin = new URL(baseURL).origin;
  const dir = idcCacheDir();
  mkdirSync(dir, { recursive: true });
  const offline = process.env.E2E_IDC_OFFLINE === '1';
  let inFlight = 0;
  let lastAt = Date.now();
  const stats: IdcRecording = {
    replayed: 0,
    recorded: 0,
    refused: [],
    async idle(quietMs = 2000, timeoutMs = 240_000) {
      const t0 = Date.now();
      while (inFlight > 0 || Date.now() - lastAt < quietMs) {
        if (Date.now() - t0 > timeoutMs) throw new Error(`IDC requests still running after ${timeoutMs} ms`);
        await new Promise((r) => setTimeout(r, 200));
      }
    },
  };
  await page.context().route('**/*', async (route) => {
    const req = route.request();
    if (!IDC_HOSTS.has(new URL(req.url()).hostname)) return answer(route);
    inFlight++;
    lastAt = Date.now();
    try {
      return await answer(route);
    } finally {
      inFlight--;
      lastAt = Date.now();
    }
  });
  async function answer(route: Route): Promise<void> {
    const req = route.request();
    const url = new URL(req.url());
    if (!/^https?:$/.test(url.protocol) || url.origin === origin) return route.continue();
    if (!IDC_HOSTS.has(url.hostname)) {
      stats.refused.push(`${url.hostname}${url.pathname}`);
      return route.abort();
    }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    // The Accept header picks the answer (metadata, frames, transfer syntax).
    const key = createHash('sha256')
      .update(`${req.method()} ${req.url()}\n${req.headers()['accept'] ?? ''}\n${req.postData() ?? ''}`)
      .digest('hex');
    const meta = join(dir, `${key}.json`);
    const body = join(dir, `${key}.bin`);
    if (existsSync(meta) && existsSync(body)) {
      stats.replayed++;
      const r = JSON.parse(readFileSync(meta, 'utf8')) as Recorded;
      return route.fulfill({ status: r.status, headers: { ...r.headers, ...CORS }, body: readFileSync(body) });
    }
    if (offline) {
      stats.refused.push(`${url.hostname} (not recorded)`);
      return route.abort();
    }
    let res;
    let bytes: Buffer;
    try {
      res = await route.fetch({ timeout: 120_000 });
      bytes = await res.body();
    } catch {
      // Failed, or the test ended while it was on its way.
      return route.abort().catch(() => undefined);
    }
    const headers = Object.fromEntries(Object.entries(res.headers()).filter(([k]) => KEEP.includes(k.toLowerCase())));
    // Only answers that worked: a quota refusal must not be replayed.
    if (res.status() < 400) {
      writeFileSync(body, bytes);
      writeFileSync(meta, JSON.stringify({ status: res.status(), headers } satisfies Recorded));
      stats.recorded++;
    }
    return route.fulfill({ status: res.status(), headers: { ...headers, ...CORS }, body: bytes }).catch(() => undefined);
  }
  return stats;
}
