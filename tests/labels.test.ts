import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  pairScoresByCase,
  parseLabelCsv,
  parseLabelFile,
  parseLabelJson,
  scoreColumnCandidates,
  ScoreColumnError,
  toLabelsAndScores,
  type CaseLabel,
} from '../src/lib/datasets/labels';
import { parseDelimited } from '../src/lib/stats/table-import';

describe('parseLabelCsv', () => {
  it('carries patientId (aliases patient_id, PatientID, Patient ID) so stored runs can use the patient bootstrap', () => {
    for (const h of ['patientId', 'patient_id', 'PatientID', 'Patient ID']) {
      const rows = parseLabelCsv(`case_id,${h},label,score\nc1,P1,1,0.9\nc2,,0,0.2`);
      expect(rows).toEqual<CaseLabel[]>([
        { caseId: 'c1', label: 1, score: 0.9, patientId: 'P1' },
        { caseId: 'c2', label: 0, score: 0.2 },
      ]);
    }
  });

  it('reads semicolon files with decimal-comma scores', () => {
    expect(parseLabelCsv('CaseID;label;score\nc1;1;0,91')).toEqual([{ caseId: 'c1', label: 1, score: 0.91 }]);
  });

  it('reads patientId from JSON rows', () => {
    expect(parseLabelJson('[{"caseId":"c1","label":1,"score":0.5,"patientId":"P7"}]')[0]!.patientId).toBe('P7');
  });

  it('parses header plus three rows including a score column', () => {
    const csv = 'caseId,label,score\nc1,1,0.9\nc2,0,0.1\nc3,1,0.75';
    const rows = parseLabelCsv(csv);
    expect(rows).toEqual<CaseLabel[]>([
      { caseId: 'c1', label: 1, score: 0.9 },
      { caseId: 'c2', label: 0, score: 0.1 },
      { caseId: 'c3', label: 1, score: 0.75 },
    ]);
  });

  it('accepts header synonyms (Class / Prob) case-insensitively', () => {
    const csv = 'Accession,Class,Prob\nA1,1,0.8\nA2,0,0.2';
    const rows = parseLabelCsv(csv);
    expect(rows).toEqual<CaseLabel[]>([
      { caseId: 'A1', label: 1, score: 0.8 },
      { caseId: 'A2', label: 0, score: 0.2 },
    ]);
  });

  it("parses 'positive'/'negative' and true/false/present/absent labels", () => {
    const csv = 'id,truth,score\nx1,positive,0.9\nx2,negative,0.1\nx3,TRUE,0.8\nx4,absent,0.2';
    const rows = parseLabelCsv(csv);
    expect(rows.map((r) => r.label)).toEqual([1, 0, 1, 0]);
  });

  it('skips blank lines and leading blank rows before the header', () => {
    const csv = '\n\ncase,label,score\n\nc1,1,0.7\n\nc2,0,0.3\n';
    const rows = parseLabelCsv(csv);
    expect(rows).toEqual<CaseLabel[]>([
      { caseId: 'c1', label: 1, score: 0.7 },
      { caseId: 'c2', label: 0, score: 0.3 },
    ]);
  });

  it('refuses a file with no score column and lists the columns it has, never scoring the label', () => {
    expect(() => parseLabelCsv('id,label\nc1,1\nc2,0')).toThrow(
      /No score column\. Accepted names: score, prob.*Columns in this file: id, label\./,
    );
  });

  it('asks which column holds the score when there are several numeric candidates (scoreA, scoreB)', () => {
    const csv = 'caseId,patientId,label,scoreA,scoreB\nc1,P1,0,0.2,0.4\nc2,P2,1,0.7,0.3';
    let err: unknown;
    try {
      parseLabelCsv(csv);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ScoreColumnError);
    expect((err as ScoreColumnError).candidates).toEqual(['scoreA', 'scoreB']);
    expect((err as Error).message).toMatch(/Choose the score column: scoreA, scoreB\./);
  });

  it('offers a single non-standard numeric column (prob_malignant) as a choice rather than guessing', () => {
    expect(() => parseLabelCsv('caseId,label,prob_malignant\nc1,1,0.9')).toThrow(ScoreColumnError);
  });

  it('reads the score column the user picked', () => {
    const csv = 'caseId,patientId,label,scoreA,scoreB\nc1,P1,0,0.2,0.4\nc2,P2,1,0.7,0.3';
    expect(parseLabelCsv(csv, { scoreColumn: 'scoreB' })).toEqual<CaseLabel[]>([
      { caseId: 'c1', label: 0, score: 0.4, patientId: 'P1' },
      { caseId: 'c2', label: 1, score: 0.3, patientId: 'P2' },
    ]);
    expect(() => parseLabelCsv(csv, { scoreColumn: 'scoreC' })).toThrow(/Column "scoreC" not found\. Columns in this file:/);
  });

  it('refuses an empty score cell instead of falling back to the label', () => {
    expect(() => parseLabelCsv('caseId,label,score\nc1,1,0.9\nc2,1,')).toThrow(/Row 3: the score is empty\./);
  });

  it('lists only numeric, non-id columns as score candidates', () => {
    const t = parseDelimited('caseId,patientId,label,site,scoreA,prob_b\nc1,P1,1,north,0.2,0.3\nc2,P2,0,south,NA,high');
    expect(scoreColumnCandidates(t)).toEqual(['scoreA']);
  });

  it('the bundled two-score example is not scored as a perfect classifier', async () => {
    const bytes = readFileSync(resolve('examples/results/classification-results.csv'));
    await expect(parseLabelFile('classification-results.csv', new Uint8Array(bytes))).rejects.toThrow(ScoreColumnError);
    const rows = await parseLabelFile('classification-results.csv', new Uint8Array(bytes), { scoreColumn: 'scoreA' });
    const { labels, scores } = toLabelsAndScores(rows);
    expect(scores).not.toEqual(labels);
    expect(scores.every((s) => s > 0 && s < 1)).toBe(true);
  });

  it('throws when the label column is missing', () => {
    expect(() => parseLabelCsv('caseId,score\nc1,0.9')).toThrow(/Column "label" not found\. Accepted names: label, class, truth/);
  });

  it('throws when the caseId column is missing', () => {
    expect(() => parseLabelCsv('label,score\n1,0.9')).toThrow(/Column "case ID" not found\. Accepted names: caseId, case_id, CaseID/);
  });

  it('throws on an unparseable label value', () => {
    expect(() => parseLabelCsv('id,label,score\nc1,maybe,0.5')).toThrow(/Row 2: label "maybe" is not a binary outcome/);
  });
});

