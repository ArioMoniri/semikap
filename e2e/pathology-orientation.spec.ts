import { expect, test, type Page } from '@playwright/test';

/**
 * Turn and mirror the slide (#287 PV1). Every layer is drawn through one
 * view transform, so after each turn or mirror:
 *   - the model mask has the same number of pixels on screen, and still
 *     lies over the tissue (the tissue on screen and the mask agree as well
 *     as they did upright);
 *   - the cursor readout at a tissue landmark, found where the turn moved
 *     it, reads the same slide pixel;
 *   - a ruler between two landmarks reads the same length.
 *
 * Real tissue: the example H&E section (CPTAC-COAD, IDC, CC BY 4.0,
 * 2560 x 1024 px, 4 µm/px from its sidecar), with the example model's mask.
 */

test.use({ serviceWorkers: 'block' });

const viewer = (page: Page) => page.getByTestId('pathology-viewer');
const slide = (page: Page) => viewer(page).getByRole('img', { name: 'Slide' });

async function openExample(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByTestId('example-row').getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 µm/px');
}

/** Model-mask pixels on the overlay canvas (green, the example model's colour). */
async function maskPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]');
    if (!c || c.width === 0) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! > 0 && d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!) n++;
    }
    return n;
  });
}

/** Wait until the mask count stops changing between frames. */
async function settled(page: Page): Promise<number> {
  let last = -1;
  await expect
    .poll(
      async () => {
        const now = await maskPixels(page);
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [300] }
    )
    .toBe(true);
  return last;
}

async function readout(page: Page, x: number, y: number): Promise<[number, number]> {
  await page.mouse.move(x, y);
  const status = page.getByRole('status', { name: 'Cursor position' });
  await expect(status).toContainText(/-?\d+, -?\d+ px/);
  const m = /(-?\d+), (-?\d+) px/.exec(await status.innerText())!;
  return [Number(m[1]), Number(m[2])];
}

async function measure(page: Page, from: [number, number], to: [number, number]): Promise<string> {
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 12 });
  await page.mouse.up();
  const reading = page.getByRole('status', { name: 'Distance measurement' });
  await expect(reading).toContainText(/\d/);
  const text = (await reading.innerText()).trim();
  await page.getByRole('button', { name: 'Pan', exact: true }).click();
  return text;
}

type Clip = { x: number; y: number; width: number; height: number };

/**
 * Agreement of the mask with the tissue in a region of the viewer: the
 * tissue is found in a screenshot of the tiles alone (the overlay canvas
 * hidden for the shot), the mask is read from the overlay canvas, and the
 * score is their intersection over union.
 */
async function maskOnTissue(page: Page, clip: Clip, viewerX: number, viewerY: number): Promise<number> {
  await page.evaluate(() => {
    document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]')!.style.visibility =
      'hidden';
  });
  const shot = await page.screenshot({ clip, animations: 'disabled' });
  await page.evaluate(() => {
    document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]')!.style.visibility =
      '';
  });
  return page.evaluate(
    async ({ b64, clip, viewerX, viewerY }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const t = document.createElement('canvas');
      t.width = bmp.width;
      t.height = bmp.height;
      const tctx = t.getContext('2d')!;
      tctx.drawImage(bmp, 0, 0);
      const tissue = tctx.getImageData(0, 0, t.width, t.height).data;
      const o = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]')!;
      const ox = Math.round(clip.x - viewerX);
      const oy = Math.round(clip.y - viewerY);
      const mask = o.getContext('2d')!.getImageData(ox, oy, t.width, t.height).data;
      let both = 0;
      let either = 0;
      for (let i = 0; i < tissue.length; i += 4) {
        // H&E stains red and blue over green; glass and the dark background are grey.
        const r = tissue[i]!;
        const g = tissue[i + 1]!;
        const b = tissue[i + 2]!;
        const isTissue = (r + b) / 2 - g > 25;
        const isMask = mask[i + 3]! > 0 && mask[i + 1]! > mask[i]! && mask[i + 1]! > mask[i + 2]!;
        if (isTissue && isMask) both++;
        if (isTissue || isMask) either++;
      }
      return either ? both / either : 0;
    },
    { b64: shot.toString('base64'), clip, viewerX, viewerY }
  );
}

/** A screen point inside the mask, near the point asked for. */
async function maskPointNear(page: Page, x: number, y: number, viewerX: number, viewerY: number) {
  return page.evaluate(
    ({ x, y, viewerX, viewerY }) => {
      const c = document.querySelector<HTMLCanvasElement>('[data-testid="pathology-overlay-canvas"]')!;
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      const tx = Math.round(x - viewerX);
      const ty = Math.round(y - viewerY);
      let best: [number, number] | null = null;
      let bestD = Infinity;
      for (let py = 0; py < c.height; py += 2) {
        for (let px = 0; px < c.width; px += 2) {
          // Well inside the mask: green here and 6 px around.
          const ok = [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]].every(([dx, dy]) => {
            const i = ((py + dy!) * c.width + (px + dx!)) * 4;
            return d[i + 3]! > 0 && d[i + 1]! > d[i]! && d[i + 1]! > d[i + 2]!;
          });
          if (!ok) continue;
          const dist = Math.hypot(px - tx, py - ty);
          if (dist < bestD) {
            bestD = dist;
            best = [px + viewerX, py + viewerY];
          }
        }
      }
      return best;
    },
    { x, y, viewerX, viewerY }
  );
}

