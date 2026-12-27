import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test, type Frame, type Page } from '@playwright/test';
import { build } from 'vite';
import * as dcmjsNs from 'dcmjs';
import { readCoco } from '../src/lib/geometry/coco';
import { maskOutline } from '../src/lib/geometry/outline';
import { rleToMask, shapeBox } from '../src/lib/geometry/shapes';
import type { Finding, Mask } from '../src/lib/geometry/types';
import { PRODUCT_STYLES, REFERENCE_STYLE } from '../src/lib/overlays/styles';
import { dropFiles, ohifFrame, openShippedExample, viewportInk, waitForViewer } from './fixtures/ohif';
import { answerQuestions } from './fixtures/ask';

/**
 * Read-only overlays in the radiology viewer (#258, slice V1), on the real
 * chest CT that ships with the app (examples/real/chest_ct.nii.gz, 256 × 196
 * × 41, CC BY 4.0).
 *
 * The findings are G1's COCO fixture of lung outlines on that CT
 * (tests/fixtures/geometry/coco-chest-ct.json, drawn from the image's own
 * HU < −400 air), read with the app's COCO importer. On axial image 18:
 *   reference  a box on each lung (the masks' boxes), on the DICOM instance;
 *   Product 1  a box and the mask on the right-of-screen lung only, so the
 *              reference box on the other lung has no product box: a false
 *              negative of Product 1;
 *   Product 2  the outline polygon of the other lung.
 * The case opens at the instance; both layers are drawn in their styles,
 * the key names "Reference", "Product 1", "Product 2" and never the products'
 * own names, and nothing counts as unsaved work: no measurement, no
 * "Leave site?" on reload.
 *
 * There is no real DX or MG image in the repository, so the 2D case is one
 * slice of the same CT written as a DX instance with no patient geometry
 * (as a radiograph has none): one image, a 1 × 1 stack layout, the overlays
 * on the plain pixel grid.
 *
 * No screen calls showFindings yet (the review queue, Q2, will), so the
 * spec drives the bridge class itself, as bridge-slices.spec.ts does: it is
 * bundled once and made in the page on the app's own viewer iframe.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

test.use({ serviceWorkers: 'block' });
test.setTimeout(300_000);

const SLICE = 18;
const PRODUCT_NAMES = ['Vendor Alpha 2.1', 'Vendor Beta'];
let bridgeBundle = '';

test.beforeAll(async () => {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    publicDir: false,
    build: { write: false, minify: false, lib: { entry: 'src/lib/ohif/bridge.ts', formats: ['iife'], name: '__tamiasBridgeModule' } },
  });
  const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).find((c) => c.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The bridge module did not bundle');
  bridgeBundle = chunk.code;
});

/** Make a bridge on the app's viewer iframe as `window.__bridge`. */
async function attachBridge(page: Page): Promise<void> {
  await page.evaluate(bridgeBundle);
  await page.evaluate(() => {
    const w = window as any;
    const viewer = () => (document.querySelector('iframe[title="OHIF viewer"]') as HTMLIFrameElement | null)?.contentWindow ?? null;
    w.__bridge = new w.__tamiasBridgeModule.OhifBridge(viewer, w.__TAMIAS_OHIF__, location.origin);
  });
}

/** Findings as plain JSON for page.evaluate: polygon rings become number arrays. */
const plain = (fs: readonly Finding[]) =>
  fs.map((f) => (f.shape.kind === 'polygon' ? { ...f, shape: { kind: 'polygon', rings: f.shape.rings.map((r) => [...r]) } } : f));

interface Case {
  reference: Finding[];
  products: Finding[][];
  /** Pixel indices (row-major, on the 256 × 196 image) of the lung the false negative is on. */
  missedLung: number[];
  /** The reference box Product 1 has no box at. */
  missedBox: { x0: number; y0: number; x1: number; y1: number };
}

