#!/bin/sh
# Downloads the models into ~/.ragana/models/ and prepares Transformers.js
# to run. The directory is an argument because the program passes it
# (src/cli/setup.ts, `storeDir`); the default here is the same path and
# exists for a person running this script by hand.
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

DIR="${1:-$HOME/.ragana/models}"
# EVERYTHING THE PROGRAM USES IS FETCHED HERE. There used to be an
# `e5` argument that skipped the rest, from when Florence was reached
# only through a flag and whisper came from a CDN on every run —
# neither is true now, so the split only meant a machine that looked
# prepared and then went to the network mid-index.

# Downloads the files of one model. What is already there is not
# re-downloaded: an interrupted set is completed by running it again.
#   grab <HF repository> <folder under $DIR> <file>...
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

echo
# 🔴 WHISPER USED TO COME FROM A CDN ON EVERY RUN. The web build of
# Transformers.js has no filesystem cache (env.useFS = false in
# src/cli/runtime.ts), so "downloaded on first use" meant downloaded on
# every PROCESS — 77 MB per indexing run that touches a video, and
# nothing at all without a network. It is fetched here and served from
# disk like the other two; src/cli/asr.ts falls back to the CDN only
# for a size that is not on disk.
#
# `base` and only `base`: it is the default the panel starts at, and
# the three sizes together are 370 MB for a choice most people never
# make.
echo "whisper-base (77 MB) — speech transcription"
grab Xenova/whisper-base whisper-base \
  config.json \
  generation_config.json \
  preprocessor_config.json \
  tokenizer.json \
  tokenizer_config.json \
  added_tokens.json \
  special_tokens_map.json \
  normalizer.json \
  vocab.json \
  onnx/encoder_model_quantized.onnx \
  onnx/decoder_model_merged_quantized.onnx

echo
echo "--- removing the native onnxruntime-node"
# Error relocating libonnxruntime.so.1: __getauxval: symbol not found
# that is a glibc symbol, and there it is musl. The web build is used
# (see src/runtime.ts), so the directory simply has to be removed.
#
# Only a DEVELOPMENT tree reaches this now: @huggingface/transformers
# moved to devDependencies and the one file of it that runs is vendored
# (tools/vendor.sh), so an installed package never downloads those
# 288 MB in the first place. "already gone" is the normal answer there.
rm -rf node_modules/onnxruntime-node && echo "removed" || echo "already gone"

echo
echo "result:"
du -sh "$DIR"/* 2>/dev/null
