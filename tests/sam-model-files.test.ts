/**
 * Telling SAM model files apart when one dialog takes them all at once
 * (#127 follow-up), on the stand-in pair of examples/sam-stub/.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchSamModelFiles, missingText, type ChosenFile } from '../src/lib/sam/model-files';

const DIR = 'examples/sam-stub';
const read = (name: string, as = name): ChosenFile => ({ name: as, bytes: new Uint8Array(readFileSync(`${DIR}/${name}`)) });
const manifest = read('manifest.json');
const encoder = read('encoder.onnx');
const decoder = read('decoder.onnx');
const json = (name: string, value: unknown): ChosenFile => ({ name, bytes: new TextEncoder().encode(JSON.stringify(value)) });

describe('matchSamModelFiles', () => {
  it('takes the three files in any order', () => {
    const m = matchSamModelFiles([decoder, manifest, encoder]);
    expect(m.missing).toEqual([]);
    expect(m.manifest?.name).toBe('SAM test stub (draws the prompts)');
    expect(m.encoder).toBe(encoder.bytes);
    expect(m.decoder).toBe(decoder.bytes);
    expect(m.unused).toEqual([]);
    expect(m.problem).toBeNull();
  });

  it('matches the graphs by the names in the manifest URLs, whatever else the names say', () => {
    const stub = JSON.parse(new TextDecoder().decode(manifest.bytes));
    const named = json('sam.json', {
      ...stub,
      encoder: { ...stub.encoder, url: 'https://example.invalid/m/image_part.onnx?download=1' },
      decoder: { ...stub.decoder, url: 'https://example.invalid/m/prompt_part.onnx' },
    });
    const m = matchSamModelFiles([read('decoder.onnx', 'prompt_part.onnx'), named, read('encoder.onnx', 'Image_Part.onnx')]);
    expect(m.missing).toEqual([]);
    expect(m.encoder).not.toBeNull();
    expect(Array.from(m.encoder!.slice(0, 64))).toEqual(Array.from(encoder.bytes.slice(0, 64)));
    expect(m.decoder!.byteLength).toBe(decoder.bytes.byteLength);
  });

  it('names what is missing, and a later choice joins what is held', () => {
    const first = matchSamModelFiles([manifest, encoder]);
    expect(first.missing).toEqual(['decoder']);
    expect(missingText(first.missing)).toBe('Still needed: the decoder (.onnx).');
    const second = matchSamModelFiles([decoder], first);
    expect(second.missing).toEqual([]);
    expect(second.encoder).toBe(encoder.bytes);
  });

  it('a single graph of any name fills the one graph part still missing', () => {
    const first = matchSamModelFiles([manifest, encoder]);
    const second = matchSamModelFiles([read('decoder.onnx', 'model.onnx')], first);
    expect(second.missing).toEqual([]);
    expect(second.decoder).not.toBeNull();
  });

  it('two graphs whose names say nothing are not guessed', () => {
    const m = matchSamModelFiles([manifest, read('encoder.onnx', 'a.onnx'), read('decoder.onnx', 'b.onnx')]);
    expect(m.missing).toEqual(['encoder', 'decoder']);
    expect(m.unused).toEqual(['a.onnx', 'b.onnx']);
  });

  it('a JSON that is not a SAM manifest is refused with the reason', () => {
    const m = matchSamModelFiles([json('model.json', { kind: 'classifier' }), encoder, decoder]);
    expect(m.missing).toEqual(['manifest']);
    expect(m.problem).toBe('model.json is not a SAM manifest (expected "kind": "sam").');
    expect(m.unused).toEqual(['model.json']);
  });

  it('other files are listed as not used', () => {
    const m = matchSamModelFiles([{ name: 'notes.txt', bytes: new Uint8Array([1]) }]);
    expect(m.missing).toEqual(['manifest', 'encoder', 'decoder']);
    expect(missingText(m.missing)).toBe('Still needed: the manifest (.json), the encoder (.onnx) and the decoder (.onnx).');
    expect(m.unused).toEqual(['notes.txt']);
  });
});