/** The COCO lung outlines of image 18, read with the app's importer, as the false-negative case. */
async function lungCase(product: (n: number) => string): Promise<{ masks: Finding[]; polygons: Finding[] }> {
  const bytes = readFileSync('tests/fixtures/geometry/coco-chest-ct.json');
  const read = async (p: string) =>
    (
      await readCoco(JSON.parse(bytes.toString()), {
        file: 'Lung outlines',
        pseudonymise: async (kind, raw) => `${kind}-${createHash('sha256').update(raw).digest('hex').slice(0, 12)}`,
        product: p,
        version: '1',
        fileSha256: createHash('sha256').update(bytes).digest('hex'),
      })
    ).findings.map((x) => x.finding);
  const all = await read(product(0));
  const first = JSON.stringify(all[0]!.image);
  const onSlice = all.filter((f) => JSON.stringify(f.image) === first);
  const masks = onSlice.filter((f) => f.shape.kind === 'mask' && f.label === 'lung');
  const polygons = (await read(product(2))).filter((f) => JSON.stringify(f.image) === first && f.shape.kind === 'polygon');
  expect(masks).toHaveLength(2);
  expect(polygons).toHaveLength(1);
  return { masks, polygons };
}

async function buildCase(onInstance: (f: Finding) => Finding): Promise<Case> {
  const { masks, polygons } = await lungCase(() => 'reference');
  const [lungA, lungB] = masks as [Finding, Finding];
  const boxOf = (f: Finding, product: string): Finding => ({ ...f, id: `${f.id}:box`, product, shape: shapeBox(f.shape)! });
  const reference = [boxOf(lungA, 'reference'), boxOf(lungB, 'reference')].map(onInstance);
  const p1 = [boxOf(lungB, PRODUCT_NAMES[0]!), { ...lungB, product: PRODUCT_NAMES[0]! }];
  const p2 = polygons.map((f) => ({ ...f, product: PRODUCT_NAMES[1]! }));
  // The polygon is the outline of lung A: Product 2 found the lung Product 1 missed.
  const m = rleToMask((lungA.shape as Mask).rle);
  const bb = (lungA.shape as Mask).bbox;
  const w = bb.x1 - bb.x0;
  const missedLung: number[] = [];
  m.forEach((v, i) => v && missedLung.push((bb.y0 + Math.floor(i / w)) * 256 + bb.x0 + (i % w)));
  return { reference, products: [p1, p2], missedLung, missedBox: shapeBox(lungA.shape)! };
}

/** The overlay annotations OHIF holds, and the viewer's measurements. */
async function overlaysIn(frame: Frame) {
  return frame.evaluate(() => {
    const w = window as any;
    const ct = w.cornerstoneTools;
    const anns = (ct.annotation.state.getAllAnnotations() as any[]).filter((a) => String(a.annotationUID).startsWith('tamias-overlay-'));
    return {
      overlays: anns.map((a) => ({
        uid: a.annotationUID as string,
        tool: a.metadata.toolName as string,
        layer: /tamias-overlay-[^-]+-(.+)-\d+$/.exec(a.annotationUID)![1]!,
        image: a.metadata.referencedImageId as string,
        locked: !!ct.annotation.locking.isAnnotationLocked(a.annotationUID),
      })),
      measurements: (w.services.measurementService.getMeasurements() as any[]).length,
    };
  });
}

/** Strokes the viewer drew in the active viewport's SVG layer: colour and dash of each mark. */
async function strokes(frame: Frame) {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll('.viewport-element svg.svg-layer [stroke]'))
      .filter((e) => !(e as Element).closest('[data-tamias-overlay-legend]'))
      .map((e) => ({ tag: e.tagName.toLowerCase(), stroke: (e.getAttribute('stroke') ?? '').toUpperCase(), dash: e.getAttribute('stroke-dasharray') ?? '' }))
  );
}

/** Whether the page would ask before leaving now (the same "beforeunload" event the browser sends). */
async function wouldAsk(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
}

/** The key in the viewport: each layer's name and the stroke of its sample line. */
async function legend(frame: Frame) {
  const box = frame.locator('[data-tamias-overlay-legend]');
  await expect(box).toBeVisible();
  return box.locator('[data-layer]').evaluateAll((items) =>
    items.map((i) => {
      const line = i.querySelector('line')!;
      return { name: i.textContent, stroke: line.getAttribute('stroke'), dash: line.getAttribute('stroke-dasharray') ?? '' };
    })
  );
}

const EXPECTED_LEGEND = [
  { name: 'Reference', stroke: REFERENCE_STYLE.color, dash: '' },
  { name: 'Product 1', stroke: PRODUCT_STYLES[0]!.color, dash: PRODUCT_STYLES[0]!.lineDash },
  { name: 'Product 2', stroke: PRODUCT_STYLES[1]!.color, dash: PRODUCT_STYLES[1]!.lineDash },
];