describe('parseLabelJson', () => {
  it('parses a JSON array of label objects', () => {
    const json = JSON.stringify([
      { caseId: 'c1', label: 1, score: 0.9 },
      { caseId: 'c2', label: 0, score: 0.2 },
    ]);
    expect(parseLabelJson(json)).toEqual<CaseLabel[]>([
      { caseId: 'c1', label: 1, score: 0.9 },
      { caseId: 'c2', label: 0, score: 0.2 },
    ]);
  });

  it('coerces boolean and string labels to 0/1', () => {
    const json = JSON.stringify([
      { caseId: 'a', label: true, score: 0.5 },
      { caseId: 'b', label: 'negative', score: 0.5 },
      { caseId: 'c', label: '1', score: 0.5 },
    ]);
    expect(parseLabelJson(json).map((r) => r.label)).toEqual([1, 0, 1]);
  });

  it('throws on non-array JSON', () => {
    expect(() => parseLabelJson('{"caseId":"c1","label":1}')).toThrow(/array/i);
  });

  it('throws on a row missing caseId', () => {
    expect(() => parseLabelJson('[{"label":1,"score":0.5}]')).toThrow(/caseId/i);
  });

  it('refuses rows without a score and offers numeric keys as choices', () => {
    expect(() => parseLabelJson('[{"caseId":"c1","label":1}]')).toThrow(/No score column/);
    expect(() => parseLabelJson('[{"caseId":"c1","label":1,"scoreA":0.3}]')).toThrow(ScoreColumnError);
    expect(parseLabelJson('[{"caseId":"c1","label":1,"scoreA":0.3}]', { scoreColumn: 'scoreA' })[0]!.score).toBe(0.3);
  });

  it('throws on an invalid score type', () => {
    expect(() => parseLabelJson('[{"caseId":"c1","label":1,"score":"high"}]')).toThrow(
      /score/i,
    );
  });
});

describe('toLabelsAndScores', () => {
  it('splits labels and scores, preserving order', () => {
    const rows: CaseLabel[] = [
      { caseId: 'c1', label: 1, score: 0.9 },
      { caseId: 'c2', label: 0, score: 0.4 },
      { caseId: 'c3', label: 1, score: 0.6 },
    ];
    expect(toLabelsAndScores(rows)).toEqual({
      labels: [1, 0, 1],
      scores: [0.9, 0.4, 0.6],
    });
  });

  it('never uses the label as a score: a row without a finite score throws', () => {
    const rows = [{ caseId: 'c1', label: 1, score: Number.NaN }] as CaseLabel[];
    expect(() => toLabelsAndScores(rows)).toThrow(/Case c1 has no score/);
  });

  it('returns empty arrays for empty input', () => {
    expect(toLabelsAndScores([])).toEqual({ labels: [], scores: [] });
  });
});

describe('pairScoresByCase', () => {
  it('pairs two score lists by case ID and reports the cases in only one', () => {
    const a: CaseLabel[] = [
      { caseId: 'c1', label: 1, score: 0.9 },
      { caseId: 'c2', label: 0, score: 0.2 },
      { caseId: 'c3', label: 1, score: 0.6 },
    ];
    const b: CaseLabel[] = [
      { caseId: 'c2', label: 0, score: 0.4 },
      { caseId: 'c1', label: 1, score: 0.7 },
      { caseId: 'c9', label: 0, score: 0.1 },
    ];
    expect(pairScoresByCase(a, b)).toEqual({
      caseIds: ['c1', 'c2'],
      labels: [1, 0],
      scoresA: [0.9, 0.2],
      scoresB: [0.7, 0.4],
      onlyA: ['c3'],
      onlyB: ['c9'],
    });
  });

  it('refuses a case whose label differs between the two files', () => {
    expect(() =>
      pairScoresByCase([{ caseId: 'c1', label: 1, score: 0.9 }], [{ caseId: 'c1', label: 0, score: 0.2 }]),
    ).toThrow(/Case c1 has label 1 for model A but 0 for model B/);
  });

  it('pairs the two score columns of the bundled example file', async () => {
    const bytes = new Uint8Array(readFileSync(resolve('examples/results/classification-results.csv')));
    const a = await parseLabelFile('x.csv', bytes, { scoreColumn: 'scoreA' });
    const b = await parseLabelFile('x.csv', bytes, { scoreColumn: 'scoreB' });
    const p = pairScoresByCase(a, b);
    expect(p.caseIds.length).toBe(80);
    expect(p.scoresA).not.toEqual(p.scoresB);
  });
});
