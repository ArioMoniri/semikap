import { beforeEach, describe, expect, it } from 'vitest';
import { scrub, scrubStack } from '../src/lib/diagnostics/scrub';
import {
  CRASH_LOG_KEY,
  CRASH_REPORT_SCHEMA,
  buildCrashReport,
  clearCrashLog,
  findUncleanExits,
  importNativeCrashes,
  readCrashLog,
  recordCrash,
  setCrashEnv,
  watchWorker,
  type CrashEnv,
  type LivenessChannel,
} from '../src/lib/diagnostics/crash-log';

function memoryStorage(): CrashEnv['storage'] & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
  };
}

let clock = Date.parse('2026-12-07T10:00:00Z');
let storage = memoryStorage();
let route = '/radiology';

beforeEach(() => {
  clock = Date.parse('2026-12-07T10:00:00Z');
  storage = memoryStorage();
  route = '/radiology';
  setCrashEnv({
    storage,
    now: () => clock,
    origin: 'http://localhost:5173',
    appVersion: '1.0.0-test',
    route: () => route,
    heapMb: () => 512,
  });
});

describe('scrub', () => {
  it('removes DICOM UIDs, person names, file paths, e-mails, dates and long numbers', () => {
    const text =
      'Failed to load 1.2.840.113619.2.55.3.604688 for DOE^JANE from /Users/jane/Scans/Doe Jane/ct_001.nii.gz ' +
      '(MRN 12345678, born 1980-01-31, 31.01.1980) — contact jane.doe@example.org';
    const out = scrub(text);
    expect(out).not.toMatch(/113619|DOE|JANE|jane|Scans|ct_001|12345678|1980|example\.org/i);
    expect(out).toContain('<uid>');
    expect(out).toContain('<name>');
    expect(out).toContain('~/<path>');
    expect(out).toContain('<number>');
    expect(out).toContain('<date>');
    expect(out).toContain('<email>');
  });

  it('replaces relative paths and names of data files but keeps script names', () => {
    expect(scrub('Could not read Patients/Smith_John/slide 3.svs')).toBe('Could not read Patients/Smith_John/slide <file>.svs');
    expect(scrub('Could not read "Patients/Smith_John/ct.nii.gz"')).toBe('Could not read "<file>.nii.gz"');
    expect(scrub('at run (/assets/inference.worker-abc.js:1:234567)')).toBe('at run (/assets/inference.worker-abc.js:1:234567)');
    expect(scrub('results.XLSX is empty')).toBe('<file>.xlsx is empty');
  });

  it('drops query strings, blob URLs and tokens', () => {
    expect(scrub('GET https://proxy.example/studies/x?PatientID=123&token=abc failed')).toBe(
      'GET https://proxy.example/studies/x?<query> failed'
    );
    expect(scrub('blob:http://localhost:5173/6f1c-aa')).toBe('blob:<url>');
    expect(scrub('Authorization: Bearer abcdefghijklmnop')).toBe('Authorization: Bearer <token>');
    expect(scrub('token hf_abcdefghijklmnopqrstu rejected')).toBe('token <token> rejected');
    // Short tokens too (hf_ and 10 or more letters or digits).
    expect(scrub('saved hf_AbCdE12345 for later')).toBe('saved <token> for later');
    expect(scrub('hf_short stays')).toBe('hf_short stays');
  });

  it('keeps versions, short numbers and Safari stack frames readable', () => {
    expect(scrub('OHIF 3.13.18 at 127.0.0.1: 404')).toBe('OHIF 3.13.18 at 127.0.0.1: 404');
    const frame = 'run@http://localhost:5173/assets/index-abc.js:12:3456';
    expect(scrubStack(frame, 'http://localhost:5173')).toBe('run@/assets/index-abc.js:12:3456');
  });

  it('truncates long text', () => {
    expect(scrub('x'.repeat(2000), 100)).toHaveLength(101);
  });
});

