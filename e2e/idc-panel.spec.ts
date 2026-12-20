import { expect, test, type Locator, type Page } from '@playwright/test';
import { openCtAvm, waitForViewer } from './fixtures/ohif';
import { recordIdc, type IdcRecording } from './fixtures/idc-recording';

/**
 * #154: the public archive panel on the recorded NSCLC-Radiomics search
 * (real IDC answers, fixtures/idc-recording.ts). Rows show the whole patient
 * ID and series description with nothing overlapping, the search survives
 * switching the data source, and the open study names its patient, study
 * and series on screen.
 */

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 300_000 });

let rec: IdcRecording;
test.beforeEach(async ({ page, baseURL }) => {
  rec = await recordIdc(page, baseURL!);
});
test.afterEach(async () => {
  // Every answer the viewer asked for is recorded, so a replay asks for the same.
  await rec.idle();
  expect(rec.refused).toEqual([]);
});

const panel = (page: Page) => page.getByRole('complementary', { name: 'Radiology panel' });

async function searchNsclc(page: Page): Promise<Locator> {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByRole('button', { name: 'List collections' }).click();
  const collection = page.getByLabel('Collection');
  await expect(collection.locator('option[value="nsclc_radiomics"]')).toHaveCount(1, { timeout: 60_000 });
  await collection.selectOption('nsclc_radiomics');
  await page.getByRole('button', { name: /^Search$/ }).click();
  const studies = page.getByRole('list', { name: 'Studies' });
  await expect(studies.getByRole('listitem').first()).toBeVisible({ timeout: 60_000 });
  return studies;
}

/**
 * Text pieces in `root` that are cut (scrolled out of their box) or that
 * overlap another piece; each is described for the failure message.
 */
