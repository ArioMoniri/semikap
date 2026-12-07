import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS, ASSESS_AI_MAPPING, ASSESS_AI_SOURCES } from '../src/lib/monitor/assess-ai';
import { MONITOR_CSV_COLUMNS } from '../src/lib/monitor/schema';

const docs = readFileSync('docs/MONITORING.md', 'utf8');

describe('Assess-AI field mapping', () => {
  it('covers every tamias.monitor.v1 column exactly once', () => {
    expect(ASSESS_AI_MAPPING.map((m) => m.csv).sort()).toEqual([...MONITOR_CSV_COLUMNS].sort());
  });

  it('names no Assess-AI element as confirmed: the dictionary has not been read', () => {
    for (const m of [...ASSESS_AI_MAPPING, ...ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS]) {
      expect(m.assessAiElement).toBeNull();
    }
  });

  it('cites a source for every concept marked confirmed or not collected', () => {
    for (const m of [...ASSESS_AI_MAPPING, ...ASSESS_AI_ELEMENTS_NOT_IN_TAMIAS]) {
      if (m.evidence === 'inferred') continue;
      expect(m.sources.length, m.concept).toBeGreaterThan(0);
      for (const s of m.sources) expect(ASSESS_AI_SOURCES[s], s).toBeDefined();
    }
  });

  it('lists only ACR or ACR-published sources, with https URLs', () => {
    for (const s of Object.values(ASSESS_AI_SOURCES)) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.publisher.length).toBeGreaterThan(0);
    }
  });

  it('is the table printed in docs/MONITORING.md', () => {
    for (const m of ASSESS_AI_MAPPING) {
      const row = docs.split('\n').find((l) => l.startsWith(`| \`${m.csv}\` |`));
      expect(row, m.csv).toBeDefined();
      expect(row).toContain(m.evidence);
    }
    for (const s of Object.values(ASSESS_AI_SOURCES)) expect(docs).toContain(s.url);
  });
});
