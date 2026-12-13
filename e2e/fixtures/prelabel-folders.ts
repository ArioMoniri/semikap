import type { Page } from '@playwright/test';

/**
 * Stand-in folders on window.__fs: `add(name, files)` makes one, the next
 * showDirectoryPicker() returns the next of `queue`. `allow` caps how many
 * images may be read so far (the test lets the run go case by case).
 */
export async function fakeFolders(page: Page, opts: { picker: boolean }): Promise<void> {
  await page.addInitScript((picker: boolean) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const fs = { dirs: {} as Record<string, Map<string, Uint8Array>>, queue: [] as string[], reads: 0, allow: Infinity };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const fileHandle = (files: Map<string, Uint8Array>, name: string) => ({
      kind: 'file',
      name,
      async getFile() {
        while (fs.reads >= fs.allow) await sleep(25);
        fs.reads++;
        return new File([files.get(name)! as Uint8Array<ArrayBuffer>], name);
      },
      async createWritable() {
        const parts: Uint8Array[] = [];
        return {
          write: async (d: Uint8Array) => void parts.push(new Uint8Array(d)),
          close: async () => {
            const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
            let o = 0;
            for (const p of parts) all.set(p, (o += p.length) - p.length);
            files.set(name, all);
          },
        };
      },
    });
    const dirHandle = (name: string) => {
      const files = fs.dirs[name]!;
      return {
        kind: 'directory',
        name,
        async *values() {
          for (const n of [...files.keys()]) yield fileHandle(files, n);
        },
        async getFileHandle(n: string, o?: { create?: boolean }) {
          if (!files.has(n) && !o?.create) throw new DOMException('not found', 'NotFoundError');
          if (!files.has(n)) files.set(n, new Uint8Array());
          return fileHandle(files, n);
        },
        queryPermission: async () => 'granted',
        requestPermission: async () => 'granted',
      };
    };
    w.__fs = {
      state: fs,
      add(name: string, files: Record<string, string>) {
        const m = new Map<string, Uint8Array>();
        for (const [n, b64] of Object.entries(files)) m.set(n, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
        fs.dirs[name] = m;
      },
      read(name: string): Record<string, string> {
        const out: Record<string, string> = {};
        for (const [n, b] of fs.dirs[name] ?? []) {
          let bin = '';
          for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
          out[n] = btoa(bin);
        }
        return out;
      },
    };
    if (picker) {
      w.showDirectoryPicker = async () => {
        const next = fs.queue.shift();
        if (!next) throw new DOMException('cancelled', 'AbortError');
        return dirHandle(next);
      };
    } else {
      delete w.showDirectoryPicker;
      delete Object.getPrototypeOf(w).showDirectoryPicker;
    }
  }, opts.picker);
}

export async function addFolder(page: Page, name: string, files: Record<string, Buffer>): Promise<void> {
  const b64 = Object.fromEntries(Object.entries(files).map(([n, b]) => [n, b.toString('base64')]));
  await page.evaluate(([n, f]) => (window as unknown as { __fs: { add(n: string, f: object): void } }).__fs.add(n, f), [name, b64] as const);
}

export async function readFolder(page: Page, name: string): Promise<Record<string, Buffer>> {
  const b64: Record<string, string> = await page.evaluate((n) => (window as unknown as { __fs: { read(n: string): Record<string, string> } }).__fs.read(n), name);
  return Object.fromEntries(Object.entries(b64).map(([n, b]) => [n, Buffer.from(b, 'base64')]));
}

export const pick = (page: Page, name: string) =>
  page.evaluate((n) => (window as unknown as { __fs: { state: { queue: string[] } } }).__fs.state.queue.push(n), name);
export const allowReads = (page: Page, n: number) =>
  page.evaluate((x) => void ((window as unknown as { __fs: { state: { allow: number } } }).__fs.state.allow = x), n);

