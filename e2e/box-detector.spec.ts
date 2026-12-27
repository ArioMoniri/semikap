import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { addModelInReview, addModelSheet, captureSaves, ohifFrame, openShippedExample, savedFile, waitForViewer, type DropFile } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';

/**
 * A box detector in Review on the real chest CT (examples/real/chest_ct.nii.gz,
 * 41 images): add the model and its manifest from local files, Find boxes,
 * one locked rectangle per box on its image in OHIF, and Save boxes writes the
 * JSON the box import reads.
 *
 * The first test uses tests/fixtures/onnx/box_check.onnx, a pipeline check with
 * RF-DETR's outputs and no trained weights (scripts/build_box_check_onnx.py):
 * one box per image, the centre 40 % × 30 %. The second runs a real RF-DETR
 * model and only runs with E2E_RFDETR set to the path of its ONNX file (made
 * with rfdetr's export, see scripts/build_rfdetr_reference.py; weights are
 * Apache-2.0 from Roboflow and never committed).
 */

const file = (path: string, name = path.split('/').pop()!): DropFile => ({ name, base64: readFileSync(path).toString('base64') });
const manifest = (name: string, output: Record<string, unknown>, inputSize: [number, number]): DropFile => ({
  name: 'manifest.json',
  base64: Buffer.from(
    JSON.stringify({
      name,
      version: '1.0.0',
      license: 'Apache-2.0',
      modality: 'CT',
      normalization: { type: 'window', level: 40, width: 400 },
      inference: { type: 'slice', inputSize, resize: 'stretch' },
      output: { type: 'detection', decoder: 'rf-detr', boxFormat: 'cxcywh-normalized', ...output },
    })
  ).toString('base64'),
});

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The model boxes OHIF holds: the image each is on, whether it is locked, its corners in image pixels. */
async function drawnBoxes(frame: Frame) {
  return frame.evaluate(() => {
    const w = window as any;
    const ct = w.cornerstoneTools;
    const cs = w.cornerstone;
    return (ct.annotation.state.getAllAnnotations() as any[])
      .filter((a) => String(a.annotationUID).startsWith('tamias-box-'))
      .map((a) => {
        const p = cs.metaData.get('imagePlaneModule', a.metadata.referencedImageId);
        const toPx = (q: number[]) => {
          const d = [0, 1, 2].map((i) => q[i]! - p.imagePositionPatient[i]);
          const c = d.reduce((s, v, i) => s + v * p.rowCosines[i], 0) / p.columnPixelSpacing + 0.5;
          const r = d.reduce((s, v, i) => s + v * p.columnCosines[i], 0) / p.rowPixelSpacing + 0.5;
          return [c, r];
        };
        return {
          tool: a.metadata.toolName as string,
          locked: !!ct.annotation.locking.isAnnotationLocked(a.annotationUID),
          label: a.data.label as string,
          corners: (a.data.handles.points as number[][]).map(toPx),
        };
      });
  });
}

