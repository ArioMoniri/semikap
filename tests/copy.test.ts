import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Copy rules (UX spec 9.1.5, 9.1.7, 10.6): helper text is one line, and
 * metric headers explain themselves with a Term instead of a bare acronym.
 */

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

/** Files owned by in-flight work elsewhere; their copy is fixed in that work. */
const EXEMPT = [/FoundationPanel\.tsx$/, /FoundationBenchmarkPanel\.tsx$/, /MonitoringPanel\.tsx$/];

/** Helper-text props with a literal string: description="…", help="…", hint: '…'. */
const HELPER = /\b(description|help|hint)(?:=\{?|:\s*)(["'`])((?:(?!\2).)*)\2/g;
const MAX = 120;

describe('helper text is at most one line', () => {
  const files = walk('src/components').filter((f) => !EXEMPT.some((re) => re.test(f)));
  for (const file of files) {
    it(file, () => {
      const long: string[] = [];
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const m of line.matchAll(HELPER)) {
            const text = m[3]!;
            if (text.includes('${')) continue;
            if (text.length > MAX) long.push(`${i + 1}: ${m[1]} (${text.length} chars): ${text.slice(0, 60)}…`);
          }
        });
      expect(long).toEqual([]);
    });
  }
});

describe('visible copy has no internal names (rule 9.1.5)', () => {
  const files = walk('src/components').filter((f) => !EXEMPT.some((re) => re.test(f)));
  for (const file of files) {
    it(file, () => {
      const hits: string[] = [];
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const code = line.trim();
          if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*') || /console\.\w+\(/.test(code)) return;
          if (/OPFS[:\s]|to OPFS/.test(code)) hits.push(`${i + 1}: ${code.slice(0, 100)}`);
          if (/\btamias\.trace\.v1 JSON\b/.test(code)) hits.push(`${i + 1}: ${code.slice(0, 100)}`);
        });
      expect(hits).toEqual([]);
    });
  }
});

/** Metric acronyms that must not stand alone in a table header. */
const ACRONYM_HEADER = /<(?:Th|th)\b[^>]*>\s*(?:Mean )?(?:Dice|IoU|HD95(?: \(mm\))?|ASSD(?: \(mm\))?|AUROC|Volume diff\. \(mL\))\s*<\/(?:Th|th)>/;

describe('metric headers use Term (UX spec 9.1.6)', () => {
  for (const file of [
    'src/components/BenchmarkWorkspace.tsx',
    'src/components/ModelComparePanel.tsx',
    'src/components/BenchmarkBatchPanel.tsx',
    'src/components/BenchmarkAnalysisPanel.tsx',
  ]) {
    it(file, () => {
      const bare = readFileSync(file, 'utf8')
        .split('\n')
        .map((l, i) => [i + 1, l.trim()] as const)
        .filter(([, l]) => ACRONYM_HEADER.test(l));
      expect(bare).toEqual([]);
    });
  }
});

describe('IoU comes last in metric tables (UX spec 5.7)', () => {
  for (const file of ['src/components/BenchmarkWorkspace.tsx', 'src/components/BenchmarkAnalysisPanel.tsx']) {
    it(file, () => {
      const src = readFileSync(file, 'utf8');
      for (const head of src.matchAll(/<THead>([\s\S]*?)<\/THead>/g)) {
        const cells = [...head[1]!.matchAll(/<Th\b[\s\S]*?<\/Th>/g)].map((c) => c[0]);
        const iou = cells.findIndex((c) => /id="iou"/.test(c));
        if (iou >= 0) expect(iou, head[1]).toBe(cells.length - 1);
      }
    });
  }
});
