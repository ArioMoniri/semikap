import { afterEach, describe, expect, it, vi } from 'vitest';
import { listSeries, searchStudies, seriesLabel } from '../src/lib/idc/dicomweb';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/dicom+json' } });

const seriesRow = (uid: string, count?: number) => ({
  '0020000E': { vr: 'UI', Value: [uid] },
  '00080060': { vr: 'CS', Value: ['CT'] },
  '0008103E': { vr: 'LO', Value: ['Chest'] },
  ...(count !== undefined ? { '00201209': { vr: 'IS', Value: [count] } } : {}),
});

describe('IDC DICOMweb client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says what failed and how to retry when the proxy cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(searchStudies({ PatientID: 'LIDC-IDRI-0001' })).rejects.toThrow(
      /Could not reach the IDC proxy .*searching studies.*connection.*try again/i
    );
    await expect(listSeries('1.2.3')).rejects.toThrow(/Could not reach the IDC proxy .*listing series/i);
  });

  it('explains the daily quota on 429', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 429, statusText: 'Too Many Requests' }));
    await expect(listSeries('1.2.3')).rejects.toThrow(/daily request quota/i);
  });

  it('counts instances when the proxy leaves NumberOfSeriesRelatedInstances out', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      if (url.includes('/series?')) return json([seriesRow('1.1', 3), seriesRow('1.2')]);
      if (url.includes('/series/1.2/instances')) return json([{}, {}, {}, {}, {}]);
      return json([], 404);
    });
    const series = await listSeries('1.2.3');
    expect(series.map((s) => s.NumberOfInstances)).toEqual([3, 5]);
    expect(urls.filter((u) => u.includes('/instances'))).toHaveLength(1);
  });

  it('labels a series without "(0)" when its size is unknown', () => {
    expect(seriesLabel({ SeriesDescription: 'Chest', Modality: 'CT', NumberOfInstances: 133 })).toBe('Chest (133 images)');
    expect(seriesLabel({ SeriesDescription: '', Modality: 'CT', NumberOfInstances: 0 })).toBe('CT');
    expect(seriesLabel({ SeriesDescription: '', Modality: '', NumberOfInstances: 1 })).toBe('IDC series (1 image)');
  });
});
