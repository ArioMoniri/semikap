/**
 * Release notes on the update page come from the release (latest.json's
 * notes, written in markdown). They are turned into a few safe blocks, never
 * into HTML: headings, paragraphs, lists, bold, code and https links.
 */
import { describe, expect, it } from 'vitest';
import { parseReleaseNotes } from '../src/lib/ui/release-notes';

describe('parseReleaseNotes', () => {
  it('reads headings, paragraphs and lists', () => {
    const blocks = parseReleaseNotes(
      '## What changed\n\nFirst line\nsame paragraph.\n\n- One\n* Two\n\n### Fixed\n- Three'
    );
    expect(blocks).toEqual([
      { kind: 'heading', inline: [{ kind: 'text', text: 'What changed' }] },
      { kind: 'paragraph', inline: [{ kind: 'text', text: 'First line same paragraph.' }] },
      { kind: 'list', items: [[{ kind: 'text', text: 'One' }], [{ kind: 'text', text: 'Two' }]] },
      { kind: 'heading', inline: [{ kind: 'text', text: 'Fixed' }] },
      { kind: 'list', items: [[{ kind: 'text', text: 'Three' }]] },
    ]);
  });

  it('keeps bold, code and https links; other links stay text', () => {
    const [p] = parseReleaseNotes(
      '**Fixed** the `NIfTI` menu, see [notes](https://github.com/ArioMoniri/semikap/releases) or [this](javascript:alert(1)).'
    );
    expect(p).toEqual({
      kind: 'paragraph',
      inline: [
        { kind: 'strong', text: 'Fixed' },
        { kind: 'text', text: ' the ' },
        { kind: 'code', text: 'NIfTI' },
        { kind: 'text', text: ' menu, see ' },
        { kind: 'link', text: 'notes', href: 'https://github.com/ArioMoniri/semikap/releases' },
        { kind: 'text', text: ' or ' },
        { kind: 'text', text: 'this' },
        { kind: 'text', text: '.' },
      ],
    });
  });

  it('drops HTML lines and tables, and keeps HTML-looking text as text', () => {
    const blocks = parseReleaseNotes(
      '<img src=x onerror=alert(1)>\n| a | b |\n|---|---|\n\nUse a < b & c > d.'
    );
    expect(blocks).toEqual([
      { kind: 'paragraph', inline: [{ kind: 'text', text: 'Use a < b & c > d.' }] },
    ]);
  });

  it('is empty for empty notes', () => {
    expect(parseReleaseNotes('')).toEqual([]);
    expect(parseReleaseNotes('  \n\n ')).toEqual([]);
  });
});
