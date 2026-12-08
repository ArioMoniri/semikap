import { describe, expect, it } from 'vitest';
import { STATIC_COMMANDS } from '../src/lib/ui/commands';
import {
  GETTING_STARTED_STEPS,
  checklistKey,
  checklistSignals,
  checklistView,
  parseChecklist,
  pendingStopRules,
  readChecklist,
  startCompletes,
  stepCommand,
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
  };
}

const EMPTY: ChecklistState = { done: [], hidden: false };

describe('getting started checklist', () => {
  it('has the five steps of UX spec §4, each started from a registry command', () => {
    expect(GETTING_STARTED_STEPS.map((s) => s.title)).toEqual([
      'Open an example study',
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
    expect(stepCommand('compare').action).toEqual({
      kind: 'go',
      to: { view: 'benchmark', panel: 'leaderboard' },
    });
    expect(stepCommand('monitor').action).toEqual({
      kind: 'go',
      to: { view: 'benchmark', panel: 'monitoring' },
    });
    expect(stepCommand('model-folder').action).toEqual({
      kind: 'setting',
      setting: 'model-download-folder',
    });
  });

  it('only the model-folder step is completed by its Start button', () => {
    // The others are done when the app records them, not when a page opens.
    expect(GETTING_STARTED_STEPS.filter((s) => startCompletes(s.id)).map((s) => s.id)).toEqual([
      'model-folder',
    ]);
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
    const none = checklistSignals({
      recentFiles: [],
      studyOpen: false,
      resultReady: false,
      records: [],
      monitoringRecords: 0,
      modelFolderChosen: false,
    });
    expect(Object.values(none).some(Boolean)).toBe(false);

    const some = checklistSignals({
      recentFiles: [{ kind: 'model' }, { kind: 'image' }],
      studyOpen: false,
      resultReady: true,
      records: [{ model: { name: 'A' } }, { model: { name: 'B' } }, { model: { name: 'A' } }],
      monitoringRecords: 200,
      modelFolderChosen: true,
    });
    expect(some).toEqual({
      'open-example': true,
      'run-model': true,
      compare: true,
      monitor: true,
      'model-folder': true,
    });
    // One model's runs are not a comparison.
    expect(
      checklistSignals({
        recentFiles: [],
        studyOpen: true,
        resultReady: false,
        records: [{ model: { name: 'A' } }, { model: { name: 'A' } }],
        monitoringRecords: 0,
        modelFolderChosen: false,
      })
    ).toMatchObject({ 'open-example': true, compare: false });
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
    // Deleting a profile sweeps its keys (lib/state/profile-delete.ts).
    const suffix = profileScope('alice').key('');
    for (const k of s.keys()) if (k.endsWith(suffix)) s.removeItem(k);
    expect(readChecklist('alice', s)).toEqual(EMPTY);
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
});
