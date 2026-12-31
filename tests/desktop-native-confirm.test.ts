/**
 * #234 guard (A3): the desktop web view keeps its own window.alert and
 * window.confirm. tauri-plugin-dialog's init script replaces both, and its
 * confirm returns a Promise, which is truthy, so every "Delete profile?" or
 * "Close study?" would count as yes without an answer. Native dialogs the
 * desktop shell needs (move to Applications, allowing a DICOMweb server) are
 * shown from Rust with rfd, which injects nothing into the page.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8');

describe('no Tauri plugin replaces window.alert or window.confirm', () => {
  it('the dialog plugin is not a dependency, not in the lock file and not registered', () => {
    expect(read('src-tauri/Cargo.toml')).not.toMatch(/^tauri-plugin-dialog\s*=/m);
    expect(read('src-tauri/Cargo.lock')).not.toMatch(/name = "tauri-plugin-dialog"/);
    for (const f of readdirSync('src-tauri/src')) {
      expect(read(`src-tauri/src/${f}`), f).not.toMatch(/tauri_plugin_dialog/);
    }
    expect(JSON.parse(read('package.json')).dependencies?.['@tauri-apps/plugin-dialog']).toBeUndefined();
    expect(read('src-tauri/capabilities/default.json')).not.toMatch(/dialog:/);
  });

  it('every registered plugin is one that injects no alert or confirm', () => {
    const plugins = [...read('src-tauri/src/lib.rs').matchAll(/\.plugin\((tauri_plugin_[a-z_]+)/g)].map((m) => m[1]).sort();
    expect(plugins).toEqual(['tauri_plugin_opener', 'tauri_plugin_process', 'tauri_plugin_shell', 'tauri_plugin_updater']);
  });

  it('the DICOMweb permission is asked with rfd on every desktop platform', () => {
    const toml = read('src-tauri/Cargo.toml');
    // A dependency for every target, with GTK 3 on Linux.
    expect(toml).toMatch(/^rfd = \{ version = "0\.18", default-features = false \}$/m);
    expect(toml).toMatch(/\[target\.'cfg\(target_os = "linux"\)'\.dependencies\]\nrfd = \{ version = "0\.18", default-features = false, features = \["gtk3"\] \}/);
    expect(read('src-tauri/src/dicomweb.rs')).toMatch(/use rfd::\{AsyncMessageDialog/);
  });
});
