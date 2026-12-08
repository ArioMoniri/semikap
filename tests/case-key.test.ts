import { describe, expect, it } from 'vitest';

import { caseIdentity, caseKeyOf, volumeCaseKey } from '../src/lib/agreement/case-key';
import { isCaseKey } from '../src/lib/agreement/reader-band';
import { pseudonym } from '../src/lib/benchmark/export-privacy';

const SALT = 'a'.repeat(64);
const OTHER_SALT = 'b'.repeat(64);

const vol = (o: Partial<Parameters<typeof volumeCaseKey>[1] & object> = {}) => ({
  name: 'MRN123456_DOE_JANE.nii.gz',
  origin: 'local' as const,
  sourceFormat: 'nifti' as const,
  seriesInstanceUID: '2.25.111',
  source: { bytes: new Uint8Array([1, 2, 3]) },
  ...o,
});

describe('case identity', () => {
  it('prefers a DICOM series UID, then the image hash, then the viewer UID, then the name', () => {
    expect(caseIdentity({ origin: 'idc', seriesInstanceUID: '1.2.3', imageSha256: 'f'.repeat(64), name: 'x' })).toBe('series:1.2.3');
    expect(caseIdentity({ origin: 'local', sourceFormat: 'dicom', seriesInstanceUID: '1.2.3', name: 'x' })).toBe('series:1.2.3');
    expect(caseIdentity({ origin: 'local', sourceFormat: 'nifti', seriesInstanceUID: '2.25.1', imageSha256: 'f'.repeat(64) })).toBe(`sha256:${'f'.repeat(64)}`);
    expect(caseIdentity({ origin: 'local', sourceFormat: 'nifti', seriesInstanceUID: '2.25.1' })).toBe('series:2.25.1');
    expect(caseIdentity({ name: ' scan.nii ' })).toBe('name:scan.nii');
    expect(caseIdentity({})).toBeNull();
  });

  it('keeps two series with the same description but different UIDs apart', async () => {
    const a = await volumeCaseKey(SALT, vol({ name: 'CT CHEST', origin: 'idc', sourceFormat: 'dicom', seriesInstanceUID: '1.2.840.1', source: null }));
    const b = await volumeCaseKey(SALT, vol({ name: 'CT CHEST', origin: 'idc', sourceFormat: 'dicom', seriesInstanceUID: '1.2.840.2', source: null }));
    expect(a).not.toBe(b);
    expect(isCaseKey(a)).toBe(true);
    expect(isCaseKey(b)).toBe(true);
  });

  it('keys a file on its bytes, so a reopened NIfTI (new viewer UID) keeps its key', async () => {
    const first = await volumeCaseKey(SALT, vol({ seriesInstanceUID: '2.25.111' }));
    const again = await volumeCaseKey(SALT, vol({ seriesInstanceUID: '2.25.999', source: { bytes: new Uint8Array([1, 2, 3]) } }));
    const other = await volumeCaseKey(SALT, vol({ source: { bytes: new Uint8Array([9]) } }));
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it('is an HMAC pseudonym under the profile salt, never the name', async () => {
    const key = (await volumeCaseKey(SALT, vol()))!;
    expect(key).not.toMatch(/MRN|DOE|JANE|123456/);
    expect(key).toBe(await pseudonym(SALT, 'case', caseIdentity({ ...vol(), imageSha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81' })!));
    expect(await volumeCaseKey(OTHER_SALT, vol())).not.toBe(key);
    expect(await caseKeyOf(SALT, 'name:x')).toMatch(/^case-[0-9a-f]{16}$/);
    expect(await volumeCaseKey(SALT, null)).toBeNull();
  });
});
