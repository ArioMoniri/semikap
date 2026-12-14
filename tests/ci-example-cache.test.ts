/**
 * e2e/demo-pack.spec.ts saves every example, and two of the real images are
 * not in this repository: CI caches them under a key made of their SHA-256
 * values (.github/workflows/ci.yml). The key must name every such file's
 * current hash, or a changed image would be served from a stale cache.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../src/lib/fs/examples';

describe('CI cache of the example images that are not in this repository', () => {
  it('is keyed on the SHA-256 of each of them', () => {
    const outside = EXAMPLES.flatMap((e) => e.files).filter((f) => !existsSync(`examples/${f.name}`));
    expect(outside.map((f) => f.name).sort()).toEqual(['CT_Abdo.nii.gz', 'mni152.nii.gz']);
    const key = readFileSync('.github/workflows/ci.yml', 'utf8').match(/key: (e2e-examples-\S+)/)?.[1] ?? '';
    for (const f of outside) expect(key).toContain(f.sha256);
  });

  it('never commits them', () => {
    expect(readFileSync('.gitignore', 'utf8')).toMatch(/^\.cache\/e2e-examples\/$/m);
  });
});
