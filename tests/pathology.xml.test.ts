import { describe, expect, it } from 'vitest';
import { child, childrenNamed, parseXml } from '../src/lib/pathology/tilesources/xml';

describe('slide metadata XML reader', () => {
  it('reads elements, attributes, text, entities and CDATA, and drops prefixes', () => {
    const root = parseXml(
      '<?xml version="1.0"?><!-- note --><d:scn xmlns:d="urn:x" a=\'1\'>' +
        '<d:item id="x &amp; y" note="a > b"/><d:item id="2">A &lt;b&gt; &#65;<![CDATA[<raw>]]></d:item>' +
        '</d:scn>'
    );
    expect(root.name).toBe('scn');
    expect(root.attrs.a).toBe('1');
    const items = childrenNamed(root, 'item');
    expect(items.map((i) => i.attrs.id)).toEqual(['x & y', '2']);
    expect(items[0]!.attrs.note).toBe('a > b');
    expect(items[1]!.text).toBe('A <b> A<raw>');
    expect(child(root, 'item')?.attrs.id).toBe('x & y');
    expect(child(root, 'item', 'missing')).toBeUndefined();
  });

  it('refuses text without an element', () => {
    expect(() => parseXml('just text')).toThrow(/no element/);
  });
});