describe('recordCrash', () => {
  it('stores a scrubbed entry with route, version and heap', () => {
    const err = new TypeError('Cannot read 1.2.840.10008.5.1.4 of undefined');
    err.stack = 'TypeError: Cannot read …\n    at load (http://localhost:5173/assets/index-abc.js:1:200)';
    const entry = recordCrash({ source: 'error', error: err });
    expect(entry).toMatchObject({
      source: 'error',
      name: 'TypeError',
      message: 'Cannot read <uid> of undefined',
      route: '/radiology',
      appVersion: '1.0.0-test',
      count: 1,
      detail: { heapMb: 512 },
    });
    expect(entry?.stack).toContain('at load (/assets/index-abc.js:1:200)');
    expect(entry?.stack).not.toContain('localhost');
    expect(JSON.parse(storage.data.get(CRASH_LOG_KEY)!).entries).toHaveLength(1);
  });

  it('counts repeats of the same error instead of storing them again', () => {
    const make = () => {
      const e = new Error('boom');
      e.stack = 'Error: boom\n    at f (/a.js:1:1)';
      return e;
    };
    recordCrash({ source: 'error', error: make() });
    clock += 5000;
    route = '/benchmark';
    const again = recordCrash({ source: 'error', error: make() });
    expect(again?.count).toBe(2);
    expect(again?.route).toBe('/benchmark');
    expect(again?.lastSeen).toBe('2026-12-07T10:00:05.000Z');
    expect(readCrashLog().entries).toHaveLength(1);
  });

  it('accepts thrown strings, plain objects and nothing at all', () => {
    expect(recordCrash({ source: 'unhandled-rejection', error: 'plain string' })?.message).toBe('plain string');
    expect(recordCrash({ source: 'unhandled-rejection', error: { code: 7 } })?.message).toBe('{"code":7}');
    expect(recordCrash({ source: 'unhandled-rejection', error: undefined })?.message).toBe('');
  });

  it('keeps the 50 most recent entries and rate-limits new ones', () => {
    for (let i = 0; i < 25; i++) recordCrash({ source: 'error', message: `e${i}` });
    // 20 new entries per minute: the rest are only counted.
    expect(readCrashLog().entries).toHaveLength(20);
    expect(readCrashLog().suppressed).toBe(5);
    for (let m = 1; m <= 3; m++) {
      clock += 61_000;
      for (let i = 0; i < 20; i++) recordCrash({ source: 'error', message: `m${m}-${i}` });
    }
    const { entries } = readCrashLog();
    expect(entries).toHaveLength(50);
    expect(entries.at(-1)?.message).toBe('m3-19');
    expect(entries[0]?.message).toBe('m1-10');
  });

  it('survives a corrupt log and clears', () => {
    storage.data.set(CRASH_LOG_KEY, '{not json');
    expect(readCrashLog().entries).toEqual([]);
    recordCrash({ source: 'render', message: 'x', componentStack: '\n    at Panel (http://localhost:5173/src/P.tsx:3:4)' });
    expect(readCrashLog().entries[0]?.componentStack).toContain('at Panel (/src/P.tsx:3:4)');
    clearCrashLog();
    expect(readCrashLog().entries).toEqual([]);
  });

  it('halves the log when storage is full', () => {
    for (let i = 0; i < 10; i++) recordCrash({ source: 'error', message: `e${i}` });
    const set = storage.setItem;
    let fail = true;
    storage.setItem = (k, v) => {
      if (fail) {
        fail = false;
        throw new Error('QuotaExceededError');
      }
      set(k, v);
    };
    recordCrash({ source: 'error', message: 'last' });
    const { entries } = readCrashLog();
    expect(entries.length).toBeLessThan(11);
    expect(entries.at(-1)?.message).toBe('last');
  });
});

describe('crash report', () => {
  it('has the schema, version, environment and entries', () => {
    recordCrash({ source: 'csp', message: 'blocked example.org (connect-src)' });
    const report = buildCrashReport({ userAgent: 'UA', webgpu: true });
    expect(report).toMatchObject({
      schema: CRASH_REPORT_SCHEMA,
      appVersion: '1.0.0-test',
      environment: { userAgent: 'UA', webgpu: true },
      suppressed: 0,
      createdAt: '2026-12-07T10:00:00.000Z',
    });
    expect(report.entries).toHaveLength(1);
  });
});

