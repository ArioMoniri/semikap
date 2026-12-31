/**
 * The Tauri CLI refuses to build ("Found version mismatched Tauri packages")
 * when an npm package and its Rust crate differ in major.minor:
 * `@tauri-apps/api` ↔ `tauri`, `@tauri-apps/plugin-<x>` ↔ `tauri-plugin-<x>`.
 * Both lock files are committed, so the versions a build uses are the ones
 * checked here: package.json's range, package-lock.json and
 * src-tauri/Cargo.lock must all agree on major.minor.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(p, 'utf8');

const pkg = JSON.parse(read('package.json')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const lock = JSON.parse(read('package-lock.json')) as {
  packages: Record<string, { version?: string }>;
};
const cargoLock = read('src-tauri/Cargo.lock');
const cargoToml = read('src-tauri/Cargo.toml');

/** `name` → `version` for every [[package]] in a Cargo.lock. */
function cargoLockVersions(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const block of text.split(/^\[\[package\]\]$/m).slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    if (name && version) out.set(name, [...(out.get(name) ?? []), version]);
  }
  return out;
}

const majorMinor = (v: string) => {
  const m = /(\d+)\.(\d+)/.exec(v);
  if (!m) throw new Error(`no version in "${v}"`);
  return `${m[1]}.${m[2]}`;
};

/** npm package → crate. The CLI (`@tauri-apps/cli`) has no crate in the app. */
function crateFor(npmName: string): string | null {
  if (npmName === '@tauri-apps/api') return 'tauri';
  const plugin = /^@tauri-apps\/plugin-(.+)$/.exec(npmName)?.[1];
  return plugin ? `tauri-plugin-${plugin}` : null;
}

const declared = { ...pkg.dependencies, ...pkg.devDependencies };
const pairs = Object.keys(declared)
  .map((name) => ({ name, crate: crateFor(name) }))
  .filter((p): p is { name: string; crate: string } => p.crate !== null);
const crates = cargoLockVersions(cargoLock);

describe('Tauri npm packages and crates', () => {
  it('finds the pairs to compare', () => {
    expect(pairs.map((p) => p.name)).toEqual(
      expect.arrayContaining(['@tauri-apps/api', '@tauri-apps/plugin-updater', '@tauri-apps/plugin-process'])
    );
  });

  it('parses Cargo.lock', () => {
    expect(cargoLockVersions('[[package]]\nname = "a"\nversion = "1.2.3"\n\n[[package]]\nname = "b"\nversion = "0.1.0"\n')).toEqual(
      new Map([
        ['a', ['1.2.3']],
        ['b', ['0.1.0']],
      ])
    );
  });

  it.each(pairs)('$name and $crate agree on major.minor', ({ name, crate }) => {
    const locked = crates.get(crate);
    expect(locked, `${crate} is not in src-tauri/Cargo.lock (is it in Cargo.toml?)`).toBeDefined();
    expect(locked, `${crate} is locked at more than one version`).toHaveLength(1);
    const crateVersion = majorMinor(locked![0]!);
    const installed = lock.packages[`node_modules/${name}`]?.version;
    expect(installed, `${name} is not in package-lock.json`).toBeDefined();
    expect(majorMinor(installed!), `package-lock.json ${name}@${installed} vs Cargo.lock ${crate}@${locked![0]}`).toBe(
      crateVersion
    );
    expect(majorMinor(declared[name]!), `package.json ${name} "${declared[name]}" vs Cargo.lock ${crate}@${locked![0]}`).toBe(
      crateVersion
    );
  });

  it('every Tauri crate the app depends on has its npm package', () => {
    const direct = [...cargoToml.matchAll(/^(tauri(?:-plugin-[a-z-]+)?)\s*=/gm)].map((m) => m[1]!);
    expect(direct).toContain('tauri');
    // Plugins with no JavaScript side: the dialog that asks before a DICOMweb
    // server is allowed is opened by Rust only (src-tauri/src/dicomweb.rs).
    const rustOnly: string[] = ['tauri-plugin-dialog'];
    for (const crate of direct.filter((c) => !rustOnly.includes(c))) {
      expect(pairs.map((p) => p.crate), `${crate} has no matching @tauri-apps package in package.json`).toContain(crate);
    }
  });
});
