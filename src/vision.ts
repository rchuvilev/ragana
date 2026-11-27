// Florence-2: text and table recognition, and image descriptions.
//
// WHY, WHEN THERE IS TESSERACT. Tesseract returns FLAT text: table
// columns congeal into mush — on a real PDF with flights it produced
// "115:2020:504h 30mNonstopRyanair". Florence-2 can do structure and,
// unlike tesseract, describes images WITHOUT text (diagrams, charts,
// photographs) where tesseract returns nothing.
//
// THE PRICE: 265 MB in int8 (vision 89 + decoder 94 + encoder 42 +
// embed 38). It is an AUTOREGRESSIVE model — it produces text token by
// token instead of recognising it in a single pass. The same
// architecture measured in this project (whisper-base): 16.4 s for
// 3.7 s of audio, x4.4 real time. Hence Florence-2 is not a
// replacement for tesseract but an on-demand complement.
//
// Tasks are specified by special prompt tokens — these are not natural
// language but fixed labels the model was trained to recognise.

import { pathToFileURL } from 'node:url';
import { FLORENCE_FILES } from './assets-florence.ts';
import { loadTransformers, serveModelFiles } from './runtime.ts';

/** The Florence-2 modes applicable to our task. */
export type VisionTask =
  | 'ocr'           // plain text
  | 'ocr_regions'   // text with block coordinates — the basis for tables
  | 'caption'       // a short description of the image
  | 'caption_long'; // a detailed description

const PROMPTS: Record<VisionTask, string> = {
  ocr: '<OCR>',
  ocr_regions: '<OCR_WITH_REGION>',
  caption: '<CAPTION>',
  caption_long: '<MORE_DETAILED_CAPTION>',
};

const MODEL_ID = 'onnx-community/Florence-2-base';

export interface VisionResult {
  task: VisionTask;
  text: string;
  /** Blocks with coordinates — only for ocr_regions. */
  regions?: Array<{ text: string; box: number[] }>;
}

let cached: Record<string, unknown> | null = null;

/**
 * Brings Florence-2 up.
 *
 * The musl workarounds live in src/runtime.ts, the single point for all
 * three models.
 */
async function loadModel(onProgress?: (n: string) => void): Promise<Record<string, unknown>> {
  if (cached) return cached;

  const lib = await loadTransformers();
  serveModelFiles(lib, 'Florence-2-base/', FLORENCE_FILES);

  const { AutoProcessor, AutoTokenizer, Florence2ForConditionalGeneration } = lib as any;

  onProgress?.('loading Florence-2 (265 MB, the first run takes longer)');
  const [processor, tokenizer, model] = await Promise.all([
    AutoProcessor.from_pretrained(MODEL_ID),
    AutoTokenizer.from_pretrained(MODEL_ID),
    Florence2ForConditionalGeneration.from_pretrained(MODEL_ID, {
      dtype: {
        embed_tokens: 'quantized',
        vision_encoder: 'quantized',
        encoder_model: 'quantized',
        decoder_model_merged: 'quantized',
      },
      device: 'wasm',
    }),
  ]);

  cached = { processor, tokenizer, model, lib };
  return cached;
}

/**
 * Runs an image through Florence-2.
 *
 * @param imagePath path to the image file
 * @param task which task to solve
 */
export async function runVision(
  imagePath: string,
  task: VisionTask = 'ocr',
  onProgress?: (n: string) => void,
): Promise<VisionResult> {
  const { processor, tokenizer, model, lib } = await loadModel(onProgress) as any;
  const { RawImage } = lib;

  onProgress?.(`Florence-2: ${task}`);

  // 🔴 RawImage.fromURL in this build fails with 'sharp_default is not
  // a function': the library imports sharp as a CommonJS module, and
  // after rewriting the imports to absolute paths (which embedding into
  // the binary requires) the interop breaks. So the image is decoded
  // here by ourselves — which also removes the native dependency on
  // sharp, something that cannot be embedded into the binary anyway.
  const image = await decodeImage(imagePath, RawImage);
  const vision = await processor(image);

  const prompts = processor.construct_prompts(PROMPTS[task]);
  const textInputs = tokenizer(prompts);

  const generated = await model.generate({
    ...textInputs,
    ...vision,
    // 1024 is enough for a page of text; more only costs time, and
    // Florence-2 is already slow because of its autoregression
    max_new_tokens: 1024,
    num_beams: 1,
    do_sample: false,
  });

  const decoded = tokenizer.batch_decode(generated, { skip_special_tokens: false })[0] ?? '';
  const parsed = processor.post_process_generation(
    decoded, PROMPTS[task], image.size,
  );

  const payload = parsed[PROMPTS[task]];

  if (task === 'ocr_regions' && payload && typeof payload === 'object') {
    const labels: string[] = payload.labels ?? [];
    const boxes: number[][] = payload.quad_boxes ?? payload.bboxes ?? [];
    return {
      task,
      text: labels.join('\n'),
      regions: labels.map((t, i) => ({ text: t, box: boxes[i] ?? [] })),
    };
  }

  return { task, text: typeof payload === 'string' ? payload.trim() : String(payload ?? '') };
}

/**
 * Decodes an image into a RawImage through the system ImageMagick.
 *
 * Raw RGB comes back: the format RawImage accepts directly. magick is
 * already required for preparing the icons and exists on most systems;
 * when it is absent the error is understandable rather than a crash
 * inside somebody else's library.
 */
async function decodeImage(path: string, RawImage: any, size = 768): Promise<any> {
  // The image is brought to the required size HERE and not in the
  // library's processor: that one calls sharp to resize, and the
  // interop breaks again. We stretch it forcibly (the ! sign) because
  // Florence-2 was trained on a square 768x768 input and does not
  // restore the aspect ratio by itself.
  const proc = Bun.spawn(
    ['magick', path, '-strip', '-colorspace', 'sRGB',
     '-resize', `${size}x${size}!`, '-depth', '8', 'rgb:-'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const raw = Buffer.from(await new Response(proc.stdout).arrayBuffer());
  if ((await proc.exited) !== 0 || raw.length === 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error(`could not read the image ${path}: ${err.slice(0, 120)}`);
  }

  // A control: the buffer length has to match size*size*3, otherwise
  // the channel layout shifts and the model receives garbage
  const expected = size * size * 3;
  if (raw.length !== expected) {
    throw new Error(`data size ${raw.length} != the expected ${expected}`);
  }

  return new RawImage(new Uint8ClampedArray(raw), size, size, 3);
}

/** Unloads the model from memory: there is no reason to keep 265 MB between commands. */
export function unloadVision(): void {
  cached = null;
}
