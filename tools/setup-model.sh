#!/bin/sh
# Downloads the models into models/ and prepares Transformers.js to run.
#
# WHY THE MODELS ARE NOT IN THE REPOSITORY: 388 MB of binary blobs, and
# three of the files (113, 98 and 94 MB) step over GitHub's hard 100 MB
# per-file limit — such a commit simply will not go through. Git LFS
# would move the same cost elsewhere: every clone would still weigh
# 400 MB for files that never change.
#
# The quantized variants are taken: e5 is 113 MB against 449 MB for
# fp32, which on a phone is the difference between "it runs" and "it
# does not fit".
set -e

DIR="${1:-models}"
# `sh tools/setup-model.sh models e5` fetches ONLY the embedder. The npm
# package uses that: Florence is 275 MB that a search never touches, and
# since it left src/assets.ts (into src/assets-florence.ts) nothing
# needs it on disk unless an image is actually described.
WANT="${2:-all}"

# Downloads the files of one model. What is already there is not
# re-downloaded: an interrupted set is completed by running it again.
#   grab <HF repository> <folder in models/> <file>...
grab() {
  repo="$1"; sub="$2"; shift 2
  base="https://huggingface.co/$repo/resolve/main"
  for f in "$@"; do
    out="$DIR/$sub/$f"
    if [ -s "$out" ]; then
      echo "  present: $f"
      continue
    fi
    mkdir -p "$(dirname "$out")"
    echo "  downloading: $f"
    curl -fsSL "$base/$f" -o "$out" || { echo "DOWNLOAD FAILED: $f"; exit 1; }
    # On some errors HuggingFace returns an html page instead of the
    # file, and such a "model file" fails obscurely later — while
    # loading the weights, not while downloading. Hence the check right
    # away, and anything broken is deleted: otherwise a repeat run would
    # see a non-empty file and skip it.
    #
    # 🔴 A "smaller than a kilobyte" threshold is not enough here: e5's
    # config.json weighs 658 B and Florence's generation_config.json
    # 297 B, and such a check failed setup on a perfectly fine file.
    # Only the weights are asked about their size.
    bad=''
    [ "$(head -c 1 "$out")" = '<' ] && bad='html instead of a file'
    case "$f" in
      *.onnx) [ "$(wc -c < "$out")" -lt 1000000 ] && bad='weights under a megabyte' ;;
    esac
    if [ -n "$bad" ]; then
      rm -f "$out"
      echo "BROKEN ($bad), deleted: $f"
      exit 1
    fi
  done
}

echo "multilingual-e5-small (113 MB) — embeddings"
grab Xenova/multilingual-e5-small multilingual-e5-small \
  config.json \
  tokenizer.json \
  tokenizer_config.json \
  special_tokens_map.json \
  onnx/model_quantized.onnx

echo
# Florence-2 is needed by `--ocr florence` and by captioning an image
# with no text, and by the COMPILED BINARY, which embeds it. It used to
# be needed by everything: while its files sat in src/assets.ts, a
# static `with { type: 'file' }` import made a fresh clone fail with
# "Cannot find module ...onnx from src/assets.ts" on any command at all.
# They now live in src/assets-florence.ts, which only src/vision.ts
# imports — so this download is skippable.
if [ "$WANT" = "e5" ]; then
  echo "Florence-2-base — SKIPPED (e5 only)"
else
  echo "Florence-2-base (275 MB) — image descriptions"
  grab onnx-community/Florence-2-base florence-2-base \
    config.json \
    generation_config.json \
    preprocessor_config.json \
    tokenizer.json \
    tokenizer_config.json \
    onnx/vision_encoder_quantized.onnx \
    onnx/decoder_model_merged_quantized.onnx \
    onnx/encoder_model_quantized.onnx \
    onnx/embed_tokens_quantized.onnx
fi

echo
echo "--- removing the native onnxruntime-node"
# Error relocating libonnxruntime.so.1: __getauxval: symbol not found
# that is a glibc symbol, and there it is musl. The web build is used
# (see src/runtime.ts), so the directory simply has to be removed.
rm -rf node_modules/onnxruntime-node && echo "removed" || echo "already gone"

echo
echo "result:"
du -sh "$DIR"/* 2>/dev/null
