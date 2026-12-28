/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * Review › Segment with SAM (#153 F-12, F-25): what the busy card says while
 * a model downloads, a slice encodes or a mask is carried to the next slices;
 * Keep and Propagate while the preview is worked out; the keys of the step.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BusyView, PromptList, PropagateControls, ReadyView } from '../src/components/SamPanel';
import { segmentStepKey } from '../src/lib/sam/annotate';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('download progress shows real sizes (F-25)', () => {
  it('shows no "0.0 MB" before the first bytes, and the real size once they come', () => {
    const start = renderToStaticMarkup(
      <BusyView busy={{ stage: 'fetching', label: 'Downloading encoder…', bytesLoaded: 0 }} smoothedPct={-1} hasDeterminate={false} now={0} />
    );
    expect(text(start)).not.toMatch(/0\.0 MB/);
    const mid = renderToStaticMarkup(
      <BusyView
        busy={{ stage: 'fetching', label: 'Downloading encoder…', bytesLoaded: 12 * 1024 * 1024, bytesTotal: 128 * 1024 * 1024 }}
        smoothedPct={9}
        hasDeterminate
        now={0}
      />
    );
    expect(text(mid)).toContain('12.0 MB of 128 MB');
  });
});

describe('honest progress, time left and Cancel (F-12)', () => {
  it('a propagation says slices done of the total with a bar at that share, and can be cancelled', () => {
    const html = renderToStaticMarkup(
      <BusyView
        busy={{ stage: 'encoding', label: 'Carrying the mask to the next slices', done: 3, total: 10, startedAt: 0 }}
        smoothedPct={-1}
        hasDeterminate={false}
        now={5_000}
        onCancel={() => {}}
      />
    );
    expect(text(html)).toContain('3 of 10 slices done');
    expect(html).toMatch(/<div(?=[^>]*role="progressbar")(?=[^>]*aria-valuenow="30")[^>]*>/);
    expect(html).toMatch(/<button[^>]*>[^<]*(<[^>]+>[^<]*)*Cancel/);
    // No bar that looks full from the start.
    expect(html).not.toMatch(/aria-valuenow="100"/);
  });

  it('an encode shows the seconds it has taken and a Cancel', () => {
    const html = renderToStaticMarkup(
      <BusyView busy={{ stage: 'encoding', label: 'Encoding axial slice 29…', startedAt: 1_000 }} smoothedPct={-1} hasDeterminate={false} now={13_400} onCancel={() => {}} />
    );
    expect(text(html)).toContain('12 s');
    expect(text(html)).toContain('Cancel');
  });
});

describe('prompts are counted live and can be cleared from the viewer (F-09, F-25)', () => {
  it('lists each prompt with a remove button and a Clear for all of them', () => {
    const html = renderToStaticMarkup(
      <PromptList
        prompts={[
          { kind: 'point', xy: [10, 20], label: 1 },
          { kind: 'box', xyxy: [1, 2, 30, 40] },
        ]}
        onRemove={() => {}}
        onClear={() => {}}
      />
    );
    expect(text(html)).toContain('Prompts (2)');
    expect(html).toMatch(/aria-label="Remove prompt 1 from the viewer"/);
    expect(html).toMatch(/aria-label="Remove prompt 2 from the viewer"/);
    expect(text(html)).toContain('Clear');
  });

  it('says how to add a prompt when there is none', () => {
    const html = renderToStaticMarkup(<PromptList prompts={[]} onRemove={() => {}} onClear={() => {}} />);
    expect(text(html)).toContain('Prompts (0)');
    expect(text(html)).not.toContain('Clear');
    expect(text(html)).not.toMatch(/when you click Generate/);
  });
});

describe('Propagate is offered after Keep too, not only while a preview is pending (F-12)', () => {
  it('without a mask to carry, it says why and offers no button (#127 item 8: at most one disabled control)', () => {
    const html = renderToStaticMarkup(<PropagateControls onPropagate={() => {}} disabledReason="Keep a mask first" />);
    expect(buttons(html)).toEqual([]);
    expect(text(html)).toContain('Keep a mask first');
  });
});

