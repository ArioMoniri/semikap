/**
 * Check the download links in README.md and the Pages site (site/index.html,
 * site/install.html).
 *
 *   node scripts/check-downloads.mjs          # repository files only
 *   node scripts/check-downloads.mjs --assets names.txt   # also a release's asset list
 *
 * Every link of the form releases/latest/download/<asset> must name a file the
 * release workflow (.github/workflows/tauri-release.yml) uploads: its alias
 * step copies each versioned bundle, Tamias_0.21.1_x64.dmg, to a versionless
 * name, Tamias_x64.dmg, and those are what the links use. Each button in
 * site/downloads.json must be linked from every page (the other formats from
 * README.md and site/index.html), with its light and dark
 * images present, and on the site each button carries its data-target (the
 * install page rings the button for this computer by it). With --assets, each linked name must also be in the given
 * list of a release's asset names (the Pages workflow passes the latest
 * release's list; this script itself makes no network request).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The versioned file names tauri-action uploads for one release, per bundle
 * type (Tauri 2 bundler naming; the rpm uses dashes and a release number).
 */
export function bundleNames(product, version) {
  return [
    `${product}_${version}_aarch64.dmg`,
    `${product}_${version}_x64.dmg`,
    `${product}_${version}_x64-setup.exe`,
    `${product}_${version}_x64_en-US.msi`,
    `${product}_${version}_amd64.AppImage`,
    `${product}_${version}_amd64.deb`,
    `${product}-${version}-1.x86_64.rpm`,
  ];
}

/** The `sed -E 's|from|to|'` rewrites in the workflow's alias step, as JS replacers. */
function aliasRewrites(workflow) {
  const out = [];
  for (const m of workflow.matchAll(/alias=\$\(echo "\$name" \| sed -E 's\|([^|]+)\|([^|]*)\|'\)/g)) {
    out.push([new RegExp(m[1]), m[2].replace(/\\(\d)/g, '$$$1')]);
  }
  if (out.length === 0) throw new Error('no alias rewrites found in the release workflow');
  return out;
}

/** The versionless names the alias step makes from one release's bundles. */
export function aliasNames(workflow, product, version) {
  const rewrites = aliasRewrites(workflow);
  const names = new Set();
  for (const name of bundleNames(product, version)) {
    for (const [from, to] of rewrites) {
      const alias = name.replace(from, to);
      if (alias !== name) {
        names.add(alias);
        break;
      }
    }
  }
  return names;
}

/** The versionless names in the release notes' download table. */
export function releaseNotesNames(workflow) {
  return new Set(
    [...workflow.matchAll(/\[`([A-Za-z0-9]+_[A-Za-z0-9_.-]+)`\]\(https:\/\/github\.com\/[^)]*\/releases\/download\/[^)]*\/\1\)/g)].map(
      (m) => m[1],
    ),
  );
}

/** Asset names of every releases/latest/download link in a page, in order. */
export function latestLinks(text) {
  return [...text.matchAll(/releases\/latest\/download\/([A-Za-z0-9_.-]+?)(?=["')\s])/g)].map((m) => m[1]);
}

/** Image paths the page uses for a button, relative to the repository root. */
function buttonImages(text) {
  return [...text.matchAll(/(?:src|srcset)="([^"]*assets\/buttons\/[^"]+\.svg)"/g)].map((m) => m[1]);
}

/** The data-target of each site button, by the asset it links. */
function buttonTargets(text) {
  const out = new Map();
  for (const m of text.matchAll(/<a class="dl"[^>]*>/g)) {
    const asset = /releases\/latest\/download\/([A-Za-z0-9_.-]+)"/.exec(m[0])?.[1];
    if (asset) out.set(asset, /data-target="([^"]*)"/.exec(m[0])?.[1] ?? null);
  }
  return out;
}

/**
 * Check README.md and the site's pages against the release workflow. Returns a
 * list of problems, empty when all is well. `override` replaces file contents
 * (for tests).
 */
export function checkDownloads(root, override = {}) {
  const read = (p) => readFileSync(join(root, p), 'utf8');
  const workflow = override.workflow ?? read('.github/workflows/tauri-release.yml');
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  const product = conf.productName;
  const made = aliasNames(workflow, product, conf.version);
  const notes = releaseNotesNames(workflow);
  const downloads = JSON.parse(read('site/downloads.json'));
  const errors = [];

  for (const n of notes) if (!made.has(n)) errors.push(`release notes list ${n}, which the alias step does not make`);
  for (const n of made) if (!notes.has(n)) errors.push(`the alias step makes ${n}, which the release notes do not list`);

  const pages = {
    'README.md': { text: override.readme ?? read('README.md'), base: '', all: true },
    'site/index.html': { text: override.site ?? read('site/index.html'), base: 'site/', all: true },
    // The Mac install page shows the four buttons, not the other formats.
    'site/install.html': { text: override.install ?? read('site/install.html'), base: 'site/', all: false },
  };
  for (const d of [...downloads.primary, ...downloads.other]) {
    if (!made.has(d.asset)) errors.push(`site/downloads.json names ${d.asset}, which the release does not make`);
  }
  for (const [page, { text, base, all }] of Object.entries(pages)) {
    const wanted = (all ? [...downloads.primary, ...downloads.other] : downloads.primary).map((d) => d.asset);
    const links = latestLinks(text);
    for (const l of links) if (!made.has(l)) errors.push(`${page} links ${l}, which the release does not make`);
    for (const w of wanted) if (!links.includes(w)) errors.push(`${page} has no link to ${w}`);
    for (const img of buttonImages(text)) {
      const path = img.startsWith('assets/') ? `docs/${img}` : img.replace(/^\.?\//, '');
      if (!existsSync(join(root, path))) errors.push(`${page} uses ${img}, which does not exist (${base}${img})`);
    }
    if (!base) continue;
    const targets = buttonTargets(text);
    for (const d of downloads.primary) {
      if (!targets.has(d.asset)) continue; // reported above as a missing link
      const t = targets.get(d.asset);
      if (t === null) errors.push(`${page}: the ${d.asset} button has no data-target (want "${d.target}")`);
      else if (t !== d.target) errors.push(`${page}: the ${d.asset} button has data-target "${t}", not "${d.target}"`);
    }
  }
  for (const d of downloads.primary) {
    for (const theme of ['light', 'dark']) {
      const f = `docs/assets/buttons/${d.id}-${theme}.svg`;
      if (!existsSync(join(root, f))) errors.push(`missing button image ${f}`);
    }
  }
  return errors;
}

/**
 * Problems with a release's asset list (one name per line, as
 * `gh api repos/<repo>/releases/latest --jq '.assets[].name'` prints it):
 * the linked names it does not have.
 */
export function checkAssetList(root, listing) {
  const have = new Set(listing.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const downloads = JSON.parse(readFileSync(join(root, 'site/downloads.json'), 'utf8'));
  return [...downloads.primary, ...downloads.other]
    .map((d) => d.asset)
    .filter((n) => !have.has(n))
    .map((n) => `the release has no asset ${n}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const errors = checkDownloads(root);
  const at = process.argv.indexOf('--assets');
  if (at > 0) errors.push(...checkAssetList(root, readFileSync(process.argv[at + 1], 'utf8')));
  for (const e of errors) console.error(`check-downloads: ${e}`);
  if (errors.length) process.exit(1);
  console.log('check-downloads: README.md and the site pages link only to release asset names');
}
