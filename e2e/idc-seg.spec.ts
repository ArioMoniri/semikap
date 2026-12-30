import { expect, test, type Frame, type Locator, type Page } from '@playwright/test';
import { ohifFrame, waitForViewer } from './fixtures/ohif';
import { recordIdc, type IdcRecording } from './fixtures/idc-recording';
import { answerQuestions } from './fixtures/ask';

/**
 * #151: a CT of the public archive, then a DICOM-SEG of the same study, then
 * a second one. Real NSCLC-Radiomics data (LUNG1-001), answered from the IDC
 * recording (fixtures/idc-recording.ts), so it runs without the network once
 * recorded.
 */

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 360_000 });

const SEG_EXPERT = 'Segmentation';
const SEG_NNUNET = '3d_fullres-tta_nnU-Net_Segmentation';

let rec: IdcRecording;

test.beforeEach(async ({ page, baseURL }) => {
  rec = await recordIdc(page, baseURL!);
});

test.afterEach(async () => {
  // Every answer the viewer asked for is recorded, so a replay asks for the same.
  await rec.idle();
  expect(rec.refused).toEqual([]);
});

/** Search LUNG1-001 and list its series. */
async function listLung1(page: Page): Promise<Locator> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByLabel('Patient ID').fill('LUNG1-001');
  await page.getByRole('button', { name: /^Search$/ }).click();
  const studies = page.getByRole('list', { name: 'Studies' });
  await studies.getByRole('button', { name: /LUNG1-001/ }).first().click();
  const rows = studies.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Open' }) });
  await expect(rows.first()).toBeVisible({ timeout: 60_000 });
  return rows;
}

/** The series row whose title is exactly `title` (and of `modality`). */
function row(rows: Locator, modality: string, title?: string): Locator {
  let r = rows.filter({ hasText: new RegExp(`^${modality}`) });
  if (title) r = r.filter({ has: rows.page().getByText(title, { exact: true }) });
  return r.first();
}

/** Open a series row and wait until the open has finished (every Open is disabled meanwhile). */
async function open(r: Locator): Promise<void> {
  const button = r.getByRole('button', { name: 'Open' });
  await button.click();
  // The open shows its stage until it ends (it can end before a check sees the button disabled).
  await r.page().waitForTimeout(300);
  await expect(r.page().getByRole('status').filter({ hasText: /^(Starting|Checking|Loading)/ })).toHaveCount(0, { timeout: 240_000 });
  await expect(button).toBeEnabled();
}

/** Segmentation labels OHIF holds (null while OHIF starts). */
async function segmentations(frame: Frame): Promise<string[] | null> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      if (!w.services) return null;
      return (w.services.segmentationService.getSegmentations() as Array<{ label: string }>).map((s) => s.label).sort();
    })
    .catch(() => null);
}

/** Segmentations drawn in the active viewport. */
async function onViewport(frame: Frame): Promise<number> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      return s.segmentationService.getSegmentationRepresentations(s.viewportGridService.getActiveViewportId()).length as number;
    })
    .catch(() => 0);
}

/** What a reader does before adding a segmentation: scroll to slice 40 and set a lung window. */
async function scrollAndWindow(frame: Frame): Promise<void> {
  await frame.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).services;
    const vp = s.cornerstoneViewportService.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    await vp.setImageIdIndex(40);
    vp.setProperties({ voiRange: { lower: -1350, upper: 150 } });
    vp.render();
  });
}

/** Slice index and VOI window of the active viewport. */
async function view(frame: Frame): Promise<{ slice: number; lower: number; upper: number } | null> {
  return frame
    .evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const s = (window as any).services;
      const vp = s?.cornerstoneViewportService?.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
      if (!vp?.getCurrentImageIdIndex) return null;
      const voi = vp.getProperties?.()?.voiRange ?? { lower: NaN, upper: NaN };
      return { slice: vp.getCurrentImageIdIndex(), lower: Math.round(voi.lower), upper: Math.round(voi.upper) };
    })
    .catch(() => null);
}

/** The status bar's problem count: a failed open is listed there. */
const studyErrors = (page: Page) => page.getByRole('contentinfo', { name: 'Status' }).getByRole('button', { name: /problem/ });

