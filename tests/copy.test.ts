import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Copy rules (UX spec 9.1.5, 9.1.7, 10.6): helper text is one line (at most
 * 120 characters), and metric headers explain themselves with a Term instead
 * of a bare acronym. Scans every .tsx file under src/.
 *
 * What this lint cannot see, so reviews still have to:
 *  - template literals with `${…}` (their length depends on the values);
 *  - props split over several lines, or set from a variable or a function call;
 *  - helper paragraphs written as JSX children (<p>, <div>, EmptyState bodies),
 *    which are checked one by one below where they were shortened.
 */

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

/** Files exempt from the scan (none today). */
const EXEMPT: RegExp[] = [];

/** Helper-text props with a literal string: description="…", help="…", hint: '…'. */
const HELPER = /\b(description|help|hint)(?:=\{?|:\s*)(["'`])((?:(?!\2).)*)\2/g;
const MAX = 120;

describe('helper text is at most one line', () => {
  const files = walk('src').filter((f) => !EXEMPT.some((re) => re.test(f)));
  for (const file of files) {
    it(file, () => {
      const long: string[] = [];
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const m of line.matchAll(HELPER)) {
            const text = m[3]!;
            if (text.includes('${')) continue;
            if (text.length > MAX)
              long.push(`${i + 1}: ${m[1]} (${text.length} chars): ${text.slice(0, 60)}…`);
          }
        });
      expect(long).toEqual([]);
    });
  }
});

/**
 * The .ts registries hold most of the app's helper text (command, setting and
 * step descriptions, glossary lines). Their strings often start on the line
 * after the key, so these are scanned as whole files.
 */
