/**
 * Hugging Face file selection and local-file matching. No network: only URL building,
 * Transformers.js file-name conventions and picking the right files from a folder.
 */
import { describe, expect, it } from 'vitest';
import {
  describeFetchFailure,
  isHfHost,
  hfApiUrl,
  hfResolveUrl,
  matchLocalFiles,
  requiredFiles,
  selectTransformersFiles,
} from '../src/lib/foundation/hub';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import { readFileSync } from 'node:fs';

describe('URLs', () => {
  it('resolve and API URLs stay on huggingface.co and escape path parts', () => {
    expect(hfResolveUrl('onnx-community/dinov2-small-ONNX', 'onnx/model_fp16.onnx')).toBe(
      'https://huggingface.co/onnx-community/dinov2-small-ONNX/resolve/main/onnx/model_fp16.onnx',
    );
    expect(hfResolveUrl('a/b', 'x y.json', 'v1.0')).toBe('https://huggingface.co/a/b/resolve/v1.0/x%20y.json');
    expect(hfApiUrl('a/b', 'main')).toBe('https://huggingface.co/api/models/a/b/revision/main');
    expect(() => hfResolveUrl('../evil', 'x')).toThrow(/repo/);
    expect(() => hfResolveUrl('a/b', '../x')).toThrow(/path/);
  });
});

describe('download hosts', () => {
  it('accept huggingface.co, its subdomains and the hf.co storage CDNs by suffix', () => {
    for (const h of ['huggingface.co', 'cdn-lfs.huggingface.co', 'us.aws.cdn.hf.co', 'cas-bridge.xethub.hf.co', 'HF.CO']) {
      expect(isHfHost(h), h).toBe(true);
    }
    for (const h of ['evilhuggingface.co', 'huggingface.co.evil.com', 'hf.co.evil.com', 'xhf.co', 'cdn.jsdelivr.net', '']) {
      expect(isHfHost(h), h).toBe(false);
    }
  });

  it('name the host when a redirect was blocked by the Content-Security-Policy', () => {
    const err = new TypeError('Failed to fetch');
    expect(describeFetchFailure(err, 'onnx/model.onnx', ['https://us.aws.cdn.hf.co/xet-bridge-us/abc?x=1'])).toBe(
      'Download of onnx/model.onnx was blocked: it redirected to us.aws.cdn.hf.co, which this app\'s Content-Security-Policy does not allow.',
    );
    expect(describeFetchFailure(err, 'config.json', [])).toMatch(/^Download of config.json failed: network error \(offline, or blocked by a proxy or firewall\)\. Failed to fetch$/);
    const abort = new DOMException('The user aborted a request.', 'AbortError');
    expect(describeFetchFailure(abort, 'x', [])).toBe('Download cancelled.');
  });
});

const smolvlm = [
  '.gitattributes',
  'README.md',
  'added_tokens.json',
  'chat_template.json',
  'config.json',
  'generation_config.json',
  'merges.txt',
  'model.safetensors',
  'onnx/decoder_model_merged.onnx',
  'onnx/decoder_model_merged_fp16.onnx',
  'onnx/decoder_model_merged_q4f16.onnx',
  'onnx/embed_tokens.onnx',
  'onnx/embed_tokens_q4f16.onnx',
  'onnx/vision_encoder.onnx',
  'onnx/vision_encoder_q4f16.onnx',
  'onnx/vision_encoder_quantized.onnx',
  'preprocessor_config.json',
  'processor_config.json',
  'special_tokens_map.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'vocab.json',
];

describe('Transformers.js file selection', () => {
  it('one dtype for every component', () => {
    expect(selectTransformersFiles(smolvlm, 'q4f16')).toEqual([
      'added_tokens.json',
      'chat_template.json',
      'config.json',
      'generation_config.json',
      'merges.txt',
      'onnx/decoder_model_merged_q4f16.onnx',
      'onnx/embed_tokens_q4f16.onnx',
      'onnx/vision_encoder_q4f16.onnx',
      'preprocessor_config.json',
      'processor_config.json',
      'special_tokens_map.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'vocab.json',
    ]);
  });

  it('per-component dtypes, fp32 means no suffix, and q8 maps to _quantized', () => {
    const onnx = selectTransformersFiles(smolvlm, {
      vision_encoder: 'q8',
      embed_tokens: 'fp32',
      decoder_model_merged: 'fp16',
    }).filter((f) => f.startsWith('onnx/'));
    expect(onnx).toEqual([
      'onnx/decoder_model_merged_fp16.onnx',
      'onnx/embed_tokens.onnx',
      'onnx/vision_encoder_quantized.onnx',
    ]);
  });

  it('includes external-data shards of the selected graphs only', () => {
    const files = [
      'config.json',
      'onnx/model.onnx',
      'onnx/model.onnx_data',
      'onnx/model_fp16.onnx',
      'onnx/model_fp16.onnx_data',
      'onnx/model_fp16.onnx_data_1',
    ];
    expect(selectTransformersFiles(files, 'fp16')).toEqual([
      'config.json',
      'onnx/model_fp16.onnx',
      'onnx/model_fp16.onnx_data',
      'onnx/model_fp16.onnx_data_1',
    ]);
  });

  it('names the available dtypes when the requested one is missing', () => {
    expect(() => selectTransformersFiles(smolvlm, 'bnb4')).toThrow(/decoder_model_merged.*fp16, fp32, q4f16/);
  });
});

describe('manifest file lists and local folder matching', () => {
  const toy = parseFoundationManifest(
    JSON.parse(readFileSync(new URL('../examples/foundation/toy_jepa.json', import.meta.url), 'utf8')),
  );

  it('lists the files an ort manifest needs', () => {
    expect(requiredFiles(toy)).toEqual(['toy_jepa_encoder.onnx', 'toy_jepa_predictor.onnx']);
  });

  it('matches picked files by relative path inside the picked folder, else by unique name', () => {
    const picked = [
      { name: 'toy_jepa_encoder.onnx', webkitRelativePath: 'foundation/toy_jepa_encoder.onnx' },
      { name: 'toy_jepa_predictor.onnx', webkitRelativePath: '' },
      { name: 'toy_jepa.json', webkitRelativePath: 'foundation/toy_jepa.json' },
    ];
    const r = matchLocalFiles(picked, requiredFiles(toy));
    expect(r.missing).toEqual([]);
    expect(r.matched.get('toy_jepa_encoder.onnx')).toBe(picked[0]);
    expect(r.matched.get('toy_jepa_predictor.onnx')).toBe(picked[1]);
  });

  it('reports missing and ambiguous files', () => {
    const picked = [
      { name: 'model.onnx', webkitRelativePath: 'm/a/model.onnx' },
      { name: 'model.onnx', webkitRelativePath: 'm/b/model.onnx' },
    ];
    const r = matchLocalFiles(picked, ['onnx/model.onnx', 'config.json']);
    expect(r.missing).toEqual(['onnx/model.onnx', 'config.json']);
    expect(r.ambiguous).toEqual(['onnx/model.onnx']);
  });

  it('prefers the nested path for folder picks', () => {
    const picked = [
      { name: 'model_fp16.onnx', webkitRelativePath: 'dinov2/onnx/model_fp16.onnx' },
      { name: 'config.json', webkitRelativePath: 'dinov2/config.json' },
    ];
    const r = matchLocalFiles(picked, ['onnx/model_fp16.onnx', 'config.json']);
    expect(r.missing).toEqual([]);
  });
});
