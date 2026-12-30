/**
 * Every static file vite.config.ts names for the PWA (manifest icons and the
 * extra precached assets) exists in public/, so the installed app never asks
 * for a file the build does not ship.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const config = readFileSync('vite.config.ts', 'utf8');

describe('PWA assets named in vite.config.ts', () => {
  it('manifest icons exist in public/', () => {
    const icons = [...config.matchAll(/\bsrc:\s*'([^']+)'/g)].map((m) => m[1]!);
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(existsSync(join('public', icon)), icon).toBe(true);
  });

  it('every file in public/ is precached by workbox.globPatterns, with no includeAssets copy', () => {
    // includeAssets was dropped: globPatterns already precaches public/, and
    // listing files there too put each in the precache twice.
    expect(config).not.toMatch(/includeAssets:/);
    const glob = config.match(/globPatterns:\s*\[\s*'\*\*\/\*\.\{([^}]+)\}'/)?.[1] ?? '';
    const exts = glob.split(',').map((e) => e.trim());
    expect(exts.length).toBeGreaterThan(0);
    // Files only: public/ohif (the vendored viewer, made by the build and git-ignored) is a folder.
    const files = readdirSync('public', { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);
    expect(files).toEqual(expect.arrayContaining(['favicon.svg', 'coi-serviceworker.min.js']));
    for (const f of files) expect(exts, f).toContain(f.split('.').pop());
  });
});
