import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page, type Route } from '@playwright/test';
import type * as Dcmjs from 'dcmjs';

/**
 * A3: a slide streamed from a DICOMweb server. The IDC proxy is answered here
 * from a real slide: the CPTAC-COAD level in tests/fixtures/pathology/
 * dicom-wsi/cptac/level-0.dcm (CC BY 4.0; 4 x 3 JPEG 2000 frames copied byte
 * for byte from the IDC file). Its header becomes the series metadata (DICOM
 * JSON) and each frame a WADO-RS frame answer, as the proxy sends them
 * (multipart/related, transfer-syntax as stored). The test markers in place
 * of the patient's name and ID must not appear on screen.
 */

test.use({ serviceWorkers: 'block' });

const require = createRequire(import.meta.url);
const dcmjs = require('dcmjs') as typeof Dcmjs;

const IDC = 'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb';
const STUDY = '1.2.826.0.1.3680043.8.498.1';
const SERIES = '1.2.826.0.1.3680043.8.498.2';

function slide() {
  const b = readFileSync('tests/fixtures/pathology/dicom-wsi/cptac/level-0.dcm');
  const msg = dcmjs.data.DicomMessage.readFile(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const dict = msg.dict as Record<string, { vr: string; Value?: unknown[] }>;
  const frames = (dict['7FE00010']!.Value as ArrayBuffer[]).map((f) => Buffer.from(f));
  const meta: Record<string, unknown> = {};
  for (const [tag, el] of Object.entries(dict)) {
    if (tag === '7FE00010') continue;
    if (el.vr === 'OB' || el.vr === 'OW') continue; // bulk data (ICC profile) left out, as a server gives a BulkDataURI
    meta[tag] = el;
  }
  meta['0020000D'] = { vr: 'UI', Value: [STUDY] };
  meta['0020000E'] = { vr: 'UI', Value: [SERIES] };
  meta['00020010'] = { vr: 'UI', Value: [msg.meta['00020010']!.Value![0]] };
  const sop = String((dict['00080018']!.Value as string[])[0]);
  return { meta, frames, sop, ts: String(msg.meta['00020010']!.Value![0]) };
}

async function serveIdc(page: Page, requests: string[]) {
  const s = slide();
  await page.route(`${IDC}/**`, async (route: Route) => {
    const url = route.request().url();
    requests.push(url.slice(IDC.length));
    const cors = { 'access-control-allow-origin': '*' };
    if (url.includes(`/studies/${STUDY}/series/${SERIES}/metadata`)) {
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/dicom+json' }, body: JSON.stringify([s.meta]) });
    }
    const m = /\/instances\/([0-9.]+)\/frames\/(\d+)$/.exec(url);
    if (m && m[1] === s.sop) {
      const f = s.frames[Number(m[2]) - 1];
      if (!f) return route.fulfill({ status: 404, headers: cors, body: '' });
      const boundary = 'b1d2e3';
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: image/jp2; transfer-syntax=${s.ts}\r\n\r\n`),
        f,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': `multipart/related; boundary=${boundary}; transfer-syntax=*; type="application/octet-stream"` },
        body,
      });
    }
    if (/\/series\?/.test(url)) {
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/dicom+json' },
        body: JSON.stringify([
          {
            '0020000D': { vr: 'UI', Value: [STUDY] },
            '0020000E': { vr: 'UI', Value: [SERIES] },
            '0008103E': { vr: 'LO', Value: ['HE'] },
            '00080020': { vr: 'DA', Value: ['20140814'] },
            '00100010': { vr: 'PN', Value: [{ Alphabetic: 'SENTINEL^NAME^Q7X' }] },
          },
        ]),
      });
    }
    return route.fulfill({ status: 404, headers: cors, body: '' });
  });
}

test('a slide streamed from the IDC: listed, opened, only the frames in view fetched', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const requests: string[] = [];
  const otherHosts: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && u.hostname !== '127.0.0.1' && u.host !== new URL(IDC).host) otherHosts.push(u.host);
  });
  await serveIdc(page, requests);
  await page.goto('/#/review/pathology/open');
  await page.getByRole('radio', { name: 'DICOMweb' }).click();
  const panel = page.getByTestId('dicomweb-panel');
  await expect(panel.getByLabel('Server')).toHaveValue(IDC);
  // The web build offers no other server; a self-hosted copy lists its own.
  await expect(panel.getByTestId('dicomweb-web-note')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Add a server' })).toHaveCount(0);

  await panel.getByRole('button', { name: 'List slides' }).click();
  const row = panel.getByRole('list', { name: 'Slide series on the server' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('HE · 2014-08-14');
  await expect(page.getByText(/SENTINEL/)).toHaveCount(0);
  await row.getByRole('button', { name: 'Open' }).click();

  const meta = page.getByRole('status', { name: 'Slide metadata' });
  await expect(meta).toContainText('1,024 × 768 px');
  await expect(meta).toContainText('4.002 µm/px');
  await expect(page.getByTestId('pathology-viewer')).toHaveAttribute('data-view-loaded', 'true', { timeout: 30_000 });
  const frames = requests.filter((r) => r.includes('/frames/'));
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.length).toBeLessThanOrEqual(12);
  await expect(page.getByText(/SENTINEL/)).toHaveCount(0);
  expect(otherHosts).toEqual([]);
  expect(errors).toEqual([]);
});
