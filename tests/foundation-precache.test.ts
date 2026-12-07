/**
 * The service worker must not precache the foundation-model chunks (Transformers.js is
 * ~1 MB minified, the workers pull it in): every viewer install would download them.
 * They are cached on first use instead.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');

describe('PWA precache', () => {
  it('ignores the foundation chunks and caches them at runtime', () => {
    const ignores = config.match(/globIgnores:\s*\[([^\]]*)\]/)?.[1] ?? '';
    for (const chunk of ['transformers.web-', 'tjs-engine-', 'foundation.worker-', 'foundation-eval.worker-']) {
      expect(ignores).toContain(`'**/${chunk}*.js'`);
    }
    expect(config).toMatch(/cacheName: 'foundation-chunks'/);
  });
});
