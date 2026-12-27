import { describe, expect, it } from 'vitest';
import { STATIC_COMMANDS } from '../src/lib/ui/commands';
import {
  GETTING_STARTED_STEPS,
  checklistKey,
  checklistSignals,
  checklistView,
  parseChecklist,
  pendingAlarmSummaries,
  pendingStopRules,
  markStepDoneLater,
  readChecklist,
  stepActions,
  stepCommand,
  stepsToRecord,
  withHidden,
  withStepDone,
  writeChecklist,
  type ChecklistState,
} from '../src/lib/ui/getting-started';
import { profileScope } from '../src/lib/workspace/profiles';
import type { AuditRecord } from '../src/lib/monitor/audit-log';

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
    persists: () => true,
  };
}

const EMPTY: ChecklistState = { done: [], hidden: false };

describe('getting started checklist', () => {
  it('has the five steps of UX spec §4, each started from a registry command', () => {
    expect(GETTING_STARTED_STEPS.map((s) => s.title)).toEqual([
      'Open an example',
      'Run a model on it',
      'Compare two models',
      'Set up monitoring with the sample records',
      'Choose where models are saved',
    ]);
    for (const s of GETTING_STARTED_STEPS) {
      const c = stepCommand(s.id);
      expect(STATIC_COMMANDS, s.id).toContain(c);
      // One line of help under the next step.
      expect(s.hint.length, s.id).toBeLessThanOrEqual(120);
    }
    // New comparison, with the two example models filled in, at Review and run: the
    // 24-case example, so the first comparison a person runs gives a verdict (#270).
    expect(stepCommand('compare').action).toEqual({
      kind: 'go',
      to: { view: 'evaluate', panel: 'new', sub: 'review?example=segmentation' },
    });
    expect(stepCommand('monitor').action).toEqual({
      kind: 'go',
      // Monitor › Overview offers "Use the sample records" while it is empty.
      to: { view: 'monitor', panel: 'overview' },
    });
    expect(stepCommand('model-folder').action).toEqual({
      kind: 'setting',
      setting: 'model-download-folder',
    });
  });

  it('the first step offers the two examples that come with the app, one button each', () => {
    const actions = stepActions('open-example');
    expect(actions.map((a) => [a.label, a.testId, a.command.id])).toEqual([
      ['CT scan', 'home-example-ct', 'task:open-example'],
      ['Tissue slide', 'home-example-slide', 'task:open-example-slide'],
    ]);
    for (const a of actions) expect(STATIC_COMMANDS).toContain(a.command);
    // The other steps keep their single Start.
    for (const s of GETTING_STARTED_STEPS.slice(1)) expect(stepActions(s.id), s.id).toEqual([]);
    expect(GETTING_STARTED_STEPS[0]!.hint).toBe('Both come with the app. Nothing is downloaded.');
  });

  it('no step is done just because its page was opened', () => {
    // Each is done when the app records it (or the user saves a choice), not
    // when Start opens a page.
    for (const step of GETTING_STARTED_STEPS) expect(step, step.id).not.toHaveProperty('doneOnStart');
  });

  it('counts done steps and offers the first open one next', () => {
    const v = checklistView(EMPTY, {});
    expect(v.doneCount).toBe(0);
    expect(v.total).toBe(5);
    expect(v.next).toBe('open-example');
    expect(v.steps.every((s) => !s.done)).toBe(true);

    const some = checklistView(withStepDone(EMPTY, 'run-model'), { 'open-example': true });
    expect(some.doneCount).toBe(2);
    expect(some.next).toBe('compare');
    expect(some.steps.map((s) => s.done)).toEqual([true, true, false, false, false]);
    // A step done out of order does not hide an earlier open one.
    expect(checklistView(withStepDone(EMPTY, 'monitor'), {}).next).toBe('open-example');

    const all = checklistView(
      GETTING_STARTED_STEPS.reduce((s, step) => withStepDone(s, step.id), EMPTY),
      {}
    );
    expect(all.doneCount).toBe(5);
    expect(all.next).toBeNull();
  });

  it('marking a step done twice, or hiding twice, changes nothing', () => {
    const once = withStepDone(EMPTY, 'compare');
    expect(withStepDone(once, 'compare')).toBe(once);
    const hidden = withHidden(once, true);
    expect(hidden.hidden).toBe(true);
    expect(withHidden(hidden, true)).toBe(hidden);
    expect(withHidden(hidden, false)).toEqual(once);
  });

  it('derives done steps from what the app already records', () => {
    const none = checklistSignals({ recentFiles: [], records: [], monitoringRecords: 0, modelStorageChosen: false });
    expect(Object.values(none).some(Boolean)).toBe(false);

    const some = checklistSignals({
      recentFiles: [
        { id: '1-m.onnx', kind: 'model' },
        { id: '2-ct.nii.gz', kind: 'image', workspace: 'radiology' },
      ],
      records: [{ model: { name: 'A' } }, { model: { name: 'B' } }, { model: { name: 'A' } }],
      monitoringRecords: 200,
      modelStorageChosen: true,
    });
    expect(some).toEqual({ 'open-example': true, compare: true, monitor: true, 'model-folder': true });
    // A model run is recorded when it finishes (AppShell), not read back here.
    expect(some).not.toHaveProperty('run-model');
    // One model's runs are not a comparison.
    expect(
      checklistSignals({
        recentFiles: [],
        records: [{ model: { name: 'A' } }, { model: { name: 'A' } }],
        monitoringRecords: 0,
        modelStorageChosen: false,
      })
    ).toMatchObject({ compare: false });
  });

  it('counts a radiology image as an opened study, not a pathology slide', () => {
    const opened = (recentFiles: Parameters<typeof checklistSignals>[0]['recentFiles']) =>
      checklistSignals({ recentFiles, records: [], monitoringRecords: 0, modelStorageChosen: false })[
        'open-example'
      ];
    expect(opened([{ id: '1-slide.svs', kind: 'image', workspace: 'pathology' }])).toBe(false);
    // Entries saved before `workspace` existed: slides have "-slide-" in their id.
    expect(opened([{ id: '1700000000000-slide-CMU-1.svs', kind: 'image' }])).toBe(false);
    expect(opened([{ id: '1700000000000-CT_AVM.nii.gz', kind: 'image' }])).toBe(true);
    expect(opened([{ id: '1-mask.nii', kind: 'mask', workspace: 'radiology' }])).toBe(false);
  });

  it('saves a step only from facts read for the active profile', () => {
    const signals = { 'open-example': true, compare: true };
    expect(stepsToRecord('bob', 'bob', signals, [])).toEqual(['open-example', 'compare']);
    expect(stepsToRecord('bob', 'bob', signals, ['compare'])).toEqual(['open-example']);
    // Right after a switch the screen can still hold the previous profile's
    // facts for a render: nothing from them is saved for the new one.
    expect(stepsToRecord('bob', 'local', signals, [])).toEqual([]);
    expect(stepsToRecord('bob', null, signals, [])).toEqual([]);
    expect(stepsToRecord(null, null, signals, [])).toEqual([]);
  });

  it('reads anything unexpected as a fresh checklist', () => {
    expect(parseChecklist(null)).toEqual(EMPTY);
    expect(parseChecklist('{nope')).toEqual(EMPTY);
    expect(parseChecklist('[]')).toEqual(EMPTY);
    expect(parseChecklist(JSON.stringify({ done: ['compare', 'bogus', 7], hidden: 'yes' }))).toEqual({
      done: ['compare'],
      hidden: false,
    });
    expect(parseChecklist(JSON.stringify({ done: ['monitor', 'monitor'], hidden: true }))).toEqual({
      done: ['monitor'],
      hidden: true,
    });
  });
});