/** Neither the app nor the viewer shows a product's own name. */
async function expectNoProductNames(page: Page, frame: Frame): Promise<void> {
  const text = (await page.locator('body').innerText()) + (await frame.locator('body').innerText());
  for (const n of PRODUCT_NAMES) expect(text).not.toContain(n);
}

async function shot(page: Page, name: string): Promise<void> {
  const out = process.env.E2E_SHOTS;
  const path = out ? `${out}/${name}.png` : test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

test.describe('overlays in the radiology viewer', () => {
  test('a false negative on the chest CT: both layers in their styles, a key, and no unsaved work', async ({ page }) => {
    const leave = { asked: 0 };
    page.on('dialog', (d) => {
      if (d.type() !== 'beforeunload') return void d.accept();
      leave.asked++;
      void d.dismiss();
    });
    await answerQuestions(page);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await openShippedExample(page);
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    await attachBridge(page);
    expect(await wouldAsk(page)).toBe(false);

    // The reference names the DICOM instance of image 18 (as an SR or a v2 file with SOP UIDs would); the products are COCO image files.
    const sop = await frame.evaluate((k) => {
      const w = window as any;
      const s = w.services;
      const uid = s.viewportGridService.getDisplaySetsUIDsForViewport(s.viewportGridService.getActiveViewportId())[0];
      const ids = s.displaySetService.getDisplaySetByUID(uid).imageIds as string[];
      return w.cornerstone.metaData.get('sopCommonModule', ids[k]).sopInstanceUID as string;
    }, SLICE);
    const c = await buildCase((f) => ({ ...f, image: { kind: 'dicom-instance', sopInstanceUid: sop } }));

    const shown = await page.evaluate(
      async ({ reference, products, sop }) => {
        const w = window as any;
        const rings = (fs: any[]) => fs.map((f) => (f.shape.kind === 'polygon' ? { ...f, shape: { kind: 'polygon', rings: f.shape.rings.map((r: number[]) => new Float32Array(r)) } } : f));
        return w.__bridge.showFindings({ reference: rings(reference), products: products.map(rings), at: { sopInstanceUid: sop } });
      },
      { reference: plain(c.reference), products: c.products.map(plain), sop }
    );
    expect(shown).toMatchObject({ slice: SLICE, drawn: { reference: 2, 'product-1': 2, 'product-2': 1 }, notShown: { otherImage: 0, shape: 0 } });
    expect(shown.layers.map((l: { name: string }) => l.name)).toEqual(['Reference', 'Product 1', 'Product 2']);

    // Opened at the instance: the viewport shows image 18.
    await expect
      .poll(() => frame.evaluate(() => {
        const s = (window as any).services;
        return s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId()).getCurrentImageIdIndex();
      }))
      .toBe(SLICE);

    // The marks: locked, on image 18, rectangles and closed outlines per layer.
    const held = await overlaysIn(frame);
    const byLayer = (layer: string) => held.overlays.filter((o) => o.layer === layer);
    expect(byLayer('reference').map((o) => o.tool)).toEqual(['RectangleROI', 'RectangleROI']);
    // Product 1's mask is outlined ring by ring: its outer edge and each hole (vessels in the lung), as maskOutline gives them.
    const rings = maskOutline(c.products[0]![1]!.shape as Mask).length;
    expect(rings).toBeGreaterThan(1);
    expect(byLayer('product-1').map((o) => o.tool)).toEqual(['RectangleROI', ...Array<string>(rings).fill('PlanarFreehandROI')]);
    expect(byLayer('product-2').map((o) => o.tool)).toEqual(['PlanarFreehandROI']);
    expect(held.overlays.every((o) => o.locked)).toBe(true);
    expect(new Set(held.overlays.map((o) => o.image)).size).toBe(1);

    // The false negative: Product 1 has no box where the reference has one.
    const p1Boxes = c.products[0]!.filter((f) => f.shape.kind === 'box2d').map((f) => f.shape as { x0: number; y0: number; x1: number; y1: number });
    const overlap = (a: Case['missedBox'], b: Case['missedBox']) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    expect(p1Boxes.map((b) => overlap(b, c.missedBox))).toEqual([0]);
    // The reference box is on the lung: the displayed image is air (HU < −400) where the lung's pixels are.
    const meanHu = await frame.evaluate(async ({ k, px }) => {
      const w = window as any;
      const s = w.services;
      const uid = s.viewportGridService.getDisplaySetsUIDsForViewport(s.viewportGridService.getActiveViewportId())[0];
      const id = s.displaySetService.getDisplaySetByUID(uid).imageIds[k];
      const im = await w.cornerstone.imageLoader.loadAndCacheImage(id);
      const data = im.getPixelData();
      const slope = im.preScale?.scaled ? 1 : (im.slope ?? 1);
      const icpt = im.preScale?.scaled ? 0 : (im.intercept ?? 0);
      return px.reduce((a: number, i: number) => a + data[i] * slope + icpt, 0) / px.length;
    }, { k: SLICE, px: c.missedLung });
    expect(meanHu).toBeLessThan(-400);

    // Drawn in their styles: reference solid yellow, Product 1 dashed blue, Product 2 dotted vermilion.
    await expect
      .poll(async () => {
        const st = await strokes(frame);
        const of = (color: string, dash: string) => st.filter((s) => s.stroke === color.toUpperCase() && s.dash.replace(/\s/g, '') === dash).length;
        return [of(REFERENCE_STYLE.color, ''), of(PRODUCT_STYLES[0]!.color, PRODUCT_STYLES[0]!.lineDash) > 0, of(PRODUCT_STYLES[1]!.color, PRODUCT_STYLES[1]!.lineDash) > 0];
      })
      .toEqual([2, true, true]);

    // The key, with blind names only.
    expect(await legend(frame)).toEqual(EXPECTED_LEGEND);
    await expectNoProductNames(page, frame);
    await shot(page, 'v1-chest-ct-false-negative');

    // Not unsaved work: no measurement was made of them, and leaving does not ask.
    expect(held.measurements).toBe(0);
    expect(await wouldAsk(page)).toBe(false);

    // A box model's boxes in Review (drawBoxes, RF-DETR) are overlays too.
    const drawn = await page.evaluate(() => (window as any).__bridge.drawBoxes([{ slice: 18, x0: 40, y0: 40, x1: 90, y1: 80, label: 'nodule 0.91' }]));
    expect(drawn).toBe(1);
    expect((await overlaysIn(frame)).measurements).toBe(0);
    expect(await wouldAsk(page)).toBe(false);

    // Scrolling away and back keeps them on their image only.
    await page.evaluate(() => (window as any).__bridge.goToSlice(10));
    await expect.poll(async () => (await strokes(frame)).filter((s) => s.stroke === REFERENCE_STYLE.color.toUpperCase()).length).toBe(0);
    await page.evaluate((k) => (window as any).__bridge.goToSlice(k), SLICE);
    await expect.poll(async () => (await strokes(frame)).filter((s) => s.stroke === REFERENCE_STYLE.color.toUpperCase()).length).toBe(2);

    // A real reload: the browser does not ask "Leave site?", and the page reloads.
    const reloaded = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() });
    await page.evaluate(() => setTimeout(() => window.location.reload(), 0));
    await reloaded;
    expect(leave.asked).toBe(0);

    // Patient data stays on the device.
    const origin = new URL(page.url()).origin;
    expect(requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'))).toEqual([]);
  });

  test('a single 2D image (one CT slice written as DX, no patient geometry): full image in one stack viewport, overlays on its pixels', async ({ page }) => {
    await answerQuestions(page);
    await page.goto('/#/radiology');
    await waitForViewer(page);
    await dropFiles(page.getByTestId('image-dropzone'), [{ name: 'chest_ct_z018_dx.dcm', base64: Buffer.from(dxFromChestCtSlice(SLICE)).toString('base64') }]);
    await expect(page.getByRole('status', { name: 'Study' })).toContainText('256 × 196', { timeout: 120_000 });
    const frame = await ohifFrame(page);
    await expect.poll(() => viewportInk(frame), { timeout: 60_000 }).toBeGreaterThan(2000);
    await attachBridge(page);

    // COCO findings name an image file of 256 × 196: they go on the one image shown.
    const c = await buildCase((f) => f);
    const shown = await page.evaluate(
      async ({ reference, products }) => {
        const w = window as any;
        const rings = (fs: any[]) => fs.map((f) => (f.shape.kind === 'polygon' ? { ...f, shape: { kind: 'polygon', rings: f.shape.rings.map((r: number[]) => new Float32Array(r)) } } : f));
        return w.__bridge.showFindings({ reference: rings(reference), products: products.map(rings) });
      },
      { reference: plain(c.reference), products: c.products.map(plain) }
    );
    expect(shown).toMatchObject({ slice: 0, drawn: { reference: 2, 'product-1': 2, 'product-2': 1 }, notShown: { otherImage: 0, shape: 0 } });

    // The layout is one stack viewport showing the whole image, not a 3D volume layout.
    const layout = await frame.evaluate(() => {
      const s = (window as any).services;
      const grid = s.viewportGridService.getState();
      const vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
      const canvas = vp.canvas as HTMLCanvasElement;
      const id = vp.getCurrentImageId();
      const toWorld = (window as any).cornerstone.utilities.imageToWorldCoords;
      const corners = [vp.worldToCanvas(toWorld(id, [0, 0])), vp.worldToCanvas(toWorld(id, [256, 196]))];
      return {
        rows: grid.layout.numRows,
        cols: grid.layout.numCols,
        type: vp.type,
        modality: (window as any).cornerstone.metaData.get('generalSeriesModule', id)?.modality,
        inside: corners.every(([x, y]: number[]) => x! >= -1 && y! >= -1 && x! <= canvas.clientWidth + 1 && y! <= canvas.clientHeight + 1),
      };
    });
    expect(layout).toEqual({ rows: 1, cols: 1, type: 'stack', modality: 'DX', inside: true });

    const held = await overlaysIn(frame);
    expect(held.overlays).toHaveLength(2 + 1 + maskOutline(c.products[0]![1]!.shape as Mask).length + 1);
    expect(held.measurements).toBe(0);
    await expect
      .poll(async () => (await strokes(frame)).filter((s) => s.stroke === REFERENCE_STYLE.color.toUpperCase() && s.dash === '').length)
      .toBe(2);
    expect(await legend(frame)).toEqual(EXPECTED_LEGEND);
    await expectNoProductNames(page, frame);
    expect(await wouldAsk(page)).toBe(false);
    await shot(page, 'v1-dx-single-image');
  });
});