test('CT, then a SEG of the same study, then a second SEG: both are shown on the CT, slice and window kept', async ({ page }) => {
  const rows = await listLung1(page);
  let asked = 0;
  page.on('dialog', (d) => {
    asked++;
    void d.accept();
  });
  // The app's own question (Close the open study?, #234) is counted too.
  const questions = await answerQuestions(page);

  await open(row(rows, 'CT'));
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT');
  const frame = await ohifFrame(page);
  await expect.poll(() => view(frame)).not.toBeNull();
  await scrollAndWindow(frame);
  const before = (await view(frame))!;
  expect(before).toEqual({ slice: 40, lower: -1350, upper: 150 });

  await open(row(rows, 'SEG', SEG_EXPERT));
  await expect(studyErrors(page)).toHaveCount(0);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(1);
  const after = (await view(frame))!;
  expect(after).toEqual(before);

  await open(row(rows, 'SEG', SEG_NNUNET));
  await expect(studyErrors(page)).toHaveCount(0);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(2);
  expect(await view(frame)).toEqual(before);
  // Both are drawn on the CT at once.
  expect(await onViewport(frame)).toBe(2);
  // Adding to the open study loses nothing: no "closes it" question.
  expect(asked).toBe(0);
  expect(questions.asked).toEqual([]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('2 segmentations');
});

test('a SEG first, then the CT of the same study: the segmentation stays', async ({ page }) => {
  const rows = await listLung1(page);
  page.on('dialog', (d) => void d.accept());
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  await open(row(rows, 'SEG', SEG_EXPERT));
  await expect(studyErrors(page)).toHaveCount(0);
  const frame = await ohifFrame(page);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(1);
  await open(row(rows, 'CT'));
  await expect(studyErrors(page)).toHaveCount(0);
  expect((await segmentations(frame))?.length).toBe(1);
});

test('a SEG, then a second SEG of the same study: the first stays, nothing is asked', async ({ page }) => {
  const rows = await listLung1(page);
  let asked = 0;
  page.on('dialog', (d) => {
    asked++;
    void d.accept();
  });
  // The app's own question (Close the open study?, #234) is counted too.
  const questions = await answerQuestions(page);
  await open(row(rows, 'SEG', SEG_EXPERT));
  await expect(studyErrors(page)).toHaveCount(0);
  const frame = await ohifFrame(page);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(1);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('+ Segmentation');
  const before = (await view(frame))!;
  await open(row(rows, 'SEG', SEG_NNUNET));
  await expect(studyErrors(page)).toHaveCount(0);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(2);
  expect(await onViewport(frame)).toBe(2);
  expect(await view(frame)).toEqual(before);
  expect(asked).toBe(0);
  expect(questions.asked).toEqual([]);
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('2 segmentations');
});

test('a SEG of a study opened earlier, after another study replaced it, loads (#151 review)', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByLabel('Patient ID').fill('LUNG1-00');
  await page.getByRole('button', { name: /^Search$/ }).click();
  const studies = page.getByRole('list', { name: 'Studies' });
  const seriesOf = async (patient: string) => {
    await studies.getByRole('button', { name: new RegExp(`^${patient}`) }).first().click();
    const rows = studies
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: new RegExp(`^${patient}`) }) })
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: 'Open' }) });
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    return rows;
  };
  const lung1 = await seriesOf('LUNG1-001');
  const lung2 = await seriesOf('LUNG1-002');
  page.on('dialog', (d) => void d.accept());
  // The app's own question (Close the open study?) is answered yes too (#234).
  await answerQuestions(page);
  await open(row(lung1, 'CT'));
  await open(row(lung2, 'CT'));
  // Let LUNG1-002 load whole before it is replaced (same requests on every run).
  await rec.idle();
  await expect(page.getByRole('note', { name: 'Patient and study' })).toHaveAttribute('title', /^Patient LUNG1-002/);
  await open(row(lung1, 'SEG', SEG_EXPERT));
  await expect(studyErrors(page)).toHaveCount(0);
  const frame = await ohifFrame(page);
  await expect.poll(async () => (await segmentations(frame))?.length ?? 0, { timeout: 120_000 }).toBe(1);
});

test('at 1280 px the patient ID of the open study is on screen whole, and the full text is reachable by keyboard (#154 review)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const rows = await listLung1(page);
  await open(row(rows, 'CT'));
  await open(row(rows, 'SEG', SEG_EXPERT));
  const note = page.getByRole('note', { name: 'Patient and study' });
  const id = note.locator('[data-patient-id]');
  await expect(id).toHaveText('Patient LUNG1-001');
  const whole = await id.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const bar = document.querySelector('header')!.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 0.5 && r.width > 0 && r.left >= bar.left && r.right <= bar.right;
  });
  expect(whole).toBe(true);
  // Keyboard: the note takes focus and then shows its whole text.
  await note.focus();
  await expect(note).toBeFocused();
  const full = note.locator('[data-study-full]');
  await expect(full).toBeVisible();
  await expect(full).toHaveText('Patient LUNG1-001 · Study not in the file · Series not in the file');
});