describe('workers', () => {
  it('records an uncaught worker error with the worker name', () => {
    const listeners: Array<(e: Event) => void> = [];
    const worker = { addEventListener: (_t: string, fn: (e: Event) => void) => listeners.push(fn) };
    watchWorker(worker as unknown as Worker, 'inference');
    listeners[0]!({ message: 'RangeError: Array buffer allocation failed', filename: 'http://localhost:5173/assets/w.js', lineno: 1, colno: 9 } as unknown as Event);
    const [entry] = readCrashLog().entries;
    expect(entry).toMatchObject({ source: 'worker', detail: { worker: 'inference', at: '/assets/w.js:1:9' } });
    expect(entry?.message).toContain('Array buffer allocation failed');
  });
});

describe('sessions that ended without closing', () => {
  const SESSIONS = 'tamias-live-sessions';
  const noWait = async () => undefined;

  function channel(answering: string[]): LivenessChannel {
    let handler: ((m: { type: 'ping' | 'pong'; id: string }) => void) | null = null;
    return {
      post: (m) => {
        if (m.type === 'ping') for (const id of answering) handler?.({ type: 'pong', id });
      },
      onMessage: (fn) => {
        handler = fn;
      },
      close: () => undefined,
    };
  }

  it('reports a running session that does not answer, with where it was', async () => {
    const start = clock - 3_600_000;
    storage.data.set(
      SESSIONS,
      JSON.stringify({
        dead: { startedAt: start, lastBeat: clock - 20_000, state: 'active', route: '/pathology', heapMb: 3900, appVersion: '0.9' },
        alive: { startedAt: start, lastBeat: clock - 10_000, state: 'active', appVersion: '1.0.0-test' },
        frozen: { startedAt: start, lastBeat: clock - 3_600_000, state: 'frozen', appVersion: '1.0.0-test' },
        old: { startedAt: start, lastBeat: clock - 48 * 3_600_000, state: 'frozen', appVersion: '1.0.0-test' },
      })
    );
    const found = await findUncleanExits('me', channel(['alive']), noWait);
    expect(found).toBe(1);
    const [entry] = readCrashLog().entries;
    expect(entry).toMatchObject({
      source: 'unclean-exit',
      detail: { lastRoute: '/pathology', heapMb: 3900, ranForMin: 60, sessionVersion: '0.9' },
    });
    const left = Object.keys(JSON.parse(storage.data.get(SESSIONS)!));
    expect(left.sort()).toEqual(['alive', 'frozen']);
  });

  it('reports nothing when the only session is this one', async () => {
    storage.data.set(SESSIONS, JSON.stringify({ me: { startedAt: clock, lastBeat: clock, state: 'active', appVersion: 'x' } }));
    expect(await findUncleanExits('me', channel([]), noWait)).toBe(0);
    expect(readCrashLog().entries).toEqual([]);
  });

  it('ignores corrupt session data', async () => {
    storage.data.set(SESSIONS, 'nope');
    expect(await findUncleanExits('me', null, noWait)).toBe(0);
  });
});

describe('desktop panics', () => {
  it('imports each panic report as a native entry', async () => {
    const n = await importNativeCrashes(async () => [
      "panicked at src/lib.rs:10:5: index out of bounds\n   0: tamias_lib::run\n   1: /Users/jane/x.dcm",
    ]);
    expect(n).toBe(1);
    const [entry] = readCrashLog().entries;
    expect(entry).toMatchObject({ source: 'native', name: 'Panic', message: 'panicked at src/lib.rs:10:5: index out of bounds' });
    expect(entry?.stack).not.toContain('jane');
  });

  it('records nothing when reading panics fails', async () => {
    expect(await importNativeCrashes(() => Promise.reject(new Error('no command')))).toBe(0);
    expect(readCrashLog().entries).toEqual([]);
  });
});