async function openChestCtWithModel(page: Page, files: DropFile[], modelPath?: string): Promise<Frame> {
  await captureSaves(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openShippedExample(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  if (!modelPath) {
    await addModelInReview(page, files);
    return ohifFrame(page);
  }
  // A model of 100 MB is chosen from disk rather than dropped (a drop copies it through the page as text).
  await page.getByTestId('radiology-run-picker').getByTestId('run-add-model').click();
  const sheet = addModelSheet(page);
  const manifestPath = test.info().outputPath(files[0]!.name);
  writeFileSync(manifestPath, Buffer.from(files[0]!.base64, 'base64'));
  await sheet.getByTestId('model-files').setInputFiles([modelPath, manifestPath]);
  const save = sheet.getByTestId('add-model-save');
  await expect(save).toHaveText(/^(Add to Library|Add anyway)$/, { timeout: 120_000 });
  await save.click();
  await expect(sheet).toBeHidden({ timeout: 60_000 });
  return ohifFrame(page);
}

test.describe('box detector in Review', () => {
  test.setTimeout(240_000);

  test('Find boxes draws one locked box per image and Save boxes writes what the box import reads', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    const frame = await openChestCtWithModel(page, [
      file('tests/fixtures/onnx/box_check.onnx'),
      manifest('Box check', { labels: { 1: 'check' }, scoreThreshold: 0.5, topK: 10 }, [64, 64]),
    ]);
    const run = page.getByTestId('box-run');
    // Long tasks on the page during the run (the viewer's frame runs in it too).
    await page.evaluate(() => {
      const w = window as any;
      w.__boxLongTasks = [];
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__boxLongTasks.push(Math.round(e.duration)))).observe({ type: 'longtask' });
    });
    await run.getByRole('button', { name: 'Find boxes on this series' }).click();
    const [w, h, n] = EXAMPLE_CT.dims;
    await expect(run.getByTestId('box-result')).toContainText(`${n} boxes on ${n} images of ${n}`, { timeout: 120_000 });
    const long = (await page.evaluate(() => (window as any).__boxLongTasks)) as number[];
    console.log(`long tasks during the box run (ms): ${JSON.stringify(long)}`);
    expect(long.filter((d) => d > 100)).toEqual([]);

    const boxes = await drawnBoxes(frame);
    expect(boxes).toHaveLength(n);
    for (const b of boxes) {
      expect(b).toMatchObject({ tool: 'RectangleROI', locked: true });
      expect(b.label).toMatch(/^check 0\.98$/);
      // Corners: the centre 40 % × 30 % of the image, in its pixels (top-left corner origin).
      const xs = b.corners.map((c) => c[0]!);
      const ys = b.corners.map((c) => c[1]!);
      expect(Math.min(...xs)).toBeCloseTo(0.3 * w, 3);
      expect(Math.max(...xs)).toBeCloseTo(0.7 * w, 3);
      expect(Math.min(...ys)).toBeCloseTo(0.35 * h, 3);
      expect(Math.max(...ys)).toBeCloseTo(0.65 * h, 3);
    }

    await run.getByTestId('box-case-id').fill('case-7');
    await run.getByTestId('box-export').click();
    const rows = JSON.parse((await savedFile(page, /^Box-check-boxes\.json$/)).toString('utf8')) as Record<string, unknown>[];
    expect(rows).toHaveLength(n);
    expect(new Set(rows.map((r) => r.z))).toEqual(new Set(Array.from({ length: n }, (_, k) => k)));
    expect(rows[0]).toMatchObject({ caseId: 'case-7', d: 1, label: 'check' });
    expect(rows[0]!.x as number).toBeCloseTo(0.3 * w, 3);
    expect(rows[0]!.w as number).toBeCloseTo(0.4 * w, 3);
    // The file holds no UID.
    expect(JSON.stringify(rows)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);

    // Run again: the boxes of the first run are replaced, not doubled.
    await run.getByRole('button', { name: 'Find boxes on this series' }).click();
    await expect(run.getByTestId('box-result')).toContainText(`${n} boxes`, { timeout: 120_000 });
    await expect.poll(async () => (await drawnBoxes(frame)).length).toBe(n);
    // Patient data stays on the device: nothing left this origin.
    const origin = new URL(page.url()).origin;
    expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
  });

  test('a real RF-DETR model runs on every image of the chest CT', async ({ page }) => {
    test.skip(!process.env.E2E_RFDETR, 'set E2E_RFDETR to the path of an RF-DETR Nano ONNX export to run');
    test.setTimeout(900_000);
    const frame = await openChestCtWithModel(
      page,
      [manifest('RF-DETR Nano', { labels: Object.fromEntries(Array.from({ length: 91 }, (_, i) => [i, `class ${i}`])), scoreThreshold: 0.3, topK: 300 }, [384, 384])],
      process.env.E2E_RFDETR
    );
    const run = page.getByTestId('box-run');
    await run.getByRole('button', { name: 'Find boxes on this series' }).click();
    await expect(run.getByTestId('box-result')).toContainText(/(boxes|box) on \d+ images? of 41|No boxes on 41 images/, { timeout: 600_000 });
    const text = (await run.getByTestId('box-result').textContent()) ?? '';
    const found = Number(/^(\d+) box/.exec(text)?.[1] ?? 0);
    const drawn = await drawnBoxes(frame);
    expect(drawn).toHaveLength(found);
    expect(drawn.every((b) => b.locked)).toBe(true);
  });
});
