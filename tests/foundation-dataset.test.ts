/**
 * Labelled image sets for encoder benchmarks: a folder of images plus a CSV of
 * file,label rows (any number of classes), and closed-question VQA sets.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { imageFiles, pairImagesWithLabels, parseImageLabels, parseVqaCsv } from '../src/lib/foundation/dataset';

describe('image label CSV', () => {
  it('reads the committed toy labels', () => {
    const rows = parseImageLabels(readFileSync(new URL('../examples/foundation/images/labels.csv', import.meta.url), 'utf8'));
    expect(rows.size).toBe(24);
    expect(rows.get('left_00.png')).toBe('left');
  });

  it('accepts common header names, quotes, CRLF and a BOM', () => {
    const rows = parseImageLabels('﻿filename,class\r\n"a,1.png",pneumothorax\r\nb.png, normal \r\n');
    expect([...rows.entries()]).toEqual([
      ['a,1.png', 'pneumothorax'],
      ['b.png', 'normal'],
    ]);
  });

  it('rejects a CSV without a label column or with duplicate files', () => {
    expect(() => parseImageLabels('file,score\na.png,1\n')).toThrow(/label/);
    expect(() => parseImageLabels('file,label\na.png,x\na.png,y\n')).toThrow(/twice/);
  });
});

describe('pairing images with labels', () => {
  it('matches by file name, sorted, and reports unlabelled images', () => {
    const labels = new Map([
      ['b.png', 'normal'],
      ['a.png', 'effusion'],
      ['c.png', 'normal'],
    ]);
    const r = pairImagesWithLabels([{ name: 'c.png' }, { name: 'a.png' }, { name: 'z.png' }], labels);
    expect(r.items.map((x) => x.file.name)).toEqual(['a.png', 'c.png']);
    expect(r.labels).toEqual([0, 1]);
    expect(r.classes).toEqual(['effusion', 'normal']);
    expect(r.unlabelled).toEqual(['z.png']);
    expect(r.missingImages).toEqual(['b.png']);
  });
});

describe('image file picks', () => {
  it('keeps image files only, sorted by name', () => {
    const picked = ['b.PNG', 'labels.csv', 'a.jpg', 'c.jpeg', '.DS_Store', 'd.webp'].map((name) => ({ name }));
    expect(imageFiles(picked).map((f) => f.name)).toEqual(['a.jpg', 'b.PNG', 'c.jpeg', 'd.webp']);
    expect(imageFiles(null)).toEqual([]);
  });
});

describe('VQA CSV', () => {
  it('reads image, question, answer and optional options', () => {
    const items = parseVqaCsv('image,question,answer,options\nx.png,Is there an effusion?,yes,yes|no\ny.png,Which side?,left,\n');
    expect(items).toEqual([
      { image: 'x.png', question: 'Is there an effusion?', answer: 'yes', options: ['yes', 'no'] },
      { image: 'y.png', question: 'Which side?', answer: 'left' },
    ]);
  });
});
