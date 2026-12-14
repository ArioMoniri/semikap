/**
 * The command registry (src/lib/ui/commands.ts) is imported outside Vite:
 * e2e/settings.spec.ts loads it in Playwright's Node process to read the list
 * of settings. Vite turns `import url from './image.nii.gz?url'` into a URL;
 * a plain loader tries to parse the gzip as JavaScript and stops with a
 * SyntaxError. So nothing the registry loads, directly or through another
 * module, may import a file that is not source code: no image, slide or model
 * (.gz, .jpg, .png, .onnx, …) and no `?url` / `?raw` import.
 *
 * The words of an example (its id, name and credit) live in a module with no
 * such import (lib/fs/shipped-example-text.ts); the files themselves are
 * imported by lib/fs/shipped-example.ts and lib/fs/bundled-examples.ts, which
 * only components and the code that fetches the bytes load.
 *
 * vitest runs through Vite, where the bad import would work, so this test
 * walks the static import graph instead of importing the module.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SOURCE = new Set(['.ts', '.tsx']);

interface Edge {
  /** The importing file, relative to the repository. */
  from: string;
  /** The specifier as written, with any `?query`. */
  specifier: string;
  /** The file it names, relative to the repository. */
  to: string;
}

/**
 * Specifiers a module loads when it is imported: `import … from`, `import '…'`
 * and `export … from`. Left out: `import type` and `export type`, which every
 * compiler removes, and `import()`, which loads nothing until it is called.
 */
function staticSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.isTypeOnly) continue;
      if (ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly || !node.moduleSpecifier) continue;
      if (ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text);
    }
  }
  return out;
}

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();

/** The file a relative specifier names, the way the bundler resolves it. */
function resolveSpecifier(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier.split('?')[0]!);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts'), resolve(base, 'index.tsx')]) {
    if (isFile(candidate)) return candidate;
  }
  throw new Error(`${relative(ROOT, fromFile)} imports ${specifier}, which names no file`);
}

/** Every relative import reachable from `entry` without calling anything. */
function importGraph(entry: string): { files: string[]; edges: Edge[] } {
  const seen = new Set<string>();
  const edges: Edge[] = [];
  const queue = [resolve(ROOT, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of staticSpecifiers(file)) {
      // A package (react, zustand, node:fs): not a file of this repository.
      if (!specifier.startsWith('.')) continue;
      const to = resolveSpecifier(file, specifier);
      edges.push({ from: relative(ROOT, file), specifier, to: relative(ROOT, to) });
      // Only source code imports further files.
      if (SOURCE.has(extname(to)) && !specifier.includes('?')) queue.push(to);
    }
  }
  return { files: [...seen].map((f) => relative(ROOT, f)).sort(), edges };
}

/** Imports a loader that only knows TypeScript cannot take. */
const notSource = (edges: Edge[]): string[] =>
  edges.filter((e) => e.specifier.includes('?') || !SOURCE.has(extname(e.to))).map((e) => `${e.from} imports ${e.specifier}`);

describe('the command registry loads outside Vite', () => {
  it('reaches source code only: no image, slide or model file, no ?url import', () => {
    const { files, edges } = importGraph('src/lib/ui/commands.ts');
    // The walk went somewhere: the registry is not a leaf.
    expect(files.length).toBeGreaterThan(5);
    expect(files).toContain('src/lib/fs/shipped-example-text.ts');
    expect(notSource(edges)).toEqual([]);
  });

  it('does not load the modules that import the example files', () => {
    const { files } = importGraph('src/lib/ui/commands.ts');
    expect(files).not.toContain('src/lib/fs/shipped-example.ts');
    expect(files).not.toContain('src/lib/fs/bundled-examples.ts');
    expect(files).not.toContain('src/lib/fs/examples.ts');
  });

  it('the walk does see such imports where they are (so the test above can fail)', () => {
    const shipped = notSource(importGraph('src/lib/fs/shipped-example.ts').edges);
    expect(shipped.some((line) => line.includes('chest_ct.nii.gz?url'))).toBe(true);
    expect(shipped.some((line) => line.includes('.onnx?url'))).toBe(true);
    // Whatever lib/fs/bundled-examples.ts bundles (the pathology slide too) is seen the same way.
    const bundled = notSource(importGraph('src/lib/fs/bundled-examples.ts').edges);
    expect(bundled.length).toBeGreaterThan(0);
  });
});

describe('the words of the shipped example need no file', () => {
  it('lib/fs/shipped-example-text.ts imports nothing but source code', () => {
    expect(notSource(importGraph('src/lib/fs/shipped-example-text.ts').edges)).toEqual([]);
  });
});
