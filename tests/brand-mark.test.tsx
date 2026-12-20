/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrandMark } from '../src/components/shell/BrandMark';

const root = join(__dirname, '..');
const pngSize = (path: string): [number, number] => {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('brand mark (Split T)', () => {
  it('renders an inline, decorative SVG that follows the text colour', () => {
    const html = renderToStaticMarkup(<BrandMark className="h-4 w-4" />);
    expect(html).toMatch(/^<svg /);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toContain('<text');
  });

  it('ships the web icons the app references, all drawn as paths', () => {
    const favicon = readFileSync(join(root, 'public/favicon.svg'), 'utf8');
    expect(favicon).not.toContain('<text');
    expect(favicon).toContain('<path');
    expect(pngSize(join(root, 'public/apple-touch-icon.png'))).toEqual([180, 180]);
    expect(pngSize(join(root, 'public/pwa-192x192.png'))).toEqual([192, 192]);
    expect(pngSize(join(root, 'public/pwa-512x512.png'))).toEqual([512, 512]);
    expect(pngSize(join(root, 'public/pwa-maskable-512x512.png'))).toEqual([512, 512]);
    expect(existsSync(join(root, 'public/favicon.ico'))).toBe(true);
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain('href="/favicon.ico"');
    expect(html).toContain('rel="apple-touch-icon"');
    const vite = readFileSync(join(root, 'vite.config.ts'), 'utf8');
    for (const f of ['pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png']) expect(vite).toContain(f);
  });

  it('the favicon is blue on light tabs and light blue on dark ones', () => {
    const favicon = readFileSync(join(root, 'public/favicon.svg'), 'utf8');
    const style = /<style>([\s\S]*?)<\/style>/.exec(favicon)?.[1] ?? '';
    const dark = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*)\}\s*$/.exec(style);
    expect(dark, 'a prefers-color-scheme: dark rule').not.toBeNull();
    const light = style.slice(0, dark!.index);
    expect(light).toMatch(/path\s*\{\s*fill\s*:\s*#2F6FD6\s*;?\s*\}/i);
    expect(dark![1]).toMatch(/path\s*\{\s*fill\s*:\s*#4B9BFF\s*;?\s*\}/i);
    expect(favicon).not.toMatch(/prefers-color-scheme\s*:\s*light/);
  });

  it('replaced the old live-text "T" desktop icon master', () => {
    const svg = readFileSync(join(root, 'src-tauri/icons/icon.svg'), 'utf8');
    expect(svg).not.toContain('<text');
    expect(pngSize(join(root, 'src-tauri/icons/icon.png'))).toEqual([1024, 1024]);
    // The Windows icon keeps every size Explorer and the taskbar ask for, 128 px included.
    const ico = readFileSync(join(root, 'src-tauri/icons/icon.ico'));
    expect(ico.readUInt16LE(2)).toBe(1);
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i] || 256);
    expect(sizes).toEqual([16, 24, 32, 48, 64, 128, 256]);
  });
});
