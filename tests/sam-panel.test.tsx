/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * Review › Segment with SAM (#153 F-12, F-25): what the busy card says while
 * a model downloads, a slice encodes or a mask is carried to the next slices.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BusyView, PromptList, PropagateControls } from '../src/components/SamPanel';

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
  it('can be shown disabled with the reason', () => {
    const html = renderToStaticMarkup(<PropagateControls onPropagate={() => {}} disabledReason="Keep a mask first" />);
    expect((html.match(/disabled=""/g) ?? []).length).toBe(3);
    expect(text(html)).toContain('Keep a mask first');
  });
});
