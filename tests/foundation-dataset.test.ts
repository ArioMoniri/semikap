/**
 * Labelled image sets for encoder benchmarks: a folder of images plus a CSV of
 * file,label rows (any number of classes), and closed-question VQA sets.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  findDuplicateImages,
  imageFiles,
  pairImagesWithLabels,
  parseImageLabels,
  parseVqaCsv,
  relativePath,
} from '../src/lib/foundation/dataset';

describe('image label CSV', () => {
  it('reads the committed toy labels', () => {
    const rows = parseImageLabels(readFileSync(new URL('../examples/foundation/images/labels.csv', import.meta.url), 'utf8'));
    expect(rows.size).toBe(24);
    expect(rows.get('lung_00.png')).toBe('lung');
    expect(rows.get('bone_00.png')).toBe('bone');
    expect(rows.get('colon_00.png')).toBe('colon');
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

describe('images in subfolders', () => {
  const f = (path: string, body = path) => {
    const file = new File([body], path.split('/').pop()!);
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  };

  it('identifies images by their path inside the picked folder, so equal names in two subfolders stay apart', () => {
    const files = [f('set/x/a.png'), f('set/y/a.png'), f('set/y/b.png')];
    expect(relativePath(files[0]!)).toBe('x/a.png');
    const r = pairImagesWithLabels(files, parseImageLabels('file,label\nx/a.png,normal\ny/a.png,effusion\nb.png,normal\n'));
    expect(r.items.map((i) => i.id)).toEqual(['x/a.png', 'y/a.png', 'y/b.png']);
    expect(r.labels).toEqual([1, 0, 1]);
  });

  it('refuses a bare file name that matches images in several subfolders', () => {
    const files = [f('set/x/a.png'), f('set/y/a.png')];
    expect(() => pairImagesWithLabels(files, parseImageLabels('file,label\na.png,normal\n'))).toThrow(/several subfolders.*x\/a\.png.*y\/a\.png/);
  });

  it('finds images with identical content', async () => {
    const files = [f('s/a.png', 'same'), f('s/b.png', 'other'), f('s/c.png', 'same')];
    expect(await findDuplicateImages(files)).toEqual([['a.png', 'c.png']]);
  });
});

describe('image file picks', () => {
  it('keeps image files only, sorted by name', () => {
    const picked = ['b.PNG', 'labels.csv', 'a.jpg', 'c.jpeg', '.DS_Store', 'd.webp'].map((name) => ({ name }));
    expect(imageFiles(picked).map((f) => f.name)).toEqual(['a.jpg', 'b.PNG', 'c.jpeg', 'd.webp']);
    expect(imageFiles(null)).toEqual([]);
  });

  it('orders folder picks by path inside the folder, so clip frames in subfolders keep their order', () => {
    const picked = [
      { name: '001.png', webkitRelativePath: 'clip/b/001.png' },
      { name: '002.png', webkitRelativePath: 'clip/a/002.png' },
      { name: '001.png', webkitRelativePath: 'clip/a/001.png' },
    ];
    expect(imageFiles(picked).map(relativePath)).toEqual(['a/001.png', 'a/002.png', 'b/001.png']);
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
