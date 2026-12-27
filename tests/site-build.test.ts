/**
 * The GitHub Pages site (site/, built by scripts/build-site.mjs and deployed
 * by .github/workflows/pages.yml). The built folder must hold every file the
 * page loads, and the page must load nothing from another host: no CDN, no
 * fonts, no analytics.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSite, loadedResources } from '../scripts/build-site.mjs';

const root = join(__dirname, '..');
let out: string;

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'tamias-site-'));
  buildSite(root, out);
});
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('loadedResources', () => {
  it('finds what a page loads, not where it links', () => {
    const html =
      '<link rel="stylesheet" href="a.css"><link rel="icon" href="f.svg"><script src="m.js"></script>' +
      '<img src="i.png"><source srcset="d.svg"><a href="https://github.com/x">x</a>';
    expect(loadedResources(html, 'url("fonts/x.woff2")')).toEqual(['a.css', 'f.svg', 'm.js', 'i.png', 'd.svg', 'fonts/x.woff2']);
  });
});

describe('built site', () => {
  const html = () => readFileSync(join(out, 'index.html'), 'utf8');
  const css = () => readFileSync(join(out, 'style.css'), 'utf8');

  it('has every file the page loads', () => {
    const missing = loadedResources(html(), css()).filter((p) => {
      try {
        readFileSync(join(out, p));
        return false;
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  it('loads nothing from another host', () => {
    expect(loadedResources(html(), css()).filter((p) => /^(https?:)?\/\//.test(p))).toEqual([]);
    expect(html()).toMatch(/Content-Security-Policy" content="default-src 'self';/);
    expect(readFileSync(join(out, 'main.js'), 'utf8')).not.toMatch(/https?:\/\//);
  });

  it('ships the animations the script plays, with their licences', () => {
    for (const name of ['hero', 'icon-apple', 'icon-windows', 'icon-linux']) {
      const anim = JSON.parse(readFileSync(join(out, 'anim', `${name}.json`), 'utf8'));
      expect(anim.layers.length).toBeGreaterThan(0);
      expect(anim.op).toBeGreaterThan(anim.ip);
    }
    expect(readFileSync(join(out, 'vendor/lottie-web-LICENSE.md'), 'utf8')).toMatch(/MIT License/);
    expect(readFileSync(join(out, 'fonts/Inter-OFL-1.1.txt'), 'utf8')).toMatch(/Open Font License/);
  });

  it('gives every download button its platform mark and a lift animation that main.js plays to its end', () => {
    const icons = [...html().matchAll(/<a class="dl"[^>]*data-icon="([a-z]+)"/g)].map((m) => m[1]);
    expect(icons).toEqual(['apple', 'apple', 'windows', 'linux']);
    const liftEnd = Number(/LIFT_END = (\d+)/.exec(readFileSync(join(out, 'main.js'), 'utf8'))?.[1]);
    for (const icon of new Set(icons)) {
      const anim = JSON.parse(readFileSync(join(out, 'anim', `icon-${icon}.json`), 'utf8'));
      expect(anim.op).toBe(liftEnd + 1);
      expect([anim.w, anim.h]).toEqual([22, 22]);
    }
  });

  it('draws every pane of the Windows mark in its lift animation, the open last one too', () => {
    const anim = JSON.parse(readFileSync(join(out, 'anim/icon-windows.json'), 'utf8'));
    const panes = anim.layers[0].shapes[0].it.filter((x: { ty: string }) => x.ty === 'sh');
    expect(panes.map((x: { ks: { k: { v: number[][]; c: boolean } } }) => [x.ks.k.v.length, x.ks.k.c])).toEqual([
      [4, true], [4, true], [4, true], [4, true],
    ]);
  });

  it('makes the site buttons as wide as the README buttons', () => {
    const svgWidth = Number(/width="(\d+)"/.exec(readFileSync(join(out, 'assets/buttons/download-linux-light.svg'), 'utf8'))?.[1]);
    expect(css()).toContain(`width: ${svgWidth}px;`);
  });

  it('keeps the still hero frame inside the animation', () => {
    const anim = JSON.parse(readFileSync(join(out, 'anim/hero.json'), 'utf8'));
    const still = Number(/HERO_STILL = (\d+)/.exec(readFileSync(join(out, 'main.js'), 'utf8'))?.[1]);
    expect(still).toBeGreaterThan(anim.ip);
    expect(still).toBeLessThan(anim.op);
  });

  it('uses none of the words the project does not use about itself', () => {
    const text = html().replace(/<[^>]+>/g, ' ').toLowerCase();
    for (const w of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) {
      expect(text).not.toContain(w);
    }
  });
});
