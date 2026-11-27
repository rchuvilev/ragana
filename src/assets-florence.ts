// Florence-2's files, kept apart from the rest of the embedded assets.
//
// WHY A SEPARATE MODULE: `import … with { type: 'file' }` is resolved
// when the MODULE loads, not when the value is used. While these nine
// imports sat in src/assets.ts, every run needed 275 MB of weights
// present on disk — including a plain search that never touches them,
// and including the npx package, whose first run would have cost
// 388 MB instead of the 113 MB the embedder actually needs.
//
// Only src/vision.ts imports this, and src/extract.ts imports vision
// dynamically, so nothing here is resolved unless --ocr florence or an
// image description is actually asked for.
//
// Florence-2: table recognition and image descriptions. 265 MB in four
// parts — an autoregressive model noticeably slower than tesseract,
// which is why it is used on demand rather than instead of it.

import flVision from '../models/florence-2-base/onnx/vision_encoder_quantized.onnx' with { type: 'file' };
import flDecoder from '../models/florence-2-base/onnx/decoder_model_merged_quantized.onnx' with { type: 'file' };
import flEncoder from '../models/florence-2-base/onnx/encoder_model_quantized.onnx' with { type: 'file' };
import flEmbed from '../models/florence-2-base/onnx/embed_tokens_quantized.onnx' with { type: 'file' };
import flConfig from '../models/florence-2-base/config.json' with { type: 'file' };
import flGenConfig from '../models/florence-2-base/generation_config.json' with { type: 'file' };
import flPreproc from '../models/florence-2-base/preprocessor_config.json' with { type: 'file' };
import flTokenizer from '../models/florence-2-base/tokenizer.json' with { type: 'file' };
import flTokenizerCfg from '../models/florence-2-base/tokenizer_config.json' with { type: 'file' };

/** Florence-2 files — the keys match the paths Transformers.js requests. */
export const FLORENCE_FILES: Record<string, string> = {
  'onnx/vision_encoder_quantized.onnx': flVision,
  'onnx/decoder_model_merged_quantized.onnx': flDecoder,
  'onnx/encoder_model_quantized.onnx': flEncoder,
  'onnx/embed_tokens_quantized.onnx': flEmbed,
  'config.json': flConfig,
  'generation_config.json': flGenConfig,
  'preprocessor_config.json': flPreproc,
  'tokenizer.json': flTokenizer,
  'tokenizer_config.json': flTokenizerCfg,
};
