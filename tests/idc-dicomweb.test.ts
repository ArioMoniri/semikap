import { afterEach, describe, expect, it, vi } from 'vitest';
import { descriptionParts, listCollections, listSeries, parseStudyDate, preflightIdcSeries, searchStudies, seriesLabel } from '../src/lib/idc/dicomweb';
import { IdcProxyError, proxyFailure } from '../src/lib/idc/proxy-errors';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface SqlCall {
  url: string;
  sql: string;
  params: Array<string | number>;
}

/** Stub fetch with an IDC API that answers every /sql call with `rows`. */
function stubSql(rows: Array<Record<string, unknown>>): SqlCall[] {
  const calls: SqlCall[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { sql: string; params: Array<string | number> };
    calls.push({ url, sql: body.sql, params: body.params });
    return json({ columns: [], rows, row_count: rows.length, truncated: false, max_rows: 50 });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('IDC study-date filter', () => {
  it.each([
    ['', null],
    ['2010', { from: '2010-01-01', to: '2010-12-31' }],
    ['2010-2015', { from: '2010-01-01', to: '2015-12-31' }],
    ['2012-02', { from: '2012-02-01', to: '2012-02-29' }],
    ['2010-01-15', { from: '2010-01-15', to: '2010-01-15' }],
    ['2010-01-15 to 2012-06', { from: '2010-01-15', to: '2012-06-30' }],
    ['20100115-20120630', { from: '2010-01-15', to: '2012-06-30' }],
    ['20100115', { from: '2010-01-15', to: '2010-01-15' }],
    ['2010-', { from: '2010-01-01' }],
    ['-2015', { to: '2015-12-31' }],
  ])('reads %j', (input, range) => {
    expect(parseStudyDate(input)).toEqual({ range, error: null });
  });

  it.each([
    ['abc', /“abc” is not a date/],
    ['2010-13', /no month 13/],
    ['2010-02-30', /2010-02-30 is not a date/],
    ['2015-2010', /ends before it starts/],
    ['201', /not a date/],
    ['-', /not a date/],
  ])('explains why %j is not a date', (input, message) => {
    const { range, error } = parseStudyDate(input);
    expect(range).toBeNull();
    expect(error).toMatch(message);
    expect(error).toMatch(/Use a year \(2010\), a range \(2010-2015\)/);
  });

  it('refuses an invalid date before asking the server', async () => {
    const calls = stubSql([]);
    await expect(searchStudies({ StudyDate: '2010-13' })).rejects.toThrow(/no month 13/);
    expect(calls).toHaveLength(0);
  });
});

describe('IDC search', () => {
  it('filters by collection, patient, modality, date and description with bound parameters', async () => {
    const calls = stubSql([]);
    await searchStudies({
      collection: 'lidc_idri',
      PatientID: ' LIDC-IDRI-0001 ',
      ModalitiesInStudy: 'seg',
      StudyDate: '2000',
      StudyDescription: "chest'",
      limit: 20,
      offset: 40,
    });
    const [call] = calls;
    expect(call!.url).toBe('https://api.imaging.datacommons.cancer.gov/v3/sql');
    expect(call!.sql).toContain('collection_id = ?');
    expect(call!.sql).toContain('HAVING list_contains(list(Modality), ?)');
    // Values are bound, never spliced into the statement.
    expect(call!.sql).not.toMatch(/lidc|chest|SEG'|2000/i);
    expect(call!.params).toEqual(['lidc_idri', 'LIDC-IDRI-0001', "chest'", '2000-01-01', '2000-12-31', 'SEG', 20, 40]);
  });

  it('returns modalities without empty entries and the real series and image counts', async () => {
    stubSql([
      {
        StudyInstanceUID: '1.2.3',
        PatientID: 'LIDC-IDRI-0001',
        collection_id: 'lidc_idri',
        StudyDate: '2000-01-01',
        StudyDescription: null,
        Modalities: ['', 'CT', 'SEG', null],
        series: 9,
        instances: 141,
      },
    ]);
    const [study] = await searchStudies({});
    expect(study).toEqual({
      StudyInstanceUID: '1.2.3',
      StudyDate: '20000101',
      StudyDescription: '',
      PatientID: 'LIDC-IDRI-0001',
      Collection: 'lidc_idri',
      Modalities: ['CT', 'SEG'],
      NumberOfSeries: 9,
      NumberOfInstances: 141,
    });
  });

  it('lists the series of a study by number with their image counts', async () => {
    const calls = stubSql([
      { SeriesInstanceUID: '2', SeriesNumber: '3000567', Modality: 'SEG', SeriesDescription: 'Nodule 1', BodyPartExamined: 'CHEST', instanceCount: 1 },
      { SeriesInstanceUID: '1', SeriesNumber: '3000566', Modality: 'CT', SeriesDescription: null, BodyPartExamined: 'CHEST', instanceCount: 133 },
    ]);
    const series = await listSeries('1.2.3');
    expect(calls[0]!.params).toEqual(['1.2.3']);
    expect(series.map((s) => [s.SeriesInstanceUID, s.Modality, s.NumberOfInstances, s.StudyInstanceUID])).toEqual([
      ['1', 'CT', 133, '1.2.3'],
      ['2', 'SEG', 1, '1.2.3'],
    ]);
  });

  it('lists IDC collections by name and fetches them once', async () => {
    let n = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      n += 1;
      expect(url).toBe('https://api.imaging.datacommons.cancer.gov/v3/collections');
      return json([
        { collection_id: 'nsclc_radiomics', collection_name: 'NSCLC-Radiomics', cancer_types: 'Lung Cancer', subjects: 422 },
        { collection_id: 'lidc_idri', collection_name: 'LIDC-IDRI', cancer_types: 'Lung Cancer', subjects: 1010 },
      ]);
    });
    const list = await listCollections();
    expect(list.map((c) => c.name)).toEqual(['LIDC-IDRI', 'NSCLC-Radiomics']);
    expect(list[0]).toEqual({ id: 'lidc_idri', name: 'LIDC-IDRI', cancerTypes: 'Lung Cancer', subjects: 1010 });
    await listCollections();
    expect(n).toBe(1);
  });

  it('says what failed and how to retry when IDC cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(searchStudies({ PatientID: 'LIDC-IDRI-0001' })).rejects.toThrow(
      /^Could not reach the IDC search service \(api\.imaging\.datacommons\.cancer\.gov\) for the study search\. Check the network connection and try again\.$/
    );
    await expect(listSeries('1.2.3')).rejects.toThrow(/Could not reach the IDC search service .* for the series list\./);
    vi.stubGlobal('fetch', async () => json({}, 429));
    await expect(searchStudies({})).rejects.toThrow(
      /^The IDC search service refused the study search: too many requests\. Wait a minute and try again\.$/
    );
  });

  it('passes on the reason the service gives for a failed query', async () => {
    vi.stubGlobal('fetch', async () => json({ error: { code: 'invalid_query', message: 'Binder Error' } }, 400));
    await expect(searchStudies({})).rejects.toThrow('IDC study search failed: 400 — Binder Error');
  });

  it('labels a series without "(0)" when its size is unknown', () => {
    expect(seriesLabel({ SeriesDescription: 'Chest', Modality: 'CT', NumberOfInstances: 133 })).toBe('Chest (133 images)');
    expect(seriesLabel({ SeriesDescription: '', Modality: 'CT', NumberOfInstances: 0 })).toBe('CT');
    expect(seriesLabel({ SeriesDescription: '', Modality: '', NumberOfInstances: 1 })).toBe('IDC series (1 image)');
  });
});

