/**
 * Dropped files on WebKit: the entries API can fail (`NotFoundError: Path does
 * not exist` from FileSystemFileEntry.file() for a synthetic DataTransfer).
 * The reader falls back to item.getAsFile() and then dataTransfer.files, and
 * reports through a callback, never by rejecting, when nothing can be read.
 */
import { describe, expect, it, vi } from 'vitest';
import { collectDroppedFiles, readDroppedFiles, type DataTransferLike } from '../src/lib/fs/filesystem';

const notFound = () => new DOMException('Path does not exist', 'NotFoundError');

function file(name: string, text = name): File {
  return new File([text], name);
}

/** A file entry whose file() fails the way WebKit's does. */
function brokenEntry(name: string): FileSystemEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (_ok: (f: File) => void, err: (e: DOMException) => void) => err(notFound()),
  } as unknown as FileSystemEntry;
}

function workingEntry(f: File): FileSystemEntry {
  return {
    isFile: true,
    isDirectory: false,
    name: f.name,
    file: (ok: (f: File) => void) => ok(f),
  } as unknown as FileSystemEntry;
}

function dirEntry(name: string, children: FileSystemEntry[]): FileSystemEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let done = false;
      return {
        readEntries: (ok: (b: FileSystemEntry[]) => void) => {
          ok(done ? [] : children);
          done = true;
        },
      };
    },
  } as unknown as FileSystemEntry;
}

function transfer(
  items: Array<{ entry?: FileSystemEntry | null; file?: File | null }>,
  files: File[] = []
): DataTransferLike {
  return {
    items: Object.assign(
      items.map((it) => ({
        kind: 'file',
        webkitGetAsEntry: () => it.entry ?? null,
        getAsFile: () => it.file ?? null,
      })),
      {}
    ),
    files,
  };
}

const text = async (b: Uint8Array) => new TextDecoder().decode(b);

describe('collectDroppedFiles', () => {
  it('reads a file through getAsFile() when its entry fails with NotFoundError', async () => {
    const report = vi.fn();
    const f = file('CT_AVM.nii.gz', 'volume');
    const out = await collectDroppedFiles(transfer([{ entry: brokenEntry(f.name), file: f }]), report);
    expect(out.map((x) => x.name)).toEqual(['CT_AVM.nii.gz']);
    expect(await text(out[0]!.bytes)).toBe('volume');
    expect(report).not.toHaveBeenCalled();
  });

  it('falls back to dataTransfer.files when neither the entry nor getAsFile() gives a file', async () => {
    const report = vi.fn();
    const f = file('a.dcm');
    const out = await collectDroppedFiles(transfer([{ entry: brokenEntry('a.dcm'), file: null }], [f]), report);
    expect(out.map((x) => x.name)).toEqual(['a.dcm']);
    expect(report).not.toHaveBeenCalled();
  });

  it('still walks dropped folders when the entries API works', async () => {
    const out = await collectDroppedFiles(
      transfer([{ entry: dirEntry('series', [workingEntry(file('1.dcm')), workingEntry(file('2.dcm'))]) }]),
      vi.fn()
    );
    expect(out.map((x) => x.name)).toEqual(['1.dcm', '2.dcm']);
  });

  it('records where each file sat inside a dropped folder', async () => {
    const out = await collectDroppedFiles(
      transfer([
        { entry: workingEntry(file('slide.mrxs')) },
        { entry: dirEntry('slide', [workingEntry(file('Slidedat.ini')), dirEntry('sub', [workingEntry(file('x.dat'))])]) },
      ]),
      vi.fn()
    );
    expect(out.map((x) => x.relativePath)).toEqual(['slide.mrxs', 'slide/Slidedat.ini', 'slide/sub/x.dat']);
  });

  it('keeps the readable files of a mixed drop', async () => {
    const report = vi.fn();
    const good = file('b.dcm');
    const out = await collectDroppedFiles(
      transfer([{ entry: workingEntry(good) }, { entry: brokenEntry('c.dcm'), file: null }]),
      report
    );
    expect(out.map((x) => x.name)).toEqual(['b.dcm']);
    expect(report).toHaveBeenCalledWith('Could not read 1 of the dropped files.');
  });

  it('reports, without rejecting, when nothing can be read', async () => {
    const report = vi.fn();
    const unreadable = file('d.dcm');
    unreadable.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'));
    const out = await collectDroppedFiles(transfer([{ entry: brokenEntry('d.dcm'), file: unreadable }]), report);
    expect(out).toEqual([]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![0]).toMatch(/Could not read the dropped files/);
  });

  it('says nothing for a drop that carried no files (text, a link)', async () => {
    const report = vi.fn();
    const dt: DataTransferLike = { items: [{ kind: 'string', webkitGetAsEntry: () => null, getAsFile: () => null }], files: [] };
    expect(await collectDroppedFiles(dt, report)).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });

  it('takes what it needs from the DataTransfer before the first await', async () => {
    // Browsers empty a DataTransfer once the drop handler yields.
    let live = true;
    const f = file('e.dcm');
    const dt: DataTransferLike = {
      get items() {
        return live ? [{ kind: 'file', webkitGetAsEntry: () => brokenEntry('e.dcm'), getAsFile: () => f }] : [];
      },
      get files() {
        return live ? [f] : [];
      },
    };
    const p = collectDroppedFiles(dt, vi.fn());
    live = false;
    expect((await p).map((x) => x.name)).toEqual(['e.dcm']);
  });
});

describe('readDroppedFiles', () => {
  it('prevents the default and passes failures to the given reporter', async () => {
    const report = vi.fn();
    const preventDefault = vi.fn();
    const event = { preventDefault, dataTransfer: transfer([{ entry: brokenEntry('x'), file: null }]) } as unknown as DragEvent;
    await expect(readDroppedFiles(event, report)).resolves.toEqual([]);
    expect(preventDefault).toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
  });
});
