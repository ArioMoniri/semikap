/**
 * The download buttons in README.md and on the Pages site (site/index.html)
 * link to releases/latest/download/<asset>. Those names only exist because the
 * release workflow's alias step strips the version from each bundle. This
 * checks the links against the names that step makes, so a renamed bundle or
 * a typo in a link fails here instead of as a 404 for someone downloading.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  aliasNames,
  checkAssetList,
  checkDownloads,
  latestLinks,
  releaseNotesNames,
} from '../scripts/check-downloads.mjs';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const workflow = read('.github/workflows/tauri-release.yml');

describe('release asset names', () => {
  it('the alias step turns each versioned bundle into the versionless name', () => {
    expect(aliasNames(workflow, 'Tamias', '0.21.1')).toEqual(
      new Set([
        'Tamias_aarch64.dmg',
        'Tamias_x64.dmg',
        'Tamias_x64-setup.exe',
        'Tamias_x64_en-US.msi',
        'Tamias_amd64.AppImage',
        'Tamias_amd64.deb',
        'Tamias_x86_64.rpm',
      ]),
    );
  });

  it('the release notes table lists the same names', () => {
    expect(releaseNotesNames(workflow)).toEqual(aliasNames(workflow, 'Tamias', '0.21.1'));
  });

  it('finds every releases/latest/download link in a page', () => {
    expect(
      latestLinks(
        '<a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64.dmg">x</a> ' +
          '[y](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.deb)',
      ),
    ).toEqual(['Tamias_x64.dmg', 'Tamias_amd64.deb']);
  });
});

describe('README and site', () => {
  it('link only to names the release makes, and every page links every button', () => {
    expect(checkDownloads(root)).toEqual([]);
  });

  it('centres the README button row and the line under it', () => {
    const readme = read('README.md');
    expect(readme).toMatch(/<p align="center">\n<!-- buttons:start[^>]*-->\n {2}<a href="[^"]+Tamias_aarch64\.dmg">/);
    expect(readme).toMatch(/<p align="center"><small>CT · MR/);
  });

  it('draws each platform mark on its button, all buttons one width', () => {
    const svg = (id: string) => read(`docs/assets/buttons/${id}-light.svg`);
    const apple = svg('download-macos-arm64');
    // How Simple Icons' Apple (16.42.0), Tux (16.42.0) and Windows (12.4.0) paths start.
    expect(apple).toContain('d="M12.152 6.896c');
    expect(svg('download-macos-x64')).toContain('d="M12.152 6.896c');
    expect(svg('download-linux')).toContain('d="M12.504 0c');
    expect(svg('download-windows')).toContain('d="M0,0H11.377V11.372H0Z');
    expect(svg('download-windows')).not.toContain('stroke-linecap');
    const widths = ['download-macos-arm64', 'download-macos-x64', 'download-windows', 'download-linux'].flatMap(
      (id) => ['light', 'dark'].map((t) => /width="(\d+)"/.exec(read(`docs/assets/buttons/${id}-${t}.svg`))?.[1]),
    );
    expect(new Set(widths).size).toBe(1);
  });

  it('reports a link to a name the release does not make', () => {
    const errors = checkDownloads(root, {
      readme: read('README.md').replace('Tamias_x64-setup.exe', 'Tamias_x64_setup.exe'),
    });
    expect(errors.join('\n')).toMatch(/README\.md links Tamias_x64_setup\.exe/);
    expect(errors.join('\n')).toMatch(/README\.md has no link to Tamias_x64-setup\.exe/);
  });

  it('checks the install page too, and each site button names its platform target', () => {
    const install = read('site/install.html');
    const errors = checkDownloads(root, {
      install: install
        .replace('Tamias_amd64.AppImage', 'Tamias_amd64.AppImg')
        .replace('data-target="mac-x64"', 'data-target="mac-arm"'),
      site: read('site/index.html').replace(' data-target="windows"', ''),
    });
    expect(errors).toEqual(
      expect.arrayContaining([
        'site/install.html links Tamias_amd64.AppImg, which the release does not make',
        'site/install.html has no link to Tamias_amd64.AppImage',
        'site/install.html: the Tamias_x64.dmg button has data-target "mac-arm", not "mac-x64"',
        'site/index.html: the Tamias_x64-setup.exe button has no data-target (want "windows")',
      ])
    );
  });

  it('reports a button image that is missing', () => {
    const errors = checkDownloads(root, {
      readme: read('README.md').replaceAll('download-linux-dark.svg', 'download-linux-night.svg'),
    });
    expect(errors.join('\n')).toMatch(/download-linux-night\.svg/);
  });
});

describe('a release asset list', () => {
  // The non-signature asset names of v0.21.1, as GitHub lists them.
  const v0211 = [
    'CT_AVM.nii.gz', 'latest.json', 'Tamias-0.21.1-1.x86_64.rpm', 'tamias-examples.zip',
    'Tamias_0.21.1_aarch64.dmg', 'Tamias_0.21.1_amd64.AppImage', 'Tamias_0.21.1_amd64.deb',
    'Tamias_0.21.1_x64-setup.exe', 'Tamias_0.21.1_x64.dmg', 'Tamias_0.21.1_x64_en-US.msi',
    'Tamias_aarch64.app.tar.gz', 'Tamias_aarch64.dmg', 'Tamias_amd64.AppImage', 'Tamias_amd64.deb',
    'Tamias_x64-setup.exe', 'Tamias_x64.app.tar.gz', 'Tamias_x64.dmg', 'Tamias_x64_en-US.msi',
    'Tamias_x86_64.rpm', 'threshold_seg.json', 'threshold_seg.onnx',
  ].join('\n');

  it('has every linked name in v0.21.1', () => {
    expect(checkAssetList(root, v0211)).toEqual([]);
  });

  it('reports a linked name the release lacks', () => {
    expect(checkAssetList(root, v0211.replace('Tamias_amd64.AppImage\n', ''))).toEqual([
      'the release has no asset Tamias_amd64.AppImage',
    ]);
  });
});
