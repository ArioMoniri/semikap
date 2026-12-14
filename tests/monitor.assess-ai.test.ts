import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ASSESS_AI_DOCUMENTS,
  ASSESS_AI_ELEMENTS,
  ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS,
  ASSESS_AI_MAPPING,
  assessAiElement,
} from '../src/lib/monitor/assess-ai';
import { MONITOR_CSV_COLUMNS } from '../src/lib/monitor/schema';

const docs = readFileSync('docs/MONITORING.md', 'utf8');

describe('Assess-AI field mapping', () => {
  it('covers every tamias.monitor.v2 column exactly once', () => {
    expect(ASSESS_AI_MAPPING.map((x) => x.csv).sort()).toEqual([...MONITOR_CSV_COLUMNS].sort());
  });

  it('names only elements that the data dictionary defines', () => {
    for (const x of ASSESS_AI_MAPPING) {
      if (x.match === 'tamias-only') expect(x.assessAiElement, x.csv).toBeNull();
      else expect(assessAiElement(x.assessAiElement!), `${x.csv} -> ${x.assessAiElement}`).toBeDefined();
    }
  });

  it('fills every required element a site provides, except the report text', () => {
    const filled = new Set(ASSESS_AI_MAPPING.map((x) => x.assessAiElement));
    const requiredFromSite = ASSESS_AI_ELEMENTS.filter((e) => e.requirement === 'required' && e.providedBy !== 'ACR Connect');
    const missing = requiredFromSite.filter((e) => !filled.has(e.element)).map((e) => e.element);
    expect(missing).toEqual([]);
    expect(filled.has('radiologyReport.reportText')).toBe(true); // as a derived label only
  });

  it('gives a reason for every element TAMIAS does not hold', () => {
    const held = new Set(ASSESS_AI_MAPPING.map((x) => x.assessAiElement));
    const notHeld = ASSESS_AI_ELEMENTS.filter((e) => !held.has(e.element)).map((e) => e.element);
    expect(ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS.map((e) => e.element)).toEqual(notHeld);
    for (const e of ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS) expect(e.why.length).toBeGreaterThan(10);
    expect(notHeld).toContain('dicomSeriesIndex.deviceSerialNumber');
  });

  it('has unique element keys', () => {
    const keys = ASSESS_AI_ELEMENTS.map((e) => e.element);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('is the table printed in docs/MONITORING.md, citing each document and version', () => {
    const section8 = docs.slice(docs.indexOf('## 8. '), docs.indexOf('## 9. '));
    const lines = section8.split('\n');
    for (const x of ASSESS_AI_MAPPING) {
      const row = lines.find((l) => l.startsWith(`| \`${x.csv}\` |`));
      expect(row, x.csv).toBeDefined();
      expect(row).toContain(x.assessAiElement ? `\`${x.assessAiElement}\`` : 'none');
      expect(row).toContain(x.match);
    }
    for (const e of ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS) expect(docs, e.element).toContain(`\`${e.element}\``);
    for (const d of Object.values(ASSESS_AI_DOCUMENTS)) {
      expect(docs).toContain(d.title);
      expect(docs).toContain(d.date);
    }
  });
});
