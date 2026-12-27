import { readFileSync } from 'node:fs';
import { expect, test, type Frame } from '@playwright/test';
import { addModelInReview, captureSaves, ohifFrame, openShippedExample, savedFile, waitForViewer, type DropFile } from './fixtures/ohif';
import { EXAMPLE_CT } from './fixtures/example-ct';

/**
 * An instance segmenter (SOLO family) in Review on the real chest CT
 * (examples/real/chest_ct.nii.gz, 41 images): add the model and its manifest
 * from local files, Find instances, one segment per instance in a
 * segmentation of the series in OHIF, and Save boxes writes their boxes.
 *
 * The model is tests/fixtures/onnx/instance_check.onnx, a pipeline check in
 * the post-processed SOLO layout with no trained weights
 * (scripts/build_instance_check_onnx.py): one instance per image, rows
 * 16..47 and columns 24..39 of its 64 × 64 input. The real SOLO, Decoupled
 * SOLO and SOLOv2 models are checked against mmdetection in
 * tests/solo-model.test.ts (E2E_SOLO).
 */

const file = (path: string): DropFile => ({ name: path.split('/').pop()!, base64: readFileSync(path).toString('base64') });
const manifest: DropFile = {
  name: 'manifest.json',
  base64: Buffer.from(
    JSON.stringify({
      name: 'Instance check',
      version: '1.0.0',
      license: 'Apache-2.0',
      modality: 'CT',
      normalization: { type: 'window', level: 40, width: 400 },
      inference: { type: 'slice', inputSize: [64, 64], resize: 'stretch' },
      output: { type: 'instance-segmentation', decoder: 'solov2', export: 'post-processed', labels: { 0: 'check' }, scoreThreshold: 0.5 },
    })
  ).toString('base64'),
};

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The model's segmentation in OHIF: its segments, and how many voxels of each the labelmap holds. */
async function instanceSegmentation(frame: Frame) {
  return frame.evaluate(() => {
    const w = window as any;
    const svc = w.services.segmentationService;
    const seg = svc.getSegmentations().find((s: any) => String(s.label ?? s.config?.label ?? '').includes('Instance check'));
    if (!seg) return null;
    return { segments: Object.values(seg.segments).filter(Boolean).map((s: any) => s.label as string) };
  });
}

test('Find instances makes one segment per instance and Save boxes writes their boxes', async ({ page }) => {
  test.setTimeout(240_000);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await captureSaves(page);
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openShippedExample(page);
  await page.getByRole('tab', { name: 'Run' }).click();
  await addModelInReview(page, [file('tests/fixtures/onnx/instance_check.onnx'), manifest]);
  const frame = await ohifFrame(page);

  const run = page.getByTestId('box-run');
  await page.evaluate(() => {
    const w = window as any;
    w.__longTasks = [];
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__longTasks.push(Math.round(e.duration)))).observe({ type: 'longtask' });
  });
  await run.getByRole('button', { name: 'Find instances on this series' }).click();
  const [w, h, n] = EXAMPLE_CT.dims;
  await expect(run.getByTestId('box-result')).toContainText(`${n} instances on ${n} images of ${n}`, { timeout: 120_000 });
  const long = (await page.evaluate(() => (window as any).__longTasks)) as number[];
  console.log(`long tasks during the instance run (ms): ${JSON.stringify(long)}`);

  await expect.poll(() => instanceSegmentation(frame), { timeout: 30_000 }).not.toBeNull();
  const seg = (await instanceSegmentation(frame))!;
  expect(seg.segments).toHaveLength(n);
  expect(seg.segments[0]).toBe('check 1');

  await run.getByTestId('box-export').click();
  const rows = JSON.parse((await savedFile(page, /^Instance-check-boxes\.json$/)).toString('utf8')) as Record<string, number | string>[];
  expect(rows).toHaveLength(n);
  // Rows 16..47 and columns 24..39 of 64, on the 256 × 196 image: the mask edges where the stretched mask crosses 0.5.
  const r = rows[0]!;
  expect(Math.abs((r.x as number) - (24 / 64) * w)).toBeLessThanOrEqual(1);
  expect(Math.abs((r.x as number) + (r.w as number) - (40 / 64) * w)).toBeLessThanOrEqual(1);
  expect(Math.abs((r.y as number) - (16 / 64) * h)).toBeLessThanOrEqual(1);
  expect(Math.abs((r.y as number) + (r.h as number) - (48 / 64) * h)).toBeLessThanOrEqual(1);
  expect(r).toMatchObject({ label: 'check', d: 1 });

  const origin = new URL(page.url()).origin;
  expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
  // Writing a segmentation into the viewer makes long tasks of its own, as it does for any segmentation run
  // (the example model's run on this CT: 235 and 125 ms). The model run makes none (e2e/box-detector.spec.ts
  // runs the same worker path and checks for zero), so no more than those two are allowed here.
  expect(long.filter((d) => d > 100).length).toBeLessThanOrEqual(2);
});