describe('IDC image proxy failures', () => {
  it('names each failure so the user knows what to do', () => {
    expect(proxyFailure(403)).toMatchObject({ kind: 'refused', status: 403 });
    expect(proxyFailure(403).message).toMatch(/refused .*HTTP 403.*daily quota.*not public/);
    expect(proxyFailure(429).kind).toBe('rate-limited');
    expect(proxyFailure(503)).toMatchObject({ kind: 'server', status: 503 });
    expect(proxyFailure(503).message).toMatch(/server error \(HTTP 503\)/);
    expect(proxyFailure('network', { online: false }).kind).toBe('offline');
    expect(proxyFailure('network', { online: false }).message).toMatch(/offline/);
    expect(proxyFailure('network', { online: true }).kind).toBe('unreachable');
    expect(proxyFailure('timeout', { seconds: 20 }).message).toMatch(/did not answer within 20 s/);
    expect(proxyFailure(403)).toBeInstanceOf(IdcProxyError);
  });

  it('checks the series on the proxy before the viewer waits for it', async () => {
    const urls: string[] = [];
    const ok = async (url: string) => {
      urls.push(url);
      return json([{ '0020000E': { vr: 'UI', Value: ['1.2.3.4'] } }]);
    };
    await preflightIdcSeries('1.2.3', ['1.2.3.4'], { fetchImpl: ok as typeof fetch });
    expect(urls[0]).toMatch(/\/dicomWeb\/studies\/1\.2\.3\/series\?SeriesInstanceUID=1\.2\.3\.4$/);
    const status = (code: number) => (async () => new Response(null, { status: code })) as unknown as typeof fetch;
    await expect(preflightIdcSeries('1.2.3', ['x'], { fetchImpl: status(403) })).rejects.toMatchObject({ kind: 'refused' });
    await expect(preflightIdcSeries('1.2.3', ['x'], { fetchImpl: status(502) })).rejects.toMatchObject({ kind: 'server' });
    await expect(preflightIdcSeries('1.2.3', ['x'], { fetchImpl: status(204) })).rejects.toMatchObject({ kind: 'not-found' });
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(preflightIdcSeries('1.2.3', [], { fetchImpl: down, online: false })).rejects.toMatchObject({ kind: 'offline' });
    await expect(preflightIdcSeries('1.2.3', [], { fetchImpl: down, online: true })).rejects.toMatchObject({ kind: 'unreachable' });
    const hang = ((_u: string, init?: RequestInit) =>
      new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch;
    await expect(preflightIdcSeries('1.2.3', [], { fetchImpl: hang, timeoutMs: 30 })).rejects.toMatchObject({ kind: 'timeout' });
  });
});

describe('series descriptions in a narrow list', () => {
  it('keeps the distinguishing end visible when the start is cut', () => {
    expect(descriptionParts('Segmentation of Nodule 1 - Annotation Nodule 001')).toEqual({
      head: 'Segmentation of Nodule 1 - Annotation',
      tail: ' Nodule 001',
    });
    expect(descriptionParts('Nodule 1 - Annotation IL057_127364')).toEqual({ head: 'Nodule 1 - Annotation', tail: ' IL057_127364' });
    expect(descriptionParts('Series 3000566')).toEqual({ head: 'Series 3000566', tail: '' });
    const noSpace = descriptionParts('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij');
    expect(noSpace.head + noSpace.tail).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij');
    expect(noSpace.tail).toHaveLength(14);
  });
});