/** The ready step of the panel with a preview on show, as SamPanel renders it. */
function ready(over: Partial<Parameters<typeof ReadyView>[0]> = {}) {
  return renderToStaticMarkup(
    <ReadyView
      modelName="SAM test"
      forget={() => {}}
      volumeLoaded
      started={{ plane: 'Axial', index: 20 }}
      onStart={() => {}}
      prompts={[{ kind: 'point', xy: [100, 100], label: 1 }]}
      onRemovePrompt={() => {}}
      onClear={() => {}}
      labels={null}
      labelValue={null}
      structures={[]}
      chosenStructure="new"
      nextStructure="Structure 1"
      newName=""
      setNewName={() => {}}
      onRename={() => {}}
      onChoose={() => {}}
      target={{ index: 1, label: 'Structure 1', color: '#e6194b' }}
      hasPreview
      previewScore={0.9}
      updating={false}
      onKeep={() => {}}
      onDiscard={() => {}}
      canPropagate
      onPropagate={() => {}}
      kept={false}
      onUndo={() => {}}
      onRedo={() => {}}
      {...over}
    />
  );
}
/** The buttons of the markup with their text and whether they are disabled. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({ text: text(m[2]!), disabled: /\sdisabled=""/.test(m[1]!) }));
const byText = (html: string, t: string) => buttons(html).filter((b) => b.text.includes(t));

describe('Keep and Propagate wait while the preview is worked out (M1, M2)', () => {
  it('on a preview that matches the prompts, Keep is offered; Propagate comes once it is kept (#127 item 8)', () => {
    const html = ready();
    expect(byText(html, 'Keep')[0]!.disabled).toBe(false);
    for (const t of ['±5 slices', '±15 slices', 'Whole volume']) expect(byText(html, t)).toEqual([]);
    expect(text(html)).toContain('Keep the preview first, then carry it to the neighbouring slices.');
  });

  it('while the preview is updated, Keep is disabled and Propagate is not offered, with the reason', () => {
    const html = ready({ updating: true });
    expect(byText(html, 'Keep')[0]!.disabled).toBe(true);
    for (const t of ['±5 slices', '±15 slices', 'Whole volume']) expect(byText(html, t)).toEqual([]);
    expect(text(html)).toContain('Wait for the preview to match the prompts.');
    expect(buttons(html).filter((b) => b.disabled)).toHaveLength(1);
  });

  it('after a Keep, with no preview, Propagate carries the kept mask', () => {
    const html = ready({ hasPreview: false, canPropagate: true, kept: true, prompts: [] });
    for (const t of ['±5 slices', '±15 slices', 'Whole volume']) expect(byText(html, t)[0]!.disabled).toBe(false);
  });

  it('started, with nothing kept yet: no disabled Propagate buttons, only the reason', () => {
    const html = ready({ hasPreview: false, canPropagate: false, prompts: [] });
    expect(buttons(html).filter((b) => b.disabled)).toEqual([]);
    expect(text(html)).toContain('Keep a mask first');
  });

  it('marks the preview as busy while it is worked out', () => {
    expect(ready({ updating: true })).toMatch(/data-busy="true"/);
    expect(ready()).not.toMatch(/data-busy="true"/);
  });
});

describe('keys of the Segment step (1 to 9, Ctrl+Z) are not taken from the Name field', () => {
  const key = (k: string, target: unknown, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
    segmentStepKey({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target, ...mods }, true, 3);
  const input = { tagName: 'INPUT' };
  const step = { tagName: 'DIV' };

  it('typing a digit or Ctrl+Z in the Name input does nothing to the label or the viewer', () => {
    for (const k of ['1', '2', '3', '9']) expect(key(k, input)).toBeNull();
    expect(key('z', input, { ctrlKey: true })).toBeNull();
    expect(key('z', input, { metaKey: true, shiftKey: true })).toBeNull();
    expect(key('y', input, { ctrlKey: true })).toBeNull();
    expect(key('1', { tagName: 'TEXTAREA' })).toBeNull();
    expect(key('1', { tagName: 'DIV', isContentEditable: true })).toBeNull();
  });

  it('elsewhere in the step, 1 to 9 choose a label and Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo and redo', () => {
    expect(key('1', step)).toEqual({ kind: 'choose', index: 0 });
    expect(key('3', step)).toEqual({ kind: 'choose', index: 2 });
    expect(key('4', step)).toBeNull();
    expect(key('z', step, { ctrlKey: true })).toEqual({ kind: 'undo' });
    expect(key('Z', step, { metaKey: true, shiftKey: true })).toEqual({ kind: 'redo' });
    expect(key('y', step, { ctrlKey: true })).toEqual({ kind: 'redo' });
    expect(key('z', step, { ctrlKey: true, altKey: true })).toBeNull();
    expect(segmentStepKey({ key: '1', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: step }, false, 3)).toBeNull();
  });
});

describe('propagation you can trust (#130)', () => {
  it('after a propagation, the slices to check are offered with Accept all and Remove from this slice on, in place of Propagate', () => {
    const html = ready({ hasPreview: false, canPropagate: true, kept: true, prompts: [], toCheck: 6 });
    expect(text(html)).toContain('6 slices to check');
    expect(byText(html, 'Accept all')).toHaveLength(1);
    expect(byText(html, 'Remove from this slice on')).toHaveLength(1);
    for (const t of ['±5 slices', '±15 slices', 'Whole volume']) expect(byText(html, t)).toEqual([]);
  });

  it('once none are left to check, Propagate comes back', () => {
    const html = ready({ hasPreview: false, canPropagate: true, kept: true, prompts: [], toCheck: 0 });
    expect(byText(html, 'Accept all')).toEqual([]);
    expect(byText(html, 'Whole volume')).toHaveLength(1);
  });

  it('the stop rule is an option, closed by default, at 3 times', () => {
    const html = renderToStaticMarkup(<PropagateControls onPropagate={() => {}} onAreaFactor={() => {}} />);
    expect(html).toMatch(/<details/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    expect(html).toMatch(/<summary[^>]*>Stop rule<\/summary>/);
    expect(html).toMatch(/type="number"[^>]*value="3"/);
    expect(text(html)).toContain('changes size more than 3 times');
  });
});