describe('checklist storage is per profile', () => {
  it('keeps each profile in its own namespace, which profile delete sweeps', () => {
    const a = checklistKey('alice');
    const b = checklistKey('bob');
    expect(a).not.toBe(b);
    // profile-delete.ts removes every key ending in the profile's suffix.
    expect(a.endsWith(profileScope('alice').key(''))).toBe(true);
    expect(b.endsWith(profileScope('bob').key(''))).toBe(true);
  });

  it('round-trips, and one profile never sees another profile’s list', () => {
    const s = memStore();
    writeChecklist('alice', withHidden(withStepDone(EMPTY, 'compare'), true), s);
    expect(readChecklist('alice', s)).toEqual({ done: ['compare'], hidden: true });
    expect(readChecklist('bob', s)).toEqual(EMPTY);
  });

  it('is removed when its profile is deleted, and only that profile’s', async () => {
    const { deleteProfileAndData } = await import('../src/lib/state/profile-delete');
    const { memoryKV } = await import('../src/lib/state/profile-data');
    const s = memStore();
    writeChecklist('alice', withStepDone(EMPTY, 'compare'), s);
    writeChecklist('bob', withStepDone(EMPTY, 'monitor'), s);
    await deleteProfileAndData('alice', {
      kv: s,
      data: memoryKV(),
      listCachedModels: async () => [],
      deleteModelBytes: async () => undefined,
      deleteFoundationCopy: async () => undefined,
      clearRecords: async () => undefined,
    });
    expect(s.keys().filter((k) => k.includes('gettingStarted'))).toEqual([checklistKey('bob')]);
    expect(readChecklist('alice', s)).toEqual(EMPTY);
    expect(readChecklist('bob', s)).toEqual({ done: ['monitor'], hidden: false });
  });

  it('works without storage', () => {
    expect(readChecklist('alice', null)).toEqual(EMPTY);
    expect(() => writeChecklist('alice', EMPTY, null)).not.toThrow();
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => undefined,
    };
    expect(readChecklist('alice', broken)).toEqual(EMPTY);
    expect(() => writeChecklist('alice', EMPTY, broken)).not.toThrow();
  });
});