/**
 * One axial slice of the shipped chest CT as a DX instance (Digital X-Ray
 * For Presentation): its HU + 1024 in 12 bits, a lung window, and no
 * position, orientation or frame of reference, as a radiograph has none.
 */
function dxFromChestCtSlice(k: number): Uint8Array {
  const nii = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));
  const dv = new DataView(nii.buffer, nii.byteOffset, nii.byteLength);
  const [nx, ny] = [dv.getInt16(42, true), dv.getInt16(44, true)];
  expect(dv.getInt16(70, true)).toBe(4); // int16
  const offset = Math.max(352, dv.getFloat32(108, true));
  const px = new Uint16Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) px[i] = Math.min(4095, Math.max(0, dv.getInt16(offset + 2 * (k * nx * ny + i), true) + 1024));
  const dcmjs = ((dcmjsNs as any).data ? dcmjsNs : (dcmjsNs as any).default) as any;
  const uid = (n: number) => `2.25.${BigInt('0x' + createHash('sha256').update(`tamias-e2e-dx-${n}`).digest('hex').slice(0, 30)).toString()}`;
  const sopClass = '1.2.840.10008.5.1.4.1.1.1.1';
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: sopClass,
    MediaStorageSOPInstanceUID: uid(3),
    TransferSyntaxUID: '1.2.840.10008.1.2.1',
    ImplementationClassUID: '2.25.80302813137786398554742050926734630921',
  };
  const dict = new dcmjs.data.DicomDict(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    SOPClassUID: sopClass,
    SOPInstanceUID: uid(3),
    StudyInstanceUID: uid(1),
    SeriesInstanceUID: uid(2),
    Modality: 'DX',
    PatientName: 'Example^ChestCtSlice',
    PatientID: 'TAMIAS-E2E-DX',
    StudyDate: '20200101',
    StudyTime: '000000',
    SeriesNumber: '1',
    InstanceNumber: '1',
    PresentationIntentType: 'FOR PRESENTATION',
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    Rows: ny,
    Columns: nx,
    BitsAllocated: 16,
    BitsStored: 12,
    HighBit: 11,
    PixelRepresentation: 0,
    RescaleIntercept: '-1024',
    RescaleSlope: '1',
    RescaleType: 'HU',
    WindowCenter: '-600',
    WindowWidth: '1500',
    PixelData: [px.buffer],
    _vrMap: { PixelData: 'OW' },
  });
  return new Uint8Array(dict.write());
}
