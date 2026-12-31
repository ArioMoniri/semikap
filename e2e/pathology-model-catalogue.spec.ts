import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page, type Request } from '@playwright/test';

/**
 * The pathology model catalogue (issue #372), on the real example slide
 * (CPTAC-COAD, IDC, CC BY 4.0):
 *
 *  - a permissive model is one click: its licence line shows, Get downloads the
 *    pinned file from huggingface.co (and nothing else), it loads, and a run on
 *    the whole slide draws its tissue map;
 *  - a non-commercial model stays locked until its licence is accepted, and the
 *    acceptance is kept for the profile;
 *  - the Hugging Face token goes to huggingface.co only, as a header, and is
 *    never written to the page's storage.
 *
 * The model file is the real one (CxTissueSeg, Apache 2.0, 14 MB): read from
 * E2E_PATHO_MODELS when set, else downloaded once from huggingface.co at test
 * time and checked against the catalogue's SHA-256, then served to the page at
 * the same URL so the run does not depend on the network twice. Never committed.
 */

test.use({ serviceWorkers: 'block' });

const REV = '14d60366074bbd02a6adace63718cd4bf16da116';
const URL0 = `https://huggingface.co/conflux-xyz/cx-tissue-seg/resolve/${REV}/model.onnx`;
const SHA = '3a30565a64ebcee8fbac11eb794a534283965236d59961d08351329ed6061893';
const TOKEN = 'hf_e2eMadeUpTokenNotReal0123456789';

let model: Buffer | null = null;
/** What huggingface.co sends with a file (it allows the Authorization header cross-origin). */
const CORS = () => ({ 'content-length': String(model!.length), 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' });

const panel = (page: Page) => page.getByRole('complementary', { name: 'Pathology panel' });
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

test.beforeAll(async () => {
  const dir = process.env.E2E_PATHO_MODELS;
  if (dir && existsSync(join(dir, 'cx-tissue-seg.onnx'))) {
    model = readFileSync(join(dir, 'cx-tissue-seg.onnx'));
  } else {
    const cache = join(tmpdir(), 'tamias-e2e-models', 'cx-tissue-seg.onnx');
    if (existsSync(cache)) model = readFileSync(cache);
    else {
      try {
        const res = await fetch(URL0);
        if (res.ok) {
          model = Buffer.from(await res.arrayBuffer());
          mkdirSync(join(tmpdir(), 'tamias-e2e-models'), { recursive: true });
          writeFileSync(cache, model);
        }
      } catch {
        model = null;
      }
    }
  }
  if (model && sha(model) !== SHA) throw new Error('The downloaded model is not the pinned file.');
});

async function openExample(page: Page): Promise<void> {
  await page.goto('/#/review/pathology/open');
  await page.getByRole('region', { name: 'Whole-slide viewer' }).getByRole('button', { name: 'Open the example' }).click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('Tissue mask');
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByRole('button', { name: /Get a model/ }).click();
}

/** Tissue-coloured (green) pixels on the overlay canvas. */
async function greenPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3]! !== 0 && d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!) n++;
    return n;
  });
}

/** Every string the page keeps in localStorage, sessionStorage and IndexedDB key names. */
async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const parts: string[] = [];
    for (const s of [localStorage, sessionStorage]) for (let i = 0; i < s.length; i++) parts.push(s.key(i)!, s.getItem(s.key(i)!) ?? '');
    for (const db of (await indexedDB.databases?.()) ?? []) parts.push(db.name ?? '');
    return parts.join('\n');
  });
}