async function layoutProblems(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const leaves = Array.from(el.querySelectorAll<HTMLElement>('span, button, option, label, input, select')).filter((e) => {
      const own = Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      const r = e.getBoundingClientRect();
      return (own || e.matches('input, select')) && r.width > 0 && r.height > 0;
    });
    const out: string[] = [];
    for (const e of leaves) {
      if (e.matches('select, input')) {
        // A select or field whose text does not fit.
        const text = e instanceof HTMLSelectElement ? (e.selectedOptions[0]?.text ?? '') : ((e as HTMLInputElement).value || (e as HTMLInputElement).placeholder);
        const probe = document.createElement('span');
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${getComputedStyle(e).font}`;
        probe.textContent = text;
        document.body.append(probe);
        const need = probe.getBoundingClientRect().width;
        probe.remove();
        const cs = getComputedStyle(e);
        const room = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        if (need > room + 1) out.push(`cut field: ${text}`);
        continue;
      }
      if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push(`cut: ${e.textContent}`);
    }
    const boxes = leaves.filter((e) => !e.matches('select, input, label')).map((e) => ({ e, r: e.getBoundingClientRect() }));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 1 && h > 1) out.push(`overlap: "${a.e.textContent}" / "${b.e.textContent}"`);
      }
    }
    return out;
  });
}

test('rows show the whole patient ID and series description, with nothing overlapping', async ({ page }) => {
  const studies = await searchNsclc(page);
  // Expand LUNG1-001: its series include RTSTRUCT and long nnU-Net names.
  await studies.getByRole('button', { name: /LUNG1-001/ }).first().click();
  await expect(studies.getByText('3d_fullres-tta_nnU-Net_Segmentation', { exact: true })).toBeVisible({ timeout: 60_000 });

  const separator = page.getByRole('separator', { name: 'Resize radiology panel' });
  for (const width of [1366, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const target of [280, 480]) {
      // The panel is dragged (here: moved with the keys) to the width.
      await separator.focus();
      await page.keyboard.press('Home');
      const now = Number(await separator.getAttribute('aria-valuenow'));
      const steps = Math.round((target - now) / 10);
      for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps > 0 ? 'ArrowRight' : 'ArrowLeft');
      await expect(separator).toHaveAttribute('aria-valuenow', String(now + steps * 10));
      const problems = await layoutProblems(panel(page));
      expect(problems, `at ${width} px, panel ${now + steps * 10} px`).toEqual([]);
    }
  }
  // Every row's patient ID is there in full: on screen, in the tooltip and read out.
  const first = studies.getByRole('button', { expanded: false }).first();
  const id = (await first.locator('span.font-medium').textContent())!;
  expect(id).toMatch(/^LUNG1-\d{3}$/);
  await expect(first).toHaveAttribute('title', new RegExp(`^${id} · NSCLC-Radiomics`));
  await expect(first).toHaveAccessibleName(new RegExp(id));

  // The panel keeps its width after a reload.
  const kept = await separator.getAttribute('aria-valuenow');
  await page.reload();
  await expect(page.getByRole('separator', { name: 'Resize radiology panel' })).toHaveAttribute('aria-valuenow', kept!);
});

test('the search and its results survive switching the data source and the workspace', async ({ page }) => {
  const studies = await searchNsclc(page);
  const rows = await studies.getByRole('listitem').count();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await expect(page.getByLabel('Collection')).toHaveValue('nsclc_radiomics');
  await expect(page.getByRole('list', { name: 'Studies' }).getByRole('listitem')).toHaveCount(rows);
  await page.goto('/#/home');
  await page.goto('/#/review/radiology/open');
  await expect(page.getByLabel('Collection')).toHaveValue('nsclc_radiomics');
  await expect(page.getByRole('list', { name: 'Studies' }).getByRole('listitem')).toHaveCount(rows);
});

test('the open archive study names its patient, study and series on screen', async ({ page }) => {
  const studies = await searchNsclc(page);
  await studies.getByRole('button', { name: /LUNG1-001/ }).first().click();
  const ct = studies.getByRole('listitem').filter({ hasText: /^CT/ }).first();
  await ct.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('status', { name: 'Study' })).toContainText('CT', { timeout: 120_000 });
  // LUNG1-001 records no study or series description.
  const note = page.getByRole('note', { name: 'Patient and study' });
  await expect(note).toHaveAttribute('title', 'Patient LUNG1-001 · Study not in the file · Series not in the file');
  await expect(note.locator('[data-patient-id]')).toHaveText('Patient LUNG1-001');
});

test('a series with a study and series description shows both', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByLabel('Patient ID').fill('ACRIN-FLT-Breast_054');
  await page.getByLabel('Modality').selectOption('CT');
  await page.getByRole('button', { name: /^Search$/ }).click();
  const studies = page.getByRole('list', { name: 'Studies' });
  await studies.getByRole('button', { name: /ACRIN-FLT-Breast_054/ }).first().click();
  const ct = studies.getByRole('listitem').filter({ hasText: /^CT/ }).filter({ hasText: 'PET-CT SERIES' }).first();
  await ct.getByRole('button', { name: 'Open' }).click({ timeout: 60_000 });
  const note = page.getByRole('note', { name: 'Patient and study' });
  await expect(note).toHaveAttribute('title', 'Patient ACRIN-FLT-Breast_054 · Study PET-CT STUDY · Series PET-CT SERIES', {
    timeout: 120_000,
  });
});

test('a search still running when the panel goes away keeps its results', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  // The search answer comes late (it then goes to the recording as usual).
  await page.route('https://api.imaging.datacommons.cancer.gov/**/sql', async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.fallback();
  });
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await page.getByLabel('Patient ID').fill('LUNG1-001');
  await page.getByRole('button', { name: /^Search$/ }).click();
  await page.getByRole('radio', { name: 'Examples' }).click();
  await page.waitForTimeout(4000);
  await page.getByRole('radio', { name: 'Public archive (IDC)' }).click();
  await expect(page.getByRole('list', { name: 'Studies' }).getByRole('button', { name: /LUNG1-001/ })).toHaveCount(1);
});

test('a NIfTI says the patient and study are not in the file', async ({ page }) => {
  await page.goto('/#/radiology');
  await waitForViewer(page);
  await openCtAvm(page);
  const note = page.getByRole('note', { name: 'Patient and study' });
  await expect(note).toHaveAttribute('title', 'Patient ID not in the file · Study and series not in the file');
  await expect(note.locator('[data-patient-id]')).toHaveText('Patient ID not in the file');
});
