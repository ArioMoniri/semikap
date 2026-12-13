/**
 * Downloads keep their object URL alive long enough for WebKit (ported from the released
 * line, v0.16.2 commits 48bb503 and 8582ce5; this app's downloadBlob(name, blob) and
 * downloadText(name, text, type, options) are kept as they are).
 *
 * WebKit (Safari, and the desktop app's web view on macOS and Linux) hands a blob download
 * to its native download handler after click() returns. Revoking the URL straight after
 * click() cancels that download, so the URL is revoked a minute later instead.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob, downloadText } from '../src/lib/ui/download';

interface FakeAnchor {
  href: string;
  download: string;
  click: ReturnType<typeof vi.fn>;
}

function stubBrowser() {
  const anchors: FakeAnchor[] = [];
  const blobs: Blob[] = [];
  const revoke = vi.fn();
  // The URL must still be live when the anchor is clicked.
  const liveAtClick: boolean[] = [];
  vi.stubGlobal('document', {
    createElement: () => {
      const a: FakeAnchor = {
        href: '',
        download: '',
        click: vi.fn(() => liveAtClick.push(!revoke.mock.calls.some(([u]) => u === a.href))),
      };
      anchors.push(a);
      return a;
    },
  });
  vi.stubGlobal('URL', {
    createObjectURL: (b: Blob) => {
      blobs.push(b);
      return `blob:${blobs.length}`;
    },
    revokeObjectURL: revoke,
  });
  return { anchors, blobs, revoke, liveAtClick };
}

describe('downloadBlob / downloadText: the object URL is revoked late', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('saves binary and text through one anchor click each', async () => {
    const { anchors, blobs, liveAtClick } = stubBrowser();
    downloadBlob('t.zip', new Blob([new Uint8Array([80, 75, 3, 4])], { type: 'application/zip' }));
    downloadText('a.json', '{}', 'application/json');
    expect(anchors.map((a) => [a.download, a.href, a.click.mock.calls.length])).toEqual([
      ['t.zip', 'blob:1', 1],
      ['a.json', 'blob:2', 1],
    ]);
    expect(liveAtClick).toEqual([true, true]);
    expect(blobs[0]!.type).toBe('application/zip');
    expect(Array.from(new Uint8Array(await blobs[0]!.arrayBuffer()))).toEqual([80, 75, 3, 4]);
    expect(await blobs[1]!.text()).toBe('{}');
    expect(blobs[1]!.type).toBe('application/json');
  });

  it('does not revoke the URL when click() returns, only a minute later', () => {
    const { revoke } = stubBrowser();
    downloadBlob('chart.png', new Blob([new Uint8Array([0x89])], { type: 'image/png' }));
    downloadText('table.csv', 'a,b', 'text/csv', { bom: true });
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(59_999);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revoke.mock.calls).toEqual([['blob:1'], ['blob:2']]);
  });
});

describe('every download goes through the helper', () => {
  it('no other file revokes an object URL itself (the viewer bridge frees its own image URLs, not downloads)', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
      });
    const revoking = walk('src')
      .filter((f) => /URL\.revokeObjectURL\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replace(/\\/g, '/'))
      .sort();
    expect(revoking).toEqual(['src/lib/ohif/bridge.ts', 'src/lib/ui/download.ts']);
  });
});
