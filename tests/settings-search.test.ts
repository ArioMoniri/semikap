import { describe, expect, it } from 'vitest';
import { searchSettings } from '../src/lib/ui/settings-search';

const ids = (q: string) => searchSettings(q).map((h) => h.id);

describe('settings search', () => {
  it('finds a row by its label', () => {
    expect(ids('theme')[0]).toBe('theme');
    expect(ids('hugging face')[0]).toBe('huggingface-token');
    expect(ids('crash')[0]).toBe('crash-reports');
  });

  it('finds a row by a keyword or an old name', () => {
    expect(ids('token')[0]).toBe('huggingface-token');
    expect(ids('dark mode')[0]).toBe('theme');
    expect(ids('audit')[0]).toBe('audit-log');
    expect(ids('webgpu')[0]).toBe('gpu');
    expect(ids('hotkeys')[0]).toBe('shortcuts');
  });

  it('finds a row by words of its description', () => {
    expect(ids('gated')).toContain('huggingface-token');
    expect(ids('weights')).toContain('model-download-folder');
  });

  it('finds every row on a page by the page or group name', () => {
    expect(ids('storage')).toEqual(
      expect.arrayContaining(['model-download-folder', 'files', 'offline', 'huggingface-token'])
    );
    expect(ids('this computer')).toContain('gpu');
  });

  it('finds the row that points to Library › Label lists', () => {
    expect(searchSettings('label schema')[0]).toMatchObject({ id: 'label-schema', place: 'labels' });
    expect(searchSettings('label lists')[0]?.id).toBe('label-schema');
  });

  it('tolerates a typo', () => {
    expect(ids('offlne')[0]).toBe('offline');
  });

  it('says where each match is', () => {
    const [hit] = searchSettings('model download folder');
    expect(hit).toMatchObject({ id: 'model-download-folder', path: 'This computer › Storage', place: 'storage' });
    expect(searchSettings('activity log')[0]).toMatchObject({ path: 'Privacy › Activity log', place: 'activity' });
  });

  it('returns nothing for an empty query or a word no setting has', () => {
    expect(searchSettings('')).toEqual([]);
    expect(searchSettings('   ')).toEqual([]);
    expect(searchSettings('zzzqqq')).toEqual([]);
  });
});