test('a permissive model is one click: licence shown, pinned file fetched, run draws tissue', async ({ page }) => {
  test.skip(!model, 'huggingface.co could not be reached to fetch the real model');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const hub: Request[] = [];
  page.on('request', (r) => {
    if (/huggingface\.co|hf\.co/.test(new URL(r.url()).host)) hub.push(r);
  });
  await page.route(URL0, (route) => route.fulfill({ status: 200, body: model!, headers: CORS() }));
  await openExample(page);

  const row = panel(page).getByTestId('catalogue-cx-tissue-seg');
  await expect(row).toContainText('40 µm/px · patch 512 × 512');
  await expect(row.getByTestId('catalogue-licence')).toContainText('Apache 2.0');
  await expect(row).toContainText('Read on 2026-12-31 at https://huggingface.co/conflux-xyz/cx-tissue-seg');
  await expect(row.getByTestId('catalogue-accept')).toHaveCount(0);
  await row.getByTestId('catalogue-get').click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('CxTissueSeg tissue detection', { timeout: 30_000 });
  await expect(page.getByTestId('pathology-model-current')).toContainText('40 µm/px · patch 512 × 512');

  // The only request to the hub: the pinned file, without a token or cookies.
  expect(hub.map((r) => r.url())).toEqual([URL0]);
  expect(hub[0]!.headers()['authorization']).toBeUndefined();

  await panel(page).getByRole('button', { name: 'Run on whole slide' }).click();
  await expect.poll(() => greenPixels(page), { timeout: 60_000 }).toBeGreaterThan(1000);

  // Library lists it with the licence it was added under.
  await page.goto('/#/library/models');
  const listed = page.getByRole('main', { name: 'Library' }).getByRole('table', { name: 'Models' }).getByRole('row', { name: /CxTissueSeg tissue detection/ });
  await expect(listed).toContainText('14d6036');
  await expect(listed).toContainText('Apache-2.0');
  expect(errors).toEqual([]);
});

test('a non-commercial model stays locked until its licence is accepted, per profile', async ({ page }) => {
  await openExample(page);
  const row = panel(page).getByTestId('catalogue-uni');
  await expect(row.getByTestId('catalogue-licence')).toContainText('CC BY-NC-ND 4.0');
  await expect(row.getByTestId('catalogue-licence')).toContainText('non-commercial');
  await expect(row.getByTestId('catalogue-licence')).toContainText('gated');
  await expect(row).toContainText('Accept the licence to see how to get this model.');
  await expect(row.getByTestId('catalogue-export')).toHaveCount(0);
  await row.getByTestId('catalogue-accept').check();
  await expect(row.getByTestId('catalogue-export')).toContainText('--preset uni');
  await expect(row.getByTestId('catalogue-export')).toContainText('HF_TOKEN=<your token>');

  await page.reload();
  await panel(page).getByRole('tab', { name: 'Run' }).click();
  await panel(page).getByRole('button', { name: /Get a model/ }).click();
  await expect(panel(page).getByTestId('catalogue-uni').getByTestId('catalogue-accept')).toBeChecked();
  await panel(page).getByTestId('catalogue-uni').getByTestId('catalogue-accept').uncheck();
  await expect(panel(page).getByTestId('catalogue-uni').getByTestId('catalogue-export')).toHaveCount(0);
});

test('the access token goes to huggingface.co only, as a header, and is never stored by the page', async ({ page }) => {
  test.skip(!model, 'huggingface.co could not be reached to fetch the real model');
  const sent: { url: string; auth: string | undefined }[] = [];
  page.on('request', (r) => sent.push({ url: r.url(), auth: r.headers()['authorization'] }));
  await page.route(URL0, (route) => route.fulfill({ status: 200, body: model!, headers: CORS() }));
  await openExample(page);
  const field = panel(page).getByTestId('hf-token');
  await field.getByTestId('hf-token-input').fill(TOKEN);
  await field.getByTestId('hf-token-save').click();
  await expect(field).toContainText('kept in memory for this session');
  await expect(field.getByTestId('hf-token-input')).toHaveValue('');

  await panel(page).getByTestId('catalogue-cx-tissue-seg').getByTestId('catalogue-get').click();
  await expect(page.getByTestId('pathology-model-current')).toContainText('CxTissueSeg', { timeout: 30_000 });

  const withToken = sent.filter((s) => s.auth?.includes(TOKEN));
  expect(withToken.map((s) => s.url)).toEqual([URL0]);
  expect(withToken[0]!.auth).toBe(`Bearer ${TOKEN}`);
  expect(sent.filter((s) => s.url.includes(TOKEN))).toEqual([]);
  expect(await storedText(page)).not.toContain(TOKEN);
  expect(await page.content()).not.toContain(TOKEN);

  await field.getByTestId('hf-token-forget').click();
  await expect(field.getByTestId('hf-token-forget')).toHaveCount(0);
});
