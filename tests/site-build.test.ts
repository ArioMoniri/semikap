/**
 * The GitHub Pages site (site/, built by scripts/build-site.mjs and deployed
 * by .github/workflows/pages.yml). The built folder must hold every file each
 * page (index.html, install.html) loads, and no page may load anything from
 * another host: no CDN, no fonts, no analytics.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGES, buildSite, loadedResources, pageProblems } from '../scripts/build-site.mjs';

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
      '<img src="i.png"><source srcset="d.svg"><video poster="p.png"><source src="v.mp4"></video><a href="https://github.com/x">x</a>';
    expect(loadedResources(html, 'url("fonts/x.woff2")')).toEqual([
      'a.css', 'f.svg', 'm.js', 'i.png', 'd.svg', 'p.png', 'v.mp4', 'fonts/x.woff2',
    ]);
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

  it('ships the licences of what it serves, and no Lottie on the home page', () => {
    expect(readFileSync(join(out, 'vendor/lottie-web-LICENSE.md'), 'utf8')).toMatch(/MIT License/);
    expect(readFileSync(join(out, 'fonts/Inter-OFL-1.1.txt'), 'utf8')).toMatch(/Open Font License/);
    expect(html()).not.toContain('lottie_light');
    expect(readFileSync(join(out, 'main.js'), 'utf8')).not.toContain('lottie');
  });

  it('gives every download button its platform mark, inline', () => {
    const icons = [...html().matchAll(/<a class="dl"[^>]*data-icon="([a-z]+)"/g)].map((m) => m[1]);
    expect(icons).toEqual(['apple', 'apple', 'windows', 'linux']);
    expect([...html().matchAll(/<svg class="dl-icon" viewBox="0 0 32 32" aria-hidden="true"><path /g)]).toHaveLength(4);
  });

  it('makes the site buttons the size of the README badges', () => {
    const svg = readFileSync(join(out, 'assets/buttons/download-linux-light.svg'), 'utf8');
    const [w, h] = /<rect [^>]*width="([\d.]+)" height="([\d.]+)"/.exec(svg)!.slice(1).map((v) => Number(v) + 1);
    expect(css()).toContain(`width: ${w}px;\n  height: ${h}px;`);
  });

  it('shows the launch video and each README picture in light and dark', () => {
    const loads = loadedResources(html());
    expect(loads).toEqual(expect.arrayContaining(['assets/video/tamias-launch-poster.png', 'assets/video/tamias-launch.mp4']));
    for (const name of ['review-ct', 'pathology-slide', 'compare', 'study-results', 'monitor']) {
      expect(loads).toEqual(expect.arrayContaining([`assets/screenshots/${name}-light.png`, `assets/screenshots/${name}-dark.png`]));
    }
  });

  it('uses none of the words the project does not use about itself', () => {
    const text = html().replace(/<[^>]+>/g, ' ').toLowerCase();
    for (const w of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) {
      expect(text).not.toContain(w);
    }
  });
});

describe('install page', () => {
  const read = (p: string) => readFileSync(join(out, p), 'utf8');
  const html = () => read('install.html');
  /** What the page loads, with the url()s of the stylesheets it links. */
  const loads = () => {
    const first = loadedResources(html());
    const css = first.filter((p) => p.endsWith('.css')).map(read).join('\n');
    return loadedResources(html(), css);
  };
  /** The site's own scripts, without the SVG namespace (a name, not a request). */
  const ownScript = (p: string) => read(p).replaceAll('http://www.w3.org/2000/svg', '');

  it('is one of the pages the build checks', () => {
    expect(PAGES).toEqual(['index.html', 'install.html']);
  });

  it('has every file it loads, its stylesheets and scripts included', () => {
    const all = loads();
    expect(all).toEqual(
      expect.arrayContaining(['style.css', 'motion.css', 'install.css', 'motion.js', 'main.js', 'install.js'])
    );
    expect(all).toEqual(expect.arrayContaining(['img/tamias-icon.svg', 'img/install-step-1.svg']));
    const missing = all.filter((p) => {
      try {
        readFileSync(join(out, p));
        return false;
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  it('loads nothing from another host, under the same policy as the home page', () => {
    expect(loads().filter((p) => /^(https?:)?\/\/|^data:/.test(p))).toEqual([]);
    const csp = (h: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(h)?.[1];
    expect(csp(html())).toBe(csp(read('index.html')));
    expect(csp(html())).toMatch(/^default-src 'self';/);
    // The page's own scripts name no other host, so their requests (the Lottie files) stay same-origin.
    for (const js of ['main.js', 'install.js', 'motion.js']) expect(ownScript(js), js).not.toMatch(/https?:\/\//);
  });

  it('reports a page that loads a file from another host', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tamias-site-bad-'));
    try {
      cpSync(out, tmp, { recursive: true });
      writeFileSync(
        join(tmp, 'install.html'),
        html().replace('<script src="install.js"></script>', '<script src="https://cdn.example.org/x.js"></script>')
      );
      writeFileSync(join(tmp, 'install.css'), read('install.css') + "\n.x { background: url('//cdn.example.org/a.png'); }");
      expect(pageProblems(tmp, 'install.html')).toEqual([
        'install.html loads https://cdn.example.org/x.js from outside the site',
        'install.html loads //cdn.example.org/a.png from outside the site',
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ships the check badge it plays and the still steps for less motion', () => {
    const check = JSON.parse(read('anim/check.json'));
    expect([check.w, check.h, check.fr, check.op]).toEqual([20, 20, 60, 16]);
    expect(check.layers.map((l: { cl: string }) => l.cl)).toEqual(['tick', 'disc']);
    for (const i of [1, 2, 3]) expect(html()).toContain(`src="img/install-step-${i}.svg"`);
    expect(read('install.css')).toMatch(/prefers-reduced-motion: reduce\)[^}]*\.demo[^}]*display: none/);
  });

  it('shares the site download buttons and their script, each with its platform target', () => {
    const targets = (h: string) => [...h.matchAll(/<a class="dl"[^>]*data-target="([a-z0-9-]+)"/g)].map((m) => m[1]);
    expect(targets(html())).toEqual(['mac-arm', 'mac-x64', 'windows', 'linux']);
    expect(targets(read('index.html'))).toEqual(['mac-arm', 'mac-x64', 'windows', 'linux']);
    // One copy of the lift and the "this one matches" ring: main.js, loaded by both pages.
    expect(html()).toContain('<script src="main.js"></script>');
    expect(html()).not.toContain('buttons.js');
    expect(read('main.js')).toContain('window.TamiasDownloads = { detect: detect, pulse: pulse }');
    expect(read('style.css')).toContain('.dl-ring {');
    expect(html()).toContain('<p class="pulse-note" id="pulse-note" aria-hidden="true"></p>');
  });

  it('picks the download from the platform alone, with no graphics card probe', () => {
    for (const js of ['main.js', 'install.js']) {
      expect(read(js), js).not.toMatch(/WEBGL_debug_renderer_info|getContext\(['"]webgl/);
    }
  });

  it('is linked from the home page, next to the download buttons', () => {
    const home = read('index.html');
    const link = home.indexOf('<a href="install.html">See how installing works</a>');
    expect(link).toBeGreaterThan(home.indexOf('<!-- buttons:end -->'));
    expect(link).toBeLessThan(home.indexOf('Other formats:'));
    expect(html()).toContain('<a href="./">');
  });

  it('uses none of the words the project does not use about itself', () => {
    const text = html().replace(/<[^>]+>/g, ' ').toLowerCase();
    for (const w of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) {
      expect(text).not.toContain(w);
    }
  });
});
