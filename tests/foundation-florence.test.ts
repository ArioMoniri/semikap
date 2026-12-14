/**
 * Florence-2 (task-token encoder-decoder VLM) through Transformers.js: manifest,
 * prompts and the parsing of its location tokens. The parser follows Transformers.js'
 * Florence2Processor.post_process_generation: a box is four <loc_k> bins (k of 1000),
 * converted to pixels as (k + 0.5) / 1000 × width (x) or × height (y).
 */
import { describe, expect, it } from 'vitest';
import { parseFoundationManifest, type VlmManifest } from '../src/lib/foundation/manifest';
import { FLORENCE_TASKS, florenceObjectLabels, florencePrompt, parseFlorenceOutput } from '../src/lib/foundation/florence';
import { recommendedFoundationModels } from '../src/lib/registry/recommended';
import { selectTransformersFiles } from '../src/lib/foundation/hub';

const florence = {
  schema: 'tamias.foundation.v1',
  task: 'vlm',
  runtime: 'transformers.js',
  name: 'Florence-2 base',
  version: 'q8',
  architecture: 'florence-2',
  license: { spdx: 'MIT', name: 'MIT', nonCommercial: false, gated: false, clinicalUse: 'research-only' },
  source: { hfRepo: 'onnx-community/Florence-2-base-ft' },
  input: { kind: 'image', maxImages: 1 },
  generation: { maxNewTokens: 256, doSample: false },
  capabilities: ['caption', 'detection', 'grounding'],
};

describe('Florence-2 manifest', () => {
  it('parses a florence-2 model with caption, detection and grounding', () => {
    const m = parseFoundationManifest(florence) as VlmManifest;
    expect(m.architecture).toBe('florence-2');
    expect(m.capabilities).toEqual(['caption', 'detection', 'grounding']);
  });

  it('refuses free-form question answering for florence-2 and unknown architectures', () => {
    expect(() => parseFoundationManifest({ ...florence, capabilities: ['vqa'] })).toThrow(/capabilities/);
    expect(() => parseFoundationManifest({ ...florence, architecture: 'blip' })).toThrow(/architecture/);
  });
});

describe('Florence-2 prompts', () => {
  it('uses the task token, with the text appended for grounding', () => {
    expect(florencePrompt('<OD>')).toBe('<OD>');
    expect(florencePrompt('<DETAILED_CAPTION>')).toBe('<DETAILED_CAPTION>');
    expect(florencePrompt('<CAPTION_TO_PHRASE_GROUNDING>', 'a green car')).toBe('<CAPTION_TO_PHRASE_GROUNDING>a green car');
    expect(() => florencePrompt('<CAPTION_TO_PHRASE_GROUNDING>', '  ')).toThrow(/phrase/);
    expect(FLORENCE_TASKS.map((t) => t.token)).toEqual([
      '<CAPTION>',
      '<DETAILED_CAPTION>',
      '<MORE_DETAILED_CAPTION>',
      '<OD>',
      '<DENSE_REGION_CAPTION>',
      '<CAPTION_TO_PHRASE_GROUNDING>',
    ]);
  });
});

describe('Florence-2 output parsing', () => {
  it('reads captions as text', () => {
    expect(parseFlorenceOutput('<CAPTION>', '</s><s>A green car parked in front of a building.</s>', [640, 480])).toEqual({
      kind: 'text',
      text: 'A green car parked in front of a building.',
    });
  });

  it('reads detections: label, then four location bins per box', () => {
    const raw = '</s><s>car<loc_52><loc_333><loc_932><loc_774>door<loc_710><loc_203><loc_852><loc_701></s>';
    const out = parseFlorenceOutput('<OD>', raw, [640, 480]);
    expect(out.kind).toBe('boxes');
    if (out.kind !== 'boxes') return;
    expect(out.labels).toEqual(['car', 'door']);
    const px = (k: number, size: number) => ((k + 0.5) / 1000) * size;
    expect(out.boxes[0]).toEqual([px(52, 640), px(333, 480), px(932, 640), px(774, 480)]);
    expect(out.boxes[1]).toEqual([px(710, 640), px(203, 480), px(852, 640), px(701, 480)]);
    expect(florenceObjectLabels(out)).toEqual(['car', 'door']);
  });

  it('gives a box without its own label the previous label (grounded phrase with several boxes)', () => {
    const raw = '<s>a dog<loc_1><loc_2><loc_3><loc_4><loc_5><loc_6><loc_7><loc_8>a ball<loc_9><loc_10><loc_11><loc_12></s>';
    const out = parseFlorenceOutput('<CAPTION_TO_PHRASE_GROUNDING>', raw, [1000, 1000]);
    expect(out.kind === 'boxes' && out.labels).toEqual(['a dog', 'a dog', 'a ball']);
    expect(out.kind === 'boxes' && out.boxes.map((b) => b[0])).toEqual([1.5, 5.5, 9.5]);
  });

  it('returns no boxes for output without location tokens', () => {
    expect(parseFlorenceOutput('<OD>', '</s><s></s>', [10, 10])).toEqual({ kind: 'boxes', labels: [], boxes: [] });
  });
});

describe('Florence-2 in the recommended catalogue', () => {
  it('is listed with its MIT licence and the four Transformers.js components', () => {
    const f = recommendedFoundationModels().find((r) => r.id === 'florence-2-base-ft')!;
    expect(f).toBeDefined();
    expect(f.downloadable).toBe(true);
    expect(f.license.spdx).toBe('MIT');
    const m = f.manifest as VlmManifest;
    expect(m.architecture).toBe('florence-2');
    expect(m.capabilities).toContain('detection');
    const siblings = [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'vocab.json',
      'merges.txt',
      'added_tokens.json',
      'special_tokens_map.json',
      'README.md',
      ...['embed_tokens', 'vision_encoder', 'encoder_model', 'decoder_model_merged', 'decoder_model', 'decoder_with_past_model'].flatMap(
        (c) => [`onnx/${c}.onnx`, `onnx/${c}_quantized.onnx`, `onnx/${c}_fp16.onnx`, `onnx/${c}_q4.onnx`],
      ),
    ];
    const files = selectTransformersFiles(siblings, m.dtype!);
    expect(files.filter((x) => x.startsWith('onnx/'))).toEqual([
      'onnx/decoder_model_merged_quantized.onnx',
      'onnx/embed_tokens_quantized.onnx',
      'onnx/encoder_model_quantized.onnx',
      'onnx/vision_encoder_quantized.onnx',
    ]);
    expect(files).toContain('preprocessor_config.json');
    expect(files).not.toContain('README.md');
  });
});
