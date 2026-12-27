/**
 * Build the GitHub Pages site into a folder (default _site/):
 *
 *   node scripts/build-site.mjs [out]
 *
 * Copies site/ and the repository files the page shows (logo, four README
 * screenshots, the favicon), then checks that every file the page loads is in
 * the folder and that none comes from another host. .github/workflows/pages.yml
 * runs this and deploys the folder.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository files the page uses, and where they go in the built folder. */
const COPIES = [
  ['public/favicon.svg', 'favicon.svg'],
  ['docs/design/logo/kit/tamias-lockup-horizontal.svg', 'assets/logo/tamias-lockup-horizontal.svg'],
  ['docs/design/logo/kit/tamias-lockup-horizontal-dark.svg', 'assets/logo/tamias-lockup-horizontal-dark.svg'],
  ['docs/assets/screenshots/readme-radiology.png', 'assets/screenshots/readme-radiology.png'],
  ['docs/assets/screenshots/readme-pathology.png', 'assets/screenshots/readme-pathology.png'],
  ['docs/assets/screenshots/readme-open-in-review.png', 'assets/screenshots/readme-open-in-review.png'],
  ['docs/assets/screenshots/readme-comparison.png', 'assets/screenshots/readme-comparison.png'],
  ['docs/assets/buttons', 'assets/buttons'],
];

/**
 * Paths a page loads (stylesheets, icons, preloads, scripts, images, picture
 * sources, CSS url()), in order. Plain <a href> links are not loads.
 */
export function loadedResources(html, css = '') {
  const out = [];
  for (const m of html.matchAll(/<(link|script|img|source)\b([^>]*)>/g)) {
    const attrs = m[2];
    const pick = (name) => new RegExp(`\\b${name}="([^"]+)"`).exec(attrs)?.[1];
    if (m[1] === 'link') {
      const href = pick('href');
      if (href) out.push(href);
    } else if (m[1] === 'source') {
      const s = pick('srcset');
      if (s) out.push(...s.split(',').map((x) => x.trim().split(/\s+/)[0]));
    } else {
      const s = pick('src');
      if (s) out.push(s);
    }
  }
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) out.push(m[1]);
  return out;
}

/** Build into `out`. Throws with every problem found. */
export function buildSite(root, out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync(join(root, 'site'), out, { recursive: true });
  for (const [from, to] of COPIES) {
    mkdirSync(dirname(join(out, to)), { recursive: true });
    cpSync(join(root, from), join(out, to), { recursive: true });
  }
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  const css = readFileSync(join(out, 'style.css'), 'utf8');
  const problems = [];
  for (const p of loadedResources(html, css)) {
    if (/^(https?:)?\/\//.test(p) || p.startsWith('data:')) problems.push(`loads ${p} from outside the site`);
    else if (!existsSync(join(out, p))) problems.push(`loads ${p}, which is not in the built site`);
  }
  // main.js plays anim/hero.json and, for each button, anim/icon-<data-icon>.json.
  const icons = [...new Set([...html.matchAll(/data-icon="([a-z]+)"/g)].map((m) => m[1]))];
  if (icons.length === 0) problems.push('no download button names its icon (data-icon)');
  for (const f of ['anim/hero.json', ...icons.map((i) => `anim/icon-${i}.json`)]) {
    try {
      JSON.parse(readFileSync(join(out, f), 'utf8'));
    } catch (e) {
      problems.push(`${f} is not JSON: ${e.message}`);
    }
  }
  if (problems.length) throw new Error(`build-site:\n  ${problems.join('\n  ')}`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const out = buildSite(root, process.argv[2] ?? join(root, '_site'));
  console.log(`build-site: wrote ${out}`);
}