/** Where a screen point goes when the view is mirrored, then turned clockwise, about the centre. */
function moved(p: [number, number], c: [number, number], rotation: number, mirrored: boolean): [number, number] {
  let dx = p[0] - c[0];
  const dy = p[1] - c[1];
  if (mirrored) dx = -dx;
  const turns = (((rotation / 90) % 4) + 4) % 4;
  let v: [number, number] = [dx, dy];
  for (let i = 0; i < turns; i++) v = [-v[1], v[0]];
  return [c[0] + v[0], c[1] + v[1]];
}

test('turn 90°, 180°, 270° and mirror: the mask stays on the tissue; the readout and the ruler agree', async ({
  page,
}) => {
  await openExample(page);
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Run' }).click();
  await page.getByRole('button', { name: 'Run on whole slide' }).click();
  await expect.poll(() => maskPixels(page), { timeout: 60_000 }).toBeGreaterThan(10_000);

  // Zoom out until the whole slide fits the viewer at every quarter turn.
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();

  const box = (await viewer(page).boundingBox())!;
  const centre: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  const away = async () => page.mouse.move(box.x + 2, box.y + 2);
  // The middle of the viewer, clear of the tool bar, the readouts and the navigator.
  const clip: Clip = {
    x: Math.round(box.x + box.width * 0.2),
    y: Math.round(box.y + box.height * 0.18),
    width: Math.round(box.width * 0.6),
    height: Math.round(box.height * 0.62),
  };

  await away();
  const pixels = await settled(page);
  const agreement = await maskOnTissue(page, clip, box.x, box.y);
  // The model marks the tissue that is on screen.
  expect(agreement).toBeGreaterThan(0.6);

  // Two landmarks on tissue, off-centre and not on one line through it, so
  // a turn or a mirror moves them.
  const a = (await maskPointNear(page, centre[0] + 90, centre[1] - 35, box.x, box.y))!;
  const b = (await maskPointNear(page, centre[0] - 110, centre[1] + 25, box.x, box.y))!;
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  const atA = await readout(page, ...a);
  const atB = await readout(page, ...b);

  const steps: Array<{
    name: string;
    act: () => Promise<void>;
    rotation: number;
    mirrored: boolean;
    status: string;
  }> = [
    { name: 'Turn right button', act: () => page.getByRole('button', { name: 'Turn right' }).click(), rotation: 90, mirrored: false, status: 'Turned 90° clockwise' },
    {
      name: '] key',
      act: async () => {
        await slide(page).focus();
        await page.keyboard.press(']');
      },
      rotation: 180,
      mirrored: false,
      status: 'Turned 180°',
    },
    { name: 'Turn right button again', act: () => page.getByRole('button', { name: 'Turn right' }).click(), rotation: 270, mirrored: false, status: 'Turned 90° anticlockwise' },
    {
      name: 'Turn right and Mirror',
      act: async () => {
        await page.getByRole('button', { name: 'Turn right' }).click();
        await page.getByRole('button', { name: 'Mirror' }).click();
      },
      rotation: 0,
      mirrored: true,
      status: 'Mirrored',
    },
    {
      name: '[ key, mirrored',
      act: async () => {
        await slide(page).focus();
        await page.keyboard.press('[');
      },
      rotation: 270,
      mirrored: true,
      status: 'Mirrored, then turned 90° anticlockwise',
    },
    {
      name: 'M key',
      act: async () => {
        await slide(page).focus();
        await page.keyboard.press('m');
      },
      // Mirroring a view turned 270° shows it turned 90°, unmirrored.
      rotation: 90,
      mirrored: false,
      status: 'Turned 90° clockwise',
    },
  ];

  // First pass: the mask and the cursor readout, with no ruler on screen
  // (its line and label would cover part of the mask).
  for (const s of steps) {
    await s.act();
    await expect(page.getByRole('status', { name: 'Slide orientation' }), s.name).toHaveText(s.status);
    await expect(page.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', String(s.mirrored));
    await away();
    const now = await settled(page);
    // Same mask, same size on screen: within 1 % (edge pixels round differently).
    expect(Math.abs(now - pixels) / pixels, `${s.name}: mask pixels ${now} vs ${pixels}`).toBeLessThan(0.01);
    const agree = await maskOnTissue(page, clip, box.x, box.y);
    expect(agree, `${s.name}: mask on tissue`).toBeGreaterThan(agreement - 0.03);
    const a2 = moved(a, centre, s.rotation, s.mirrored);
    const b2 = moved(b, centre, s.rotation, s.mirrored);
    const r2 = await readout(page, ...a2);
    expect(Math.abs(r2[0] - atA[0]), `${s.name}: readout x at the landmark`).toBeLessThanOrEqual(1);
    expect(Math.abs(r2[1] - atA[1]), `${s.name}: readout y at the landmark`).toBeLessThanOrEqual(1);
    const rb = await readout(page, ...b2);
    expect(Math.abs(rb[0] - atB[0]), `${s.name}: second landmark`).toBeLessThanOrEqual(1);
    expect(Math.abs(rb[1] - atB[1]), `${s.name}: second landmark`).toBeLessThanOrEqual(1);
  }

  // Reset turns the slide upright again and keeps the mask.
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByRole('status', { name: 'Slide orientation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await away();
  expect(Math.abs((await settled(page)) - pixels) / pixels).toBeLessThan(0.01);

  // Second pass: a ruler between the two landmarks reads the same length
  // in every orientation, and starts on the same slide pixel.
  const startA = await readout(page, ...a);
  const ruler = await measure(page, a, b);
  expect(ruler).toMatch(/^[\d.]+ (mm|µm)$/);
  for (const s of steps) {
    await s.act();
    await expect(page.getByRole('status', { name: 'Slide orientation' }), s.name).toHaveText(s.status);
    await away();
    await settled(page);
    const a2 = moved(a, centre, s.rotation, s.mirrored);
    const b2 = moved(b, centre, s.rotation, s.mirrored);
    const r2 = await readout(page, ...a2);
    expect(Math.abs(r2[0] - startA[0]), `${s.name}: ruler start`).toBeLessThanOrEqual(1);
    expect(Math.abs(r2[1] - startA[1]), `${s.name}: ruler start`).toBeLessThanOrEqual(1);
    expect(await measure(page, a2, b2), `${s.name}: ruler`).toBe(ruler);
  }
});

/**
 * Non-square pixels (#282): tests/fixtures/pathology/colon_aniso_4x8.tif, a
 * crop of the same real H&E section with every two rows averaged, so a pixel
 * is 4 µm across and 8 µm down. A diagonal ruler is scaled per axis; turned
 * and mirrored with the view, it reads the same length, the one the cursor
 * readout's slide pixels give at 4 × 8 µm.
 */
test('non-square pixels: a ruler reads the same length after a turn and a mirror', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.showOpenFilePicker;
    delete w.showSaveFilePicker;
  });
  await page.goto('/#/review/pathology/open');
  await expect(viewer(page)).toBeVisible();
  const panel = page.getByRole('complementary', { name: 'Pathology panel' });
  await page.getByRole('tablist', { name: 'Pathology steps' }).getByRole('tab', { name: 'Open' }).click();
  await panel.getByRole('radio', { name: 'Local' }).click();
  const chooser = page.waitForEvent('filechooser');
  await panel.getByRole('button', { name: 'Open slide' }).click();
  await (await chooser).setFiles('tests/fixtures/pathology/colon_aniso_4x8.tif');
  await expect(page.getByRole('status', { name: 'Slide metadata' })).toContainText('4.000 × 8.000 µm/px');
  // Small enough to fit at every quarter turn, so a turn is a pure turn about
  // the centre: from a fitted view a turn fits the slide again (UI round 2, 8).
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(viewer(page)).toHaveAttribute('data-view', 'settled');

  const box = (await viewer(page).boundingBox())!;
  const centre: [number, number] = [box.x + box.width / 2, box.y + box.height / 2];
  const a: [number, number] = [centre[0] + 90, centre[1] - 60];
  const b: [number, number] = [centre[0] - 80, centre[1] + 70];
  const pa = await readout(page, ...a);
  const pb = await readout(page, ...b);
  const ruler = await measure(page, a, b);
  const microns = (t: string) => {
    const m = /^([\d.]+) (mm|µm)$/.exec(t)!;
    return Number(m[1]) * (m[2] === 'mm' ? 1000 : 1);
  };
  // Per axis: 4 µm across, 8 µm down, within the readouts' rounding.
  const want = Math.hypot((pb[0] - pa[0]) * 4, (pb[1] - pa[1]) * 8);
  expect(Math.abs(microns(ruler) - want) / want).toBeLessThan(0.005);

  for (const [act, rotation, mirrored] of [
    [() => page.getByRole('button', { name: 'Turn right' }).click(), 90, false],
    [() => page.getByRole('button', { name: 'Mirror' }).click(), 270, true],
  ] as Array<[() => Promise<void>, number, boolean]>) {
    await act();
    await page.mouse.move(box.x + 2, box.y + 2);
    await expect(viewer(page)).toHaveAttribute('data-view', 'settled');
    const a2 = moved(a, centre, rotation, mirrored);
    const b2 = moved(b, centre, rotation, mirrored);
    const qa = await readout(page, ...a2);
    expect(Math.abs(qa[0] - pa[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(qa[1] - pa[1])).toBeLessThanOrEqual(1);
    expect(await measure(page, a2, b2), `turned ${rotation}°${mirrored ? ', mirrored' : ''}`).toBe(ruler);
  }
});
