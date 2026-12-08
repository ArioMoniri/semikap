import { expect, test } from '@playwright/test';

/** #56: out-of-range metrics are refused, never ranked; a percent column gets a one-click fix. */
test('Import results refuses out-of-range metrics and offers to divide a percent column by 100', async ({ page }) => {
  await page.goto('/#/benchmark/import');
  const picker = page.getByLabel('Results file (.csv, .tsv or .xlsx)');

  // The tester's file: Dice in percent on one row, IoU above 1, negative distances.
  await picker.setInputFiles({
    name: 'mixed.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('caseId,model,dice,iou,hd95,assd\nc1,A,87.6,0.8,-3,-1\nc2,A,0.8,1.4,4,1\nc1,B,0.7,0.6,5,2\nc2,B,0.75,0.6,6,2\n'),
  });
  await expect(page.getByText(/Row 2: Dice 87\.6 is outside 0 to 1\./)).toBeVisible();
  await expect(page.getByText(/Row 2: HD95 \(mm\) -3 is negative\./)).toBeVisible();
  await expect(page.getByText(/Nothing was imported\./)).toBeVisible();
  await expect(page.getByRole('button', { name: /look like percentages/ })).toHaveCount(0);

  // A Dice column in percent.
  await picker.setInputFiles({
    name: 'percent.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('caseId,model,dice\nc1,A,87.6\nc2,A,80\nc1,B,70\nc2,B,75\n'),
  });
  const divide = page.getByRole('button', { name: 'These look like percentages — divide Dice by 100' });
  await expect(divide).toBeVisible();
  await divide.click();
  await expect(page.getByText(/Divided the Dice values by 100 \(the file gives them in percent\)\. Imported 4 rows for 2 models/)).toBeVisible();
});
