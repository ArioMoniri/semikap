/** @jsxRuntime automatic */
/** @jsxImportSource react */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * #155 review: the top bar's "Back to comparison" is offered only while the
 * study it was set for is the one open, and in a narrow window it is the
 * arrow alone, still named for screen readers. The viewer is faked.
 */
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: { studyText: () => null } }));
vi.mock('../src/components/shell/useNav', () => ({ IS_MAC: false }));
// A server render reads a store's initial state, so the store is a plain object here.
const state = vi.hoisted(() => ({ viewerReady: true, viewerUnavailable: false, viewerStartFailed: false, pushError: () => {}, volume: null as unknown, returnTo: null as unknown }));
// getState / subscribe: parts of the top bar read the store in a later render (#240).
vi.mock('../src/lib/state/store', () => ({
  useAppStore: Object.assign((pick: (s: typeof state) => unknown) => pick(state), { getState: () => state, subscribe: () => () => {} }),
}));

const { StudyContext } = await import('../src/components/shell/TopBar');
const useAppStore = { getState: () => ({ setVolume: (v: unknown) => void (state.volume = v), setReturnTo: (r: unknown) => void (state.returnTo = r) }) };

const volume = (name: string) =>
  ({
    name,
    source: null,
    sourceFormat: 'nifti',
    origin: 'local',
    studyInstanceUID: 'ST',
    seriesInstanceUID: 'SE',
    displaySetInstanceUID: 'DS',
    meta: { dims: [256, 196, 41], spacing: [1.32, 1.32, 5], origin: [0, 0, 0], dtype: 'int16' },
  }) as never;
const back = { href: '#/evaluate/cmp-a/summary', label: 'Back to comparison', study: 'chest_ct.nii.gz' };

describe('the way back in the top bar (#155)', () => {
  it('is a named link while the case’s study is open, its words hidden only in a narrow window', () => {
    useAppStore.getState().setVolume(volume('chest_ct.nii.gz'));
    useAppStore.getState().setReturnTo(back);
    const html = renderToStaticMarkup(<StudyContext />);
    expect(html).toContain('href="#/evaluate/cmp-a/summary"');
    expect(html).toContain('aria-label="Back to comparison"');
    expect(html).toContain('<span class="hidden sm:inline">Back to comparison</span>');
  });

  it('is not offered when the open study is another one', () => {
    useAppStore.getState().setVolume(volume('CT_AVM.nii.gz'));
    useAppStore.getState().setReturnTo(back);
    expect(renderToStaticMarkup(<StudyContext />)).not.toContain('Back to comparison');
  });
});
