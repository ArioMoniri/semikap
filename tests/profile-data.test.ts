import { describe, expect, it, vi } from 'vitest';
import {
  clearMonitoring,
  lastModelOffer,
  loadMonitoring,
  loadLastIdcStudy,
  loadMonitorSettings,
  loadOpenStudy,
  loadTraceFiles,
  memoryKV,
  reopenLastIdcStudy,
  saveLastModel,
  saveMonitorSettings,
  saveMonitoring,
  saveOpenStudy,
  saveTraceFiles,
} from '../src/lib/state/profile-data';

describe('profile data persistence', () => {
  it('monitoring records round-trip per profile and never cross profiles', async () => {
    const kv = memoryKV();
    await saveMonitoring('alice', [{ examId: 'a1' }, { examId: 'a2' }], 'raw.csv', kv);
    const back = await loadMonitoring<{ examId: string }>('alice', kv);
    expect(back?.records.map((r) => r.examId)).toEqual(['a1', 'a2']);
    expect(back?.source).toBe('raw.csv');
    expect(await loadMonitoring('bob', kv)).toBeNull();
    await clearMonitoring('alice', kv);
    expect(await loadMonitoring('alice', kv)).toBeNull();
  });

  it('monitoring settings round-trip per profile', async () => {
    const kv = memoryKV();
    expect(await loadMonitorSettings('alice', kv)).toBeNull();
    await saveMonitorSettings('alice', { cusumH: 5, psiAlarm: 0.3 }, kv);
    expect(await loadMonitorSettings('alice', kv)).toEqual({ cusumH: 5, psiAlarm: 0.3 });
    expect(await loadMonitorSettings('bob', kv)).toBeNull();
  });

  it('keys are profile-scoped', async () => {
    const kv = memoryKV();
    await saveMonitoring('alice', [], 'x', kv);
    await saveMonitoring('bob', [], 'y', kv);
    expect(kv.keys().length).toBe(2);
    expect(new Set(kv.keys()).size).toBe(2);
  });

  it('trace files round-trip; saving none removes them', async () => {
    const kv = memoryKV();
    await saveTraceFiles('p', [{ key: 'k', name: 't.json', traces: [{ caseId: 'c1' }] }], kv);
    expect(await loadTraceFiles('p', kv)).toEqual([{ key: 'k', name: 't.json', traces: [{ caseId: 'c1' }] }]);
    expect(await loadTraceFiles('q', kv)).toEqual([]);
    await saveTraceFiles('p', [], kv);
    expect(await loadTraceFiles('p', kv)).toEqual([]);
  });

  it('reopens the last IDC study from its UIDs; a local file is name only and is not reopened', async () => {
    const kv = memoryKV();
    const open = vi.fn(async () => {});
    expect(await reopenLastIdcStudy('p', open, kv)).toBeNull();
    await saveOpenStudy('p', { origin: 'idc', name: 'LIDC', studyInstanceUID: '1.2', seriesInstanceUID: '1.2.3', openedAt: 't' }, kv);
    expect((await reopenLastIdcStudy('p', open, kv))?.origin).toBe('idc');
    expect(open).toHaveBeenCalledWith('1.2', '1.2.3', 'LIDC');
    await saveOpenStudy('p', { origin: 'local', name: 'scan.nii.gz', openedAt: 't' }, kv);
    expect(await loadOpenStudy('p', kv)).toEqual({ origin: 'local', name: 'scan.nii.gz', openedAt: 't' });
    // A local file is never reopened; the IDC study before it still is.
    expect((await reopenLastIdcStudy('p', open, kv))?.origin).toBe('idc');
    expect(open).toHaveBeenCalledTimes(2);
    expect(await loadOpenStudy('other', kv)).toBeNull();
  });

  it('offers a cached last model instead of loading it', async () => {
    const kv = memoryKV();
    expect(await lastModelOffer('p', { cachedHashes: [] }, kv)).toEqual({ kind: 'none' });
    await saveLastModel('p', { hash: 'h1', name: 'Liver', version: '1.0' }, kv);
    const cached = await lastModelOffer('p', { cachedHashes: ['h1'] }, kv);
    expect(cached.kind).toBe('cached');
    expect(cached.kind === 'cached' && cached.label).toBe('Model cached — Load Liver v1.0');
    expect((await lastModelOffer('p', { cachedHashes: ['h1'], loadedHash: 'h1' }, kv)).kind).toBe('loaded');
    expect((await lastModelOffer('p', { cachedHashes: [] }, kv)).kind).toBe('evicted');
    expect((await lastModelOffer('q', { cachedHashes: ['h1'] }, kv)).kind).toBe('none');
  });
  it('the last open wins, and the last IDC study stays reopenable after a local file', async () => {
    const kv = memoryKV();
    const open = vi.fn(async () => {});
    await saveOpenStudy('p', { origin: 'local', name: 'CT_AVM.nii.gz', openedAt: 't1' }, kv);
    expect(await loadLastIdcStudy('p', kv)).toBeNull();
    await saveOpenStudy('p', { origin: 'idc', name: 'LIDC CT', studyInstanceUID: '1.2', seriesInstanceUID: '1.2.3', openedAt: 't2' }, kv);
    expect((await loadOpenStudy('p', kv))?.name).toBe('LIDC CT');
    await saveOpenStudy('p', { origin: 'local', name: 'other.nii.gz', openedAt: 't3' }, kv);
    expect((await loadOpenStudy('p', kv))?.name).toBe('other.nii.gz');
    expect((await loadLastIdcStudy('p', kv))?.name).toBe('LIDC CT');
    expect((await reopenLastIdcStudy('p', open, kv))?.name).toBe('LIDC CT');
    expect(open).toHaveBeenCalledWith('1.2', '1.2.3', 'LIDC CT');
    expect(await loadLastIdcStudy('q', kv)).toBeNull();
  });
});