describe('open stop-rule events', () => {
  const rec = (seq: number, kind: AuditRecord['kind'], data: Record<string, unknown>): AuditRecord =>
    ({
      schema: 'tamias.audit.v1',
      seq,
      ts: `2026-12-0${seq}T10:00:00.000Z`,
      actor: 'Local',
      kind,
      data,
      prev: '0',
      hash: String(seq),
    }) as unknown as AuditRecord;

  it('counts alarms still waiting for a decision, from the monitoring audit log', () => {
    expect(pendingStopRules([])).toBe(0);
    const log = [
      rec(1, 'alarm.raised', { key: 'a', trigger: { message: 'x' } }),
      rec(2, 'alarm.raised', { key: 'b', trigger: { message: 'y' } }),
      rec(3, 'alarm.acknowledged', { stopRuleSeq: 1, decision: 'continue', reason: 'ok' }),
    ];
    expect(pendingStopRules(log)).toBe(1);
    expect(
      pendingStopRules([
        ...log,
        rec(4, 'alarm.acknowledged', { stopRuleSeq: 2, decision: 'pause', reason: 'r' }),
      ])
    ).toBe(0);
  });

  const model = (m: string) => [{ model: m, swVersion: '1.0' }];
  const raised = (seq: number, key: string, trigger: Record<string, unknown>) =>
    rec(seq, 'alarm.raised', { key, trigger: { message: 'x', window: { baseline: { n: 0 }, monitoring: { n: 0 } }, ...trigger } });

  it('names each waiting alert by rule and model, with the date it started waiting, newest first', () => {
    const log = [
      raised(1, 'input|psi|a', { layer: 'input', rule: 'psi', ruleLabel: 'PSI', models: model('ich-triage') }),
      raised(2, 'input|ks|b', { layer: 'input', rule: 'ks', ruleLabel: 'KS', models: model('ich-triage') }),
      raised(3, 'performance|cusum', { layer: 'performance', rule: 'bernoulli-cusum', ruleLabel: 'CUSUM', models: model('ich-triage') }),
      raised(4, 'rule:metric:agreement|2024-04', { layer: 'performance', rule: 'rule-agreement-below', ruleLabel: 'Mine', ruleName: 'Agreement below 0.85', models: model('pe-detect') }),
      rec(5, 'alarm.acknowledged', { stopRuleSeq: 3, decision: 'continue', reason: 'ok' }),
    ];
    const s = pendingAlarmSummaries(log);
    expect(s.total).toBe(3);
    expect(s.more).toBe(0);
    expect(s.rows).toEqual([
      { key: 'rule:metric:agreement|2024-04', rule: 'Agreement below 0.85', model: 'pe-detect 1.0', since: '2026-12-04T10:00:00.000Z', count: 1 },
      // Two waiting firings of one rule are one row, waiting since the first; the row hands over the newest.
      { key: 'input|ks|b', rule: 'Scanner and protocol mix', model: 'ich-triage 1.0', since: '2026-12-01T10:00:00.000Z', count: 2 },
    ]);
  });

  it('shows at most 3 rows and counts the alerts left over', () => {
    const log = [
      raised(1, 'a', { layer: 'input', rule: 'psi', models: model('m') }),
      raised(2, 'b', { layer: 'output', rule: 'page-hinkley', models: model('m') }),
      raised(3, 'c', { layer: 'performance', rule: 'bernoulli-cusum', models: model('m') }),
      raised(4, 'rule:x|1', { layer: 'performance', rule: 'r', ruleName: 'Rule four', models: model('m') }),
      raised(5, 'rule:y|1', { layer: 'performance', rule: 'r', ruleName: 'Rule five', models: model('m') }),
      raised(6, 'd', { layer: 'input', rule: 'ks', models: model('m') }),
      raised(7, 'e', { layer: 'embedding', rule: 'mmd', models: [] }),
    ];
    const s = pendingAlarmSummaries(log);
    expect(s.total).toBe(7);
    expect(s.rows.map((r) => r.rule)).toEqual(['Input change (images)', 'Scanner and protocol mix', 'Rule five']);
    expect(s.rows[0]!.model).toBe('Any model');
    // 7 alerts: 1 + 2 + 1 shown in rows, 3 more.
    expect(s.more).toBe(3);
    expect(pendingAlarmSummaries([])).toEqual({ rows: [], more: 0, total: 0 });
  });
});


describe('a step done as a study opens (#240, #243 review)', () => {
  it('is written in a later task, for the profile it was done in even if the profile changed since', async () => {
    const s = memStore();
    // AppShell reads the profile when the study opens and passes it in.
    const done = markStepDoneLater('alice', 'open-example', s);
    expect(readChecklist('alice', s)).toEqual(EMPTY);
    await done;
    expect(readChecklist('alice', s)).toEqual({ done: ['open-example'], hidden: false });
    expect(readChecklist('bob', s)).toEqual(EMPTY);
  });

  it('writes nothing without a profile', async () => {
    const s = memStore();
    await markStepDoneLater(null, 'open-example', s);
    expect(s.keys()).toEqual([]);
  });
});
