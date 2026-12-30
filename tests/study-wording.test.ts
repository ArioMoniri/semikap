/**
 * Clinical wording of the locked-plan study screens and the code behind them
 * (#258; strict review §6, medical review §2 "Verdict wording that never
 * overstates"): none of the banned words appears, in UI text or comments.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const BANNED = /\b(validated|approved|certified|pre-registered|proves|guarantees|clinical-grade|clinically proven|ready for use|equivalent to a radiologist)\b/gi;

const inDir = (dir: string, ext: string) => readdirSync(dir).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));
const FILES = [
  'src/components/evaluate/StudyImportPage.tsx',
  'src/components/evaluate/StudyPlan.tsx',
  'src/components/evaluate/PlanEditor.tsx',
  'src/components/evaluate/StudyBlock.tsx',
  ...inDir('src/components/evaluate/results', '.tsx'),
  ...inDir('src/lib/plan', '.ts'),
  ...inDir('src/lib/study', '.ts'),
  'src/lib/state/study-store.ts',
  'src/lib/state/study-checks.ts',
  // The review queue over the viewers (#258 Q2).
  'src/lib/state/review-session.ts',
  'src/components/shell/ReviewBar.tsx',
  'src/components/shell/useRadiologyReview.ts',
];

describe('study screens use no banned words', () => {
  for (const f of FILES) {
    it(f, () => {
      const hits = readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => [...line.matchAll(BANNED)].map((m) => `${i + 1}: ${m[0]}`));
      expect(hits).toEqual([]);
    });
  }
});