const REGISTRIES = [
  'src/lib/ui/commands.ts',
  'src/lib/ui/getting-started.ts',
  'src/lib/ui/glossary.ts',
  'src/lib/ui/privacy.ts',
];
const REGISTRY_HELPER =
  /\b(description|help|hint|definition|whenToUse|PRIVACY_NOTE)\s*(?::|=)\s*(["'`])((?:(?!\2)[^\\]|\\.)*)\2/g;

describe('helper text in the .ts registries is at most one line', () => {
  for (const file of REGISTRIES) {
    it(file, () => {
      const src = readFileSync(file, 'utf8');
      const found = [...src.matchAll(REGISTRY_HELPER)];
      expect(found.length, 'the scan finds the registry strings').toBeGreaterThan(0);
      const long = found
        .map((m) => [m[1], m[3]!] as const)
        .filter(([, text]) => !text.includes('${') && text.length > MAX)
        .map(([key, text]) => `${key} (${text.length} chars): ${text.slice(0, 60)}…`);
      expect(long).toEqual([]);
    });
  }
});

describe('visible copy has no internal names (rule 9.1.5)', () => {
  const files = walk('src').filter((f) => !EXEMPT.some((re) => re.test(f)));
  for (const file of files) {
    it(file, () => {
      const hits: string[] = [];
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const code = line.trim();
          if (
            code.startsWith('//') ||
            code.startsWith('*') ||
            code.startsWith('/*') ||
            /console\.\w+\(/.test(code)
          )
            return;
          if (/OPFS[:\s]|to OPFS/.test(code)) hits.push(`${i + 1}: ${code.slice(0, 100)}`);
          if (/\btamias\.trace\.v1 JSON\b/.test(code)) hits.push(`${i + 1}: ${code.slice(0, 100)}`);
        });
      expect(hits).toEqual([]);
    });
  }
});

/** Metric acronyms that must not stand alone in a table header. */
const ACRONYM_HEADER =
  /<(?:Th|th)\b[^>]*>\s*(?:Mean )?(?:Dice|IoU|HD95(?: \(mm\))?|ASSD(?: \(mm\))?|AUROC|Volume diff\. \(mL\)|Sensitivity|Specificity|PPV|NPV|F1|Youden J)\s*<\/(?:Th|th)>/;

describe('metric headers use Term (UX spec 9.1.6)', () => {
  for (const file of [
    'src/components/BenchmarkWorkspace.tsx',
    'src/components/ModelComparePanel.tsx',
    'src/components/ComparisonAnswer.tsx',
    'src/components/BenchmarkBatchPanel.tsx',
    'src/components/BenchmarkAnalysisPanel.tsx',
    'src/components/BenchmarkClassifyPanel.tsx',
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
  for (const file of [
    'src/components/BenchmarkWorkspace.tsx',
    'src/components/BenchmarkAnalysisPanel.tsx',
    'src/components/BenchmarkClassifyPanel.tsx',
  ]) {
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

/** JSX helper paragraphs the scan above cannot see, shortened by hand. */
describe('hand-checked helper paragraphs stay one line', () => {
  it('the trace panel intro', () => {
    const src = readFileSync('src/components/TraceEvalPanel.tsx', 'utf8');
    const intro =
      /<div className="text-muted">\s*(Score [^<{]+)/.exec(src)?.[1]?.replace(/\s+/g, ' ').trim() ??
      '';
    expect(intro).toMatch(/^Score /);
    expect(intro.replace(/&apos;/g, "'").length).toBeLessThanOrEqual(MAX);
  });
});

/**
 * Monitor › Alerts (Phase 3, #91): no technical name on the page without a
 * Term. A line that shows one of these names must also open a <Term> (or be
 * a comment, an import or a Term id); built-in conditions and firing titles
 * are checked in tests/monitor.alert-rules.test.ts.
 */
const MONITOR_ACRONYM = /\b(CUSUM|Page-Hinkley|PSI|KS|MMD|AUC|PCA|NDJSON)\b/;

describe('Monitor › Alerts explains every technical name (UX spec 9.1.6)', () => {
  for (const file of ['src/components/MonitorAlerts.tsx', 'src/components/MonitoringAudit.tsx']) {
    it(file, () => {
      const bare = readFileSync(file, 'utf8')
        .split('\n')
        .map((l, i) => [i + 1, l.trim()] as const)
        .filter(([, l]) => !/^(\/\/|\*|\/\*|import )/.test(l))
        .filter(([, l]) => MONITOR_ACRONYM.test(l.replace(/<Term\b[^>]*>[^<]*<\/Term>/g, '')))
        // A tooltip that names the file format is the one place it goes.
        .filter(([, l]) => !/^title="[^"]*\(NDJSON\)"$/.test(l));
      expect(bare).toEqual([]);
    });
  }
});

describe('Monitor › Inputs explains every technical name (#92)', () => {
  for (const file of ['src/components/monitor/InputMix.tsx', 'src/components/EmbeddingDriftPanel.tsx']) {
    it(file, () => {
      const bare = readFileSync(file, 'utf8')
        .split('\n')
        .map((l, i) => [i + 1, l.trim()] as const)
        .filter(([, l]) => !/^(\/\/|\*|\/\*|import )/.test(l))
        .filter(([, l]) => MONITOR_ACRONYM.test(l.replace(/<Term\b[^>]*>[^<]*<\/Term>/g, '')));
      expect(bare).toEqual([]);
    });
  }

  it('the old caption with CUSUM, KS and PSI is not on Inputs', () => {
    const panel = readFileSync('src/components/MonitoringPanel.tsx', 'utf8');
    const inputsTab = panel.slice(panel.indexOf("{tab === 'inputs' && ("), panel.indexOf("{tab === 'alerts' && ("));
    expect(inputsTab).not.toContain('windowsCaption');
    expect(inputsTab).not.toMatch(MONITOR_ACRONYM);
  });
});

/**
 * Monitor › Agreement (#119): Options, the drift caption and the alarm limit
 * field use the plain names Alerts uses, with CUSUM and Page-Hinkley only in a
 * Term or in brackets after the plain name.
 */
describe('Monitor › Agreement names its sequential checks plainly', () => {
  const panel = readFileSync('src/components/MonitoringPanel.tsx', 'utf8');
  it('no "CUSUM limit" or "Bernoulli CUSUM" on the page', () => {
    expect(panel).not.toMatch(/CUSUM limit|Bernoulli CUSUM|Page-Hinkley/);
  });
  it('the Options summary says "running-total limit"', () => {
    expect(panel).toMatch(/text: `running-total limit \$\{limits\.cusumH\}`/);
  });
});
