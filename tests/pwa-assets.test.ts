/**
 * Every static file vite.config.ts names for the PWA (manifest icons and the
 * extra precached assets) exists in public/, so the installed app never asks
 * for a file the build does not ship.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const config = readFileSync('vite.config.ts', 'utf8');

describe('PWA assets named in vite.config.ts', () => {
  it('manifest icons exist in public/', () => {
    const icons = [...config.matchAll(/\bsrc:\s*'([^']+)'/g)].map((m) => m[1]!);
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(existsSync(join('public', icon)), icon).toBe(true);
  });

  it('includeAssets exist in public/', () => {
    const list = config.match(/includeAssets:\s*\[([^\]]*)\]/)?.[1] ?? '';
    const assets = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets) expect(existsSync(join('public', asset)), asset).toBe(true);
  });
});
