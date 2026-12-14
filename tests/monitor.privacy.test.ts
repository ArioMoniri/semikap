import { describe, expect, it } from 'vitest';
import { profileSalt, type KVStore } from '../src/lib/workspace/profiles';
import { parseMonitorFile, pseudonymise, pseudonymiseIdColumns } from '../src/lib/monitor/schema';

function memStore(): KVStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const SALT = '0123456789abcdef0123456789abcdef';

describe('profileSalt', () => {
  it('generates 32 random bytes once per profile and keeps them', () => {
    const store = memStore();
    const a = profileSalt('alice', store);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(profileSalt('alice', store)).toBe(a);
    const b = profileSalt('bob', store);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(b).not.toBe(a);
    // Stored under the profile's own namespace, nowhere else.
    expect([...store.data.keys()].sort()).toEqual(['tamias.monitor.salt.v1__u_alice', 'tamias.monitor.salt.v1__u_bob']);
  });

  it('replaces a corrupt stored salt', () => {
    const store = memStore();
    store.setItem('tamias.monitor.salt.v1__u_alice', 'short');
    expect(profileSalt('alice', store)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('pseudonymise', () => {
  it('is a salted SHA-256 truncated to 32 hex characters (hashlib reference)', async () => {
    // hashlib.sha256((salt + "case-17").encode()).hexdigest()[:32]
    expect(await pseudonymise('case-17', SALT)).toBe('4a76452338738654de92c2f386ea2215');
  });

  it('refuses to hash without a salt of at least 16 characters', async () => {
    await expect(pseudonymise('case-17', '')).rejects.toThrow(/salt/);
    await expect(pseudonymise('case-17', 'short')).rejects.toThrow(/salt/);
  });
});

describe('pseudonymiseIdColumns', () => {
  it('hashes accession_number and acr_id cells of a CSV so raw accession numbers import', async () => {
    const csv = [
      'accession_number,acr_id,exam_date,ai_model,ai_sw_version,ai_result',
      '12345678,P-0042,2024-02-01,m,1,positive',
      '"ACC20240001",,2024-02-02,m,1,negative',
    ].join('\n');
    expect(parseMonitorFile('x.csv', csv).errors[0]!.message).toMatch(/^accession_number: must be a pseudonymised hash/);
    const out = await pseudonymiseIdColumns('x.csv', csv, SALT);
    expect(out.hashed).toBe(3);
    const res = parseMonitorFile('x.csv', out.text);
    expect(res.errors).toEqual([]);
    expect(res.records.map((r) => r.accessionNumber)).toEqual(['1b5a8b0810350b6e73c0ed93f77a5376', 'e55a37bc253ba50cb1555acc707eff6c']);
    expect(res.records[0]!.acrId).toBe('de21094f86c0662d7716be13e9cf20dc');
    expect(out.text).not.toMatch(/12345678|ACC20240001|P-0042/);
  });

  it('hashes accessionNumber and acrId in NDJSON and leaves unparseable lines for the parser to report', async () => {
    const line = JSON.stringify({
      schema: 'tamias.monitor.v2',
      accessionNumber: '12345678',
      acrId: 'P-0042',
      examDate: '2024-02-01',
      aiResult: { model: 'm', swVersion: '1', result: 'positive' },
    });
    const out = await pseudonymiseIdColumns('x.ndjson', `${line}\nnot json\n`, SALT);
    expect(out.hashed).toBe(2);
    const res = parseMonitorFile('x.ndjson', out.text);
    expect(res.records[0]!.accessionNumber).toBe('1b5a8b0810350b6e73c0ed93f77a5376');
    expect(res.records[0]!.acrId).toBe('de21094f86c0662d7716be13e9cf20dc');
    expect(res.errors).toEqual([{ line: 2, message: expect.stringMatching(/not valid JSON/) }]);
  });
});
