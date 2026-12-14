/**
 * The service worker must not precache Transformers.js (~470 KB) or the chunk that
 * loads it: every viewer install would download them. They are cached on first use
 * or by Settings › "Make available offline" instead. The two foundation workers are
 * small (~170 KB together) and precached, so the Foundation toy demo starts offline
 * and a missing worker can never leave a call waiting forever.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');

describe('PWA precache', () => {
  const ignores = config.match(/globIgnores:\s*\[([^\]]*)\]/)?.[1] ?? '';

  it('ignores the Transformers.js chunks and caches them at runtime', () => {
    for (const chunk of ['transformers.web-', 'tjs-engine-']) {
      expect(ignores).toContain(`'**/${chunk}*.js'`);
    }
    expect(config).toMatch(/cacheName: 'foundation-chunks'/);
  });

  it('precaches the foundation workers', () => {
    expect(ignores).not.toContain('foundation.worker-');
    expect(ignores).not.toContain('foundation-eval.worker-');
  });

  it('writes the offline pack list before the service worker is generated', () => {
    expect(config).toMatch(/offlinePack\(\),\s*VitePWA\(/);
    expect(config).toContain("'offline-pack.json'");
  });
});
