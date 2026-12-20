import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UnsavedWork from '../src/lib/state/unsaved-work';

type Mod = typeof UnsavedWork;
let m: Mod;

beforeEach(async () => {
  vi.resetModules();
  m = await import('../src/lib/state/unsaved-work');
});

function leave(): { asked: boolean } {
  const e = {
    preventDefault: vi.fn(),
    returnValue: undefined as unknown,
  } as unknown as BeforeUnloadEvent;
  m.askBeforeLeaving(e);
  return { asked: (e.preventDefault as ReturnType<typeof vi.fn>).mock.calls.length > 0 };
}

describe('asking before leaving with unsaved work (#152)', () => {
  it('does not ask when nothing is open or nothing was drawn', () => {
    expect(leave().asked).toBe(false);
    const off = m.registerWorkProbe(() => []);
    expect(leave().asked).toBe(false);
    off();
  });

  it('asks while a part was never saved, not after it is saved, and again once it changes', () => {
    let sig = 'a';
    m.registerWorkProbe(() => [{ key: 'pathology:result', signature: sig }]);
    expect(m.unsavedWork()).toEqual(['pathology:result']);
    expect(leave().asked).toBe(true);
    m.markWorkSaved('pathology:result');
    expect(leave().asked).toBe(false);
    sig = 'b';
    expect(leave().asked).toBe(true);
  });

  it('saving one part leaves the others unsaved', () => {
    m.registerWorkProbe(() => [
      { key: 'one', signature: '1' },
      { key: 'two', signature: '1' },
    ]);
    m.markWorkSaved('one');
    expect(m.unsavedWork()).toEqual(['two']);
  });

  it('a page that went away holds nothing', () => {
    const off = m.registerWorkProbe(() => [{ key: 'x', signature: '1' }]);
    off();
    expect(leave().asked).toBe(false);
  });

  it('a reload the app asked for (the update dialog said what is lost) is not asked about twice', () => {
    m.registerWorkProbe(() => [{ key: 'x', signature: '1' }]);
    m.leaveWithoutAsking();
    expect(leave().asked).toBe(false);
    expect(leave().asked).toBe(true);
  });

  it('a segmentation counts once it was edited, and its export saves it until the next edit', () => {
    expect(m.segmentationPart('s1')).toBeNull();
    m.noteSegmentationEdited('s1');
    const part = m.segmentationPart('s1')!;
    expect(part.key).toBe('segmentation:s1');
    m.registerWorkProbe(() =>
      [m.segmentationPart('s1'), m.segmentationPart('s2')].filter((p) => p !== null)
    );
    expect(m.unsavedWork()).toEqual(['segmentation:s1']);
    m.markWorkSaved(m.segmentationKey('s1'));
    expect(m.unsavedWork()).toEqual([]);
    m.noteSegmentationEdited('s1');
    expect(m.unsavedWork()).toEqual(['segmentation:s1']);
  });

  it('a change that names no segmentation touches only the segmentations open then, and their export saves them', () => {
    const probe = (ids: string[]) => () =>
      ids.map((id) => m.segmentationPart(id)).filter((p) => p !== null);
    const ids = ['s1', 's2'];
    m.registerWorkProbe(probe(ids));
    m.noteSegmentationsEdited(['s1', 's2']);
    expect(m.unsavedWork()).toEqual(['segmentation:s1', 'segmentation:s2']);
    m.markWorkSaved(m.segmentationKey('s1'), m.segmentationKey('s2'));
    expect(m.unsavedWork()).toEqual([]);
    // A segmentation added later, with nothing drawn in it, is not work.
    ids.push('s3');
    expect(m.unsavedWork()).toEqual([]);
  });

  it('a segmentation loaded from the study (DICOM-SEG, RTSTRUCT) counts as saved until it is edited', () => {
    m.registerWorkProbe(() => [m.segmentationPart('seg-from-study')].filter((p) => p !== null));
    // Filling it while it loads is not an edit.
    m.noteSegmentationEdited('seg-from-study');
    m.noteSegmentationLoaded('seg-from-study');
    expect(m.unsavedWork()).toEqual([]);
    m.noteSegmentationEdited('seg-from-study');
    expect(m.unsavedWork()).toEqual(['segmentation:seg-from-study']);
  });

  it('measurements: drawn ones count until downloaded; a label changed afterwards counts again', () => {
    const marks = [{ uid: 'a', label: '', shape: '[[0,0],[12,0]]' }];
    m.registerWorkProbe(() => [m.measurementsPart(marks)].filter((p) => p !== null));
    expect(m.unsavedWork()).toEqual(['measurements']);
    m.markWorkSaved('measurements');
    expect(m.unsavedWork()).toEqual([]);
    marks[0]!.label = 'Lesion 1';
    expect(m.unsavedWork()).toEqual(['measurements']);
  });

  it('measurements loaded from the study (SR) count as saved until they are moved or renamed', () => {
    const marks: { uid: string; label: string; shape: string; loaded?: boolean }[] = [
      { uid: 'sr1', label: 'Lesion', shape: '[[0,0],[10,0]]', loaded: true },
    ];
    m.registerWorkProbe(() => [m.measurementsPart(marks)].filter((p) => p !== null));
    expect(m.unsavedWork()).toEqual([]);
    marks[0]!.shape = '[[0,0],[14,0]]';
    expect(m.unsavedWork()).toEqual(['measurements']);
    marks[0]!.shape = '[[0,0],[10,0]]';
    expect(m.unsavedWork()).toEqual([]);
    marks.push({ uid: 'new', label: '', shape: '[[1,1],[4,1]]' });
    expect(m.unsavedWork()).toEqual(['measurements']);
  });

  it('a brush buffer has a signature only when something is painted, and it follows the strokes', () => {
    const buf = new Uint8Array(64);
    expect(m.bufferSignature(buf)).toBeNull();
    buf[10] = 1;
    const a = m.bufferSignature(buf);
    buf[11] = 2;
    const b = m.bufferSignature(buf);
    expect(a).not.toBeNull();
    expect(b).not.toBe(a);
  });
});
