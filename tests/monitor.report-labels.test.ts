/**
 * Rule-based labels from radiology and pathology reports, NegEx / pyConText
 * style (Chapman et al. 2001; Harkema et al. 2009), with CheXpert-style
 * outcomes: positive, negative, uncertain or not mentioned.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LEXICON, lexiconId, parseLexiconCsv, parseLexiconJson } from '../src/lib/monitor/report-lexicon';
import { EXTRACTOR_VERSION, detectSections, extractLabels, labelFor } from '../src/lib/monitor/report-extract';
import {
  applyLabelsToMonitorRecords,
  labelReports,
  labelsToCsv,
  labelsToJson,
  overrideLabel,
  parseReportsCsv,
} from '../src/lib/monitor/report-labels';
import { MONITOR_SCHEMA, monitorRecordsToCsv, monitorRecordsToNdjson, parseMonitorCsv, parseMonitorNdjson, pseudonymise } from '../src/lib/monitor/schema';

const label = (text: string, finding: string, opts?: Parameters<typeof labelFor>[3]) => labelFor(text, finding, DEFAULT_LEXICON, opts).label;

describe('negation', () => {
  it.each([
    ['No evidence of pneumothorax.', 'no evidence of'],
    ['There is no pneumothorax.', 'no'],
    ['Negative for pneumothorax.', 'negative for'],
    ['Without pneumothorax.', 'without'],
    ['No definite pneumothorax.', 'no'],
    ['Pneumothorax is not seen.', 'is not seen'],
    ['The previously noted pneumothorax has resolved.', 'has resolved'],
    ['Pneumothorax is ruled out.', 'is ruled out'],
  ])('%s → negative', (text, trigger) => {
    const r = labelFor(text, 'pneumothorax');
    expect(r.label).toBe('negative');
    expect(r.evidence!.trigger!.kind).toBe('negation');
    expect(r.evidence!.trigger!.text.toLowerCase()).toBe(trigger);
  });

  it('negates every finding in a list', () => {
    const text = 'No pneumothorax, pleural effusion, focal consolidation or pulmonary edema.';
    for (const f of ['pneumothorax', 'pleural-effusion', 'consolidation', 'edema']) expect(label(text, f)).toBe('negative');
  });

  it('reads structured "finding: none" lines', () => {
    expect(label('Pneumothorax: none.', 'pneumothorax')).toBe('negative');
    expect(label('Pleural effusion: absent.', 'pleural-effusion')).toBe('negative');
    expect(label('Pneumothorax: negative.', 'pneumothorax')).toBe('negative');
    expect(label('Pleural effusion: small, left.', 'pleural-effusion')).toBe('positive');
  });

  it('handles "or" lists, pre-position "resolved" and positive statements', () => {
    expect(label('No pneumothorax or pleural effusion.', 'pleural-effusion')).toBe('negative');
    expect(label('Resolved left pneumothorax.', 'pneumothorax')).toBe('negative');
    expect(label('The effusion has increased.', 'pleural-effusion')).toBe('positive');
    expect(label('Small effusion, no pneumothorax.', 'pleural-effusion')).toBe('positive');
    expect(label('No acute fracture. Old healed rib fracture.', 'fracture')).toBe('negative');
  });

  it('is case-insensitive and keeps offsets into the original text', () => {
    const text = 'Chest: NO EVIDENCE OF PNEUMOTHORAX.';
    const r = labelFor(text, 'pneumothorax');
    expect(r.label).toBe('negative');
    const e = r.evidence!;
    expect(text.slice(e.start, e.end)).toBe('PNEUMOTHORAX');
    expect(text.slice(e.trigger!.start, e.trigger!.end)).toBe('NO EVIDENCE OF');
    expect(text.slice(e.sentenceStart, e.sentenceEnd)).toContain('NO EVIDENCE OF PNEUMOTHORAX');
  });
});

describe('scope', () => {
  it('ends at a conjunction', () => {
    const text = 'No effusion but there is consolidation.';
    expect(label(text, 'pleural-effusion')).toBe('negative');
    expect(label(text, 'consolidation')).toBe('positive');
  });

  it('ends at "however", a semicolon and the end of a sentence', () => {
    expect(label('No consolidation, however a nodule is present.', 'nodule')).toBe('positive');
    expect(label('No pneumothorax; small left pleural effusion.', 'pleural-effusion')).toBe('positive');
    expect(label('No pneumothorax. Consolidation in the right lower lobe.', 'consolidation')).toBe('positive');
  });

  it('ends where a trigger of another kind starts', () => {
    const text = 'No pneumothorax, possible small effusion.';
    expect(label(text, 'pneumothorax')).toBe('negative');
    expect(label(text, 'pleural-effusion')).toBe('uncertain');
    expect(label('Possible atelectasis, no effusion.', 'atelectasis')).toBe('uncertain');
    expect(label('Possible atelectasis, no effusion.', 'pleural-effusion')).toBe('negative');
  });

  it('runs backwards from a trailing trigger only to the previous terminator', () => {
    const text = 'Consolidation is present but pneumothorax is not seen.';
    expect(label(text, 'consolidation')).toBe('positive');
    expect(label(text, 'pneumothorax')).toBe('negative');
  });

  it('ends at a comma that starts a new clause', () => {
    expect(label('No fracture, large right pneumothorax.', 'pneumothorax')).toBe('positive');
    expect(label('No fracture, large right pneumothorax.', 'fracture')).toBe('negative');
    const text = 'No acute fracture is identified, the chest shows a large pneumothorax.';
    expect(label(text, 'pneumothorax')).toBe('positive');
    expect(label(text, 'fracture')).toBe('negative');
    expect(label('No pneumothorax, mild cardiomegaly.', 'cardiomegaly')).toBe('positive');
  });

  it('does not run backwards through a comma before the trigger', () => {
    expect(label('Small effusion, not present on prior.', 'pleural-effusion')).toBe('positive');
    expect(label('Effusion, the pneumothorax is not seen.', 'pleural-effusion')).toBe('positive');
    expect(label('Effusion, the pneumothorax is not seen.', 'pneumothorax')).toBe('negative');
  });

  it('is limited to a window of words (NegEx)', () => {
    const text = 'No acute fracture is identified and the right lung shows a large pneumothorax.';
    expect(label(text, 'fracture')).toBe('negative');
    expect(label(text, 'pneumothorax')).toBe('positive');
    expect(label('No radiographic evidence of acute displaced rib fracture.', 'fracture')).toBe('negative');
    const backward = 'Pneumothorax persists at the right apex with the drain in place and effusion is not seen.';
    expect(label(backward, 'pneumothorax')).toBe('positive');
    expect(label(backward, 'pleural-effusion')).toBe('negative');
  });

  it('keeps negated lists in scope, and ends at a positive item', () => {
    const text = 'No pneumothorax, effusion or consolidation.';
    for (const f of ['pneumothorax', 'pleural-effusion', 'consolidation']) expect(label(text, f)).toBe('negative');
    expect(label('No pneumothorax or effusion.', 'pneumothorax')).toBe('negative');
    expect(label('No pneumothorax or effusion.', 'pleural-effusion')).toBe('negative');
    expect(label('No pneumothorax or large effusion.', 'pleural-effusion')).toBe('negative');
    expect(label('No pneumothorax, large effusion.', 'pneumothorax')).toBe('negative');
    expect(label('No pneumothorax, large effusion.', 'pleural-effusion')).toBe('positive');
    expect(label('Pneumothorax, effusion and consolidation are not seen.', 'pneumothorax')).toBe('negative');
  });
});

describe('uncertainty', () => {
  it.each([
    ['Cannot exclude pneumothorax.', 'pneumothorax'],
    ['Pneumothorax cannot be excluded.', 'pneumothorax'],
    ['A small pneumothorax cannot be ruled out.', 'pneumothorax'],
    ['Pulmonary embolism is not ruled out.', 'pulmonary-embolism'],
    ['Possible consolidation.', 'consolidation'],
    ['Findings may represent atelectasis.', 'atelectasis'],
    ['Suspicious for a mass.', 'mass'],
    ['Opacity, likely atelectasis.', 'atelectasis'],
    ['Questionable nondisplaced rib fracture.', 'fracture'],
  ])('%s → uncertain', (text, finding) => {
    const r = labelFor(text, finding);
    expect(r.label).toBe('uncertain');
    expect(r.evidence!.trigger!.kind).toBe('uncertainty');
  });

  it('reads "May" before a day or a year as the month', () => {
    expect(label('Compared with CT from May 2024, new pneumothorax.', 'pneumothorax')).toBe('positive');
    expect(label('Pneumothorax, unchanged since May 3, 2025.', 'pneumothorax')).toBe('positive');
    expect(label('Effusion, smaller than in May.', 'pleural-effusion')).toBe('positive');
    expect(label('This may represent a small pneumothorax.', 'pneumothorax')).toBe('uncertain');
    expect(label('MAY REPRESENT PNEUMOTHORAX.', 'pneumothorax')).toBe('uncertain');
  });
});

describe('historical findings', () => {
  it('marks prior findings as historical, uncertain by default', () => {
    const r = labelFor('Prior rib fracture.', 'fracture');
    expect(r.label).toBe('uncertain');
    expect(r.evidence!.historical).toBe(true);
    expect(r.evidence!.trigger!.kind).toBe('historical');
    expect(label('History of pulmonary embolism.', 'pulmonary-embolism')).toBe('uncertain');
    expect(label('Old healed fracture of the left clavicle.', 'fracture')).toBe('uncertain');
  });

  it('can map historical findings to another label', () => {
    expect(label('Prior rib fracture.', 'fracture', { historicalAs: 'negative' })).toBe('negative');
    expect(label('Prior rib fracture.', 'fracture', { historicalAs: 'positive' })).toBe('positive');
  });

  it('lets a current statement win over a historical one', () => {
    expect(label('History of pulmonary embolism. No acute pulmonary embolism.', 'pulmonary-embolism')).toBe('negative');
    expect(label('Prior fracture. New fracture of the left radius.', 'fracture')).toBe('positive');
    expect(label('No evidence of prior fracture.', 'fracture')).toBe('negative');
  });
});

describe('pseudo-negation', () => {
  it('"not only" does not negate', () => {
    const text = 'There is not only consolidation but also a pleural effusion.';
    expect(label(text, 'consolidation')).toBe('positive');
    expect(label(text, 'pleural-effusion')).toBe('positive');
  });

  it.each([
    ['No increase in the left pleural effusion.', 'pleural-effusion'],
    ['No change in the right lower lobe consolidation.', 'consolidation'],
    ['No significant change in the pulmonary nodule.', 'nodule'],
    ['No interval change in cardiomegaly.', 'cardiomegaly'],
  ])('%s → positive and stable', (text, finding) => {
    const r = labelFor(text, finding);
    expect(r.label).toBe('positive');
    expect(r.evidence!.stable).toBe(true);
    expect(r.evidence!.trigger).toBeUndefined();
  });

  it('a plain "no new" still negates', () => {
    expect(label('No new pneumothorax.', 'pneumothorax')).toBe('negative');
  });
});

describe('sections', () => {
  it('detects headers at line starts and inline upper-case headers', () => {
    const s = detectSections('INDICATION: Rule out pneumothorax.\nFindings: Lungs clear. IMPRESSION: Normal.');
    expect(s.map((x) => [x.kind, x.name])).toEqual([
      ['ignored', 'INDICATION'],
      ['findings', 'Findings'],
      ['impression', 'IMPRESSION'],
    ]);
  });

  it('prefers the impression over the findings', () => {
    const r = labelFor('FINDINGS: Small left pleural effusion.\nIMPRESSION: No pleural effusion.', 'pleural-effusion');
    expect(r.label).toBe('negative');
    expect(r.evidence!.section).toBe('impression');
    expect(r.mentions).toHaveLength(2);
    expect(label('FINDINGS: Left effusion. IMPRESSION: No effusion.', 'pleural-effusion')).toBe('negative');
  });

  it('falls back to the findings when the impression is silent', () => {
    const r = labelFor('FINDINGS: Right lower lobe consolidation.\nIMPRESSION: Pneumonia.', 'consolidation');
    expect(r.label).toBe('positive');
    expect(r.evidence!.section).toBe('findings');
  });

  it('ignores indication, history, comparison and technique', () => {
    expect(label('INDICATION: Rule out pneumothorax.\nFINDINGS: The lungs are clear.', 'pneumothorax')).toBe('not-mentioned');
    expect(label('CLINICAL HISTORY: prior fracture.\nIMPRESSION: Normal study.', 'fracture')).toBe('not-mentioned');
  });

  it('uses the whole text when there are no headers', () => {
    expect(label('Large right pneumothorax with mediastinal shift.', 'pneumothorax')).toBe('positive');
  });

  it('within a section a positive mention wins (CheXpert aggregation)', () => {
    expect(label('Small apical pneumothorax. No pneumothorax on the left.', 'pneumothorax')).toBe('positive');
    expect(label('Possible pneumothorax. No pneumothorax on the left.', 'pneumothorax')).toBe('uncertain');
  });
});

describe('lexicon matching', () => {
  it('matches synonyms, abbreviations and plurals on word boundaries', () => {
    expect(label('Small left PTX.', 'pneumothorax')).toBe('positive');
    expect(label('Bilateral pneumothoraces.', 'pneumothorax')).toBe('positive');
    expect(label('Two pulmonary masses.', 'mass')).toBe('positive');
    expect(label('Multiple rib fractures.', 'fracture')).toBe('positive');
    expect(label('Massive subarachnoid hemorrhage.', 'mass')).toBe('not-mentioned');
    expect(label('Massive subarachnoid hemorrhage.', 'hemorrhage')).toBe('positive');
    expect(label('Acute PE in the right lower lobe artery.', 'pulmonary-embolism')).toBe('positive');
  });

  it('honours exclusions', () => {
    expect(label('Mass effect on the lateral ventricle.', 'mass')).toBe('not-mentioned');
    expect(label('Small pericardial effusion.', 'pleural-effusion')).toBe('not-mentioned');
  });

  it('labels pathology terms', () => {
    expect(label('Invasive ductal carcinoma, grade 2.', 'carcinoma')).toBe('positive');
    expect(label('Negative for malignancy.', 'carcinoma')).toBe('negative');
    expect(label('No lymphovascular invasion identified.', 'lymphovascular-invasion')).toBe('negative');
    expect(label('Atypical cells, suspicious for carcinoma.', 'carcinoma')).toBe('uncertain');
  });

  it('reports not mentioned for every finding of a normal report', () => {
    const r = extractLabels('Normal chest radiograph.');
    expect(r.findings.length).toBe(DEFAULT_LEXICON.findings.length);
    expect(r.findings.every((f) => f.label === 'not-mentioned' && f.evidence === null)).toBe(true);
  });

  it('ships the common findings', () => {
    const ids = DEFAULT_LEXICON.findings.map((f) => f.id);
    for (const id of [
      'pneumothorax',
      'pleural-effusion',
      'consolidation',
      'nodule',
      'fracture',
      'hemorrhage',
      'pulmonary-embolism',
      'cardiomegaly',
      'edema',
      'atelectasis',
      'mass',
    ]) {
      expect(ids).toContain(id);
    }
  });
});

describe('lexicon import', () => {
  it('extends the default lexicon from JSON', () => {
    const lex = parseLexiconJson(
      JSON.stringify({
        schema: 'tamias.report-lexicon.v1',
        name: 'site',
        version: '2',
        findings: [
          { id: 'pneumonia', label: 'Pneumonia', synonyms: ['pneumonia', 'bronchopneumonia'] },
          { id: 'pneumothorax', synonyms: ['collapsed lung'] },
        ],
        triggers: { negation: { post: ['not appreciated'] } },
      }),
    );
    expect(lex.findings.length).toBe(DEFAULT_LEXICON.findings.length + 1);
    expect(labelFor('Right basal bronchopneumonia.', 'pneumonia', lex).label).toBe('positive');
    expect(labelFor('Collapsed lung on the right.', 'pneumothorax', lex).label).toBe('positive');
    expect(labelFor('Pneumonia is not appreciated.', 'pneumonia', lex).label).toBe('negative');
    expect(lexiconId(lex)).toMatch(/^site@2#[0-9a-f]{8}$/);
    expect(lexiconId(lex)).not.toBe(lexiconId(DEFAULT_LEXICON));
  });

  it('replaces the findings when asked', () => {
    const lex = parseLexiconJson(JSON.stringify({ mode: 'replace', findings: [{ id: 'pneumonia', synonyms: ['pneumonia'] }] }));
    expect(lex.findings.map((f) => f.id)).toEqual(['pneumonia']);
    expect(lex.negation.pre).toEqual(DEFAULT_LEXICON.negation.pre);
  });

  it('rejects malformed JSON lexicons with the path', () => {
    expect(() => parseLexiconJson('{"findings": [{"synonyms": ["x"]}]}')).toThrow(/findings\[0\]\.id/);
    expect(() => parseLexiconJson('{"findings": [{"id": "x", "synonyms": []}]}')).toThrow(/findings\[0\]\.synonyms/);
    expect(() => parseLexiconJson('{"findings": "x"}')).toThrow(/findings/);
    expect(() => parseLexiconJson('{"triggers": {"negation": {"pre": "no"}}}')).toThrow(/triggers\.negation\.pre/);
    expect(() => parseLexiconJson('not json')).toThrow(/JSON/);
  });

  it('reads a CSV of findings and synonyms', () => {
    const lex = parseLexiconCsv('finding,synonym,label\npneumonia,pneumonia,Pneumonia\npneumonia,bronchopneumonia,\n');
    const f = lex.findings.find((x) => x.id === 'pneumonia')!;
    expect(f.label).toBe('Pneumonia');
    expect(f.synonyms).toEqual(['pneumonia', 'bronchopneumonia']);
    expect(lex.findings.length).toBe(DEFAULT_LEXICON.findings.length + 1);
  });

  it('reads triggers and exclusions from a CSV with a kind column', () => {
    const lex = parseLexiconCsv(
      'kind,term,finding\nfinding,pneumonia,pneumonia\nnegation-post,not appreciated,\nexclusion,pneumonia vaccine,pneumonia\nuncertainty-pre,differential includes,\n',
    );
    expect(labelFor('Pneumonia is not appreciated.', 'pneumonia', lex).label).toBe('negative');
    expect(labelFor('Pneumonia vaccine given.', 'pneumonia', lex).label).toBe('not-mentioned');
    expect(labelFor('Differential includes pneumonia.', 'pneumonia', lex).label).toBe('uncertain');
  });

  it('can replace the default findings from CSV', () => {
    const lex = parseLexiconCsv('finding,synonym\npneumonia,pneumonia\n', DEFAULT_LEXICON, { replace: true });
    expect(lex.findings.map((f) => f.id)).toEqual(['pneumonia']);
  });

  it('rejects malformed CSV lexicons with the line', () => {
    expect(() => parseLexiconCsv('a,b\nx,y\n')).toThrow(/finding/);
    expect(() => parseLexiconCsv('kind,term,finding\nnegation-sideways,no,\n')).toThrow(/line 2.*kind/);
    expect(() => parseLexiconCsv('kind,term,finding\nfinding,,x\n')).toThrow(/line 2/);
  });
});

describe('reports file', () => {
  it('reads an id and a report column, with multi-line quoted reports', () => {
    const r = parseReportsCsv('exam_id,report_text\nA1,"FINDINGS: Small effusion.\nIMPRESSION: No pneumothorax."\nA2,Normal.\n');
    expect(r.errors).toEqual([]);
    expect(r.reports.map((x) => x.id)).toEqual(['A1', 'A2']);
    expect(r.reports[0]!.text).toContain('\nIMPRESSION');
  });

  it('reports missing columns, duplicate ids and empty reports', () => {
    expect(parseReportsCsv('id,notes\n1,x\n').errors[0]!.message).toMatch(/report column/);
    const r = parseReportsCsv('id,report\n1,a\n1,b\n2,\n');
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(r.errors[0]!.message).toMatch(/twice/);
    expect(r.errors[1]!.message).toMatch(/empty/);
  });
});

describe('labels, overrides and exports', () => {
  const reports = [
    { id: 'r1', text: 'IMPRESSION: No evidence of pneumothorax. Small left pleural effusion.' },
    { id: 'r2', text: 'IMPRESSION: Cannot exclude pneumothorax.' },
  ];

  it('gives one extracted row per report and finding', () => {
    const rows = labelReports(reports, DEFAULT_LEXICON);
    expect(rows.length).toBe(2 * DEFAULT_LEXICON.findings.length);
    const r1 = rows.find((r) => r.reportId === 'r1' && r.findingId === 'pneumothorax')!;
    expect(r1).toMatchObject({ label: 'negative', extracted: 'negative', provenance: 'extracted' });
  });

  it('marks overrides as confirmed and keeps the extracted label', () => {
    const rows = overrideLabel(labelReports(reports, DEFAULT_LEXICON), 'r2', 'pneumothorax', 'positive');
    const r2 = rows.find((r) => r.reportId === 'r2' && r.findingId === 'pneumothorax')!;
    expect(r2).toMatchObject({ label: 'positive', extracted: 'uncertain', provenance: 'confirmed' });
    // Confirming without a change also counts as confirmed.
    const same = overrideLabel(rows, 'r1', 'pneumothorax', 'negative');
    expect(same.find((r) => r.reportId === 'r1' && r.findingId === 'pneumothorax')!.provenance).toBe('confirmed');
  });

  it('exports provenance, triggers and spans but no report text', () => {
    const rows = overrideLabel(labelReports(reports, DEFAULT_LEXICON), 'r2', 'pneumothorax', 'positive');
    const csv = labelsToCsv(rows, DEFAULT_LEXICON);
    const [header, ...lines] = csv.trim().split('\n');
    expect(header).toBe(
      'report_id,finding,label,provenance,extracted_label,section,finding_text,finding_start,finding_end,trigger,trigger_kind,trigger_start,trigger_end,historical,stable,extractor_version',
    );
    expect(lines.find((l) => l.startsWith('r1,pneumothorax,'))).toMatch(/^r1,pneumothorax,negative,extracted,negative,impression,pneumothorax,\d+,\d+,No evidence of,negation,/);
    expect(lines.find((l) => l.startsWith('r2,pneumothorax,'))).toMatch(/^r2,pneumothorax,positive,confirmed,uncertain,/);
    expect(csv).not.toContain('Small left pleural effusion');
    const json = JSON.parse(labelsToJson(rows, DEFAULT_LEXICON, '2026-12-07T00:00:00Z'));
    expect(json.schema).toBe('tamias.report-labels.v1');
    expect(json.extractorVersion).toBe(EXTRACTOR_VERSION);
    expect(json.lexicon).toBe(lexiconId(DEFAULT_LEXICON));
    expect(json.labels.find((l: { reportId: string; findingId: string }) => l.reportId === 'r2' && l.findingId === 'pneumothorax').provenance).toBe('confirmed');
    expect(JSON.stringify(json)).not.toContain('Small left pleural effusion');
  });
});

describe('labels as the monitoring reference', () => {
  const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8')).records.slice(0, 4);
  const ids = sample.map((r) => r.accessionNumber);

  it('replaces the read of matching exams and records provenance', async () => {
    const reports = [
      { id: ids[0]!, text: 'IMPRESSION: Acute subdural hemorrhage.' },
      { id: ids[1]!, text: 'IMPRESSION: No intracranial hemorrhage.' },
      { id: ids[2]!, text: 'IMPRESSION: Normal head CT.' },
      { id: 'unknown-exam', text: 'IMPRESSION: Hemorrhage.' },
    ];
    let rows = labelReports(reports, DEFAULT_LEXICON);
    rows = overrideLabel(rows, ids[1]!, 'hemorrhage', 'uncertain');
    const out = await applyLabelsToMonitorRecords(sample, rows, {
      findingId: 'hemorrhage',
      extractorVersion: `${EXTRACTOR_VERSION} ${lexiconId(DEFAULT_LEXICON)}`,
      labelDateTime: '2026-12-07T00:00:00Z',
    });
    expect(out.matched).toBe(3);
    expect(out.unmatched).toEqual(['unknown-exam']);
    expect(out.records[0]!.read).toEqual({
      result: 'positive',
      source: 'report-rules',
      extractorVersion: `${EXTRACTOR_VERSION} ${lexiconId(DEFAULT_LEXICON)}`,
      labelDateTime: '2026-12-07T00:00:00Z',
    });
    expect(out.records[1]!.read).toMatchObject({ result: 'uncertain', source: 'manual' });
    // Not mentioned counts as negative by default.
    expect(out.records[2]!.read!.result).toBe('negative');
    expect(out.records[3]).toBe(sample[3]);
    // The provenance survives the CSV export.
    expect(monitorRecordsToCsv(out.records)).toContain('manual');
    const skipped = await applyLabelsToMonitorRecords(sample, rows, {
      findingId: 'hemorrhage',
      notMentionedAs: 'skip',
      extractorVersion: EXTRACTOR_VERSION,
      labelDateTime: '2026-12-07T00:00:00Z',
    });
    expect(skipped.records[2]).toBe(sample[2]);
    expect(skipped.skipped).toBe(1);
  });

  it('matches tamias.monitor.v2 records by accessionNumber and round-trips the read', async () => {
    expect(sample.every((r) => r.schema === MONITOR_SCHEMA)).toBe(true);
    const rows = labelReports([{ id: ids[0]!, text: 'IMPRESSION: No intracranial hemorrhage.' }], DEFAULT_LEXICON);
    const out = await applyLabelsToMonitorRecords(sample, rows, {
      findingId: 'hemorrhage',
      extractorVersion: EXTRACTOR_VERSION,
      labelDateTime: '2026-12-07T00:00:00Z',
    });
    expect(out.matched).toBe(1);
    const changed = out.records[0]!;
    // Only the read changes; the v2 fields stay as they were.
    expect({ ...changed, read: undefined }).toEqual({ ...sample[0]!, read: undefined });
    expect(changed.accessionNumber).toBe(ids[0]);
    expect(changed.aiResult).toEqual(sample[0]!.aiResult);
    const want = { result: 'negative', source: 'report-rules', extractorVersion: EXTRACTOR_VERSION, labelDateTime: '2026-12-07T00:00:00Z' };
    expect(changed.read).toEqual(want);
    const fromNdjson = parseMonitorNdjson(monitorRecordsToNdjson(out.records));
    expect(fromNdjson.errors).toEqual([]);
    expect(fromNdjson.records[0]).toEqual(changed);
    const fromCsv = parseMonitorCsv(monitorRecordsToCsv(out.records));
    expect(fromCsv.errors).toEqual([]);
    expect(fromCsv.records[0]!.accessionNumber).toBe(ids[0]);
    expect(fromCsv.records[0]!.schema).toBe(MONITOR_SCHEMA);
    expect(fromCsv.records[0]!.read).toMatchObject(want);
  });

  it('matches raw report ids through the profile salt', async () => {
    const salt = 's'.repeat(64);
    const hashed = await pseudonymise('ACC-0001', salt);
    const records = [{ ...sample[0]!, accessionNumber: hashed }];
    const rows = labelReports([{ id: 'ACC-0001', text: 'No hemorrhage.' }], DEFAULT_LEXICON);
    const out = await applyLabelsToMonitorRecords(records, rows, {
      findingId: 'hemorrhage',
      extractorVersion: EXTRACTOR_VERSION,
      labelDateTime: '2026-12-07T00:00:00Z',
      salt,
    });
    expect(out.matched).toBe(1);
    expect(out.records[0]!.read!.result).toBe('negative');
  });
});
