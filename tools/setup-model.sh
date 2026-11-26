#!/bin/sh
# Качает модели в models/ и готовит Transformers.js к запуску.
#
# ПОЧЕМУ МОДЕЛЕЙ НЕТ В РЕПОЗИТОРИИ: 388 МБ двоичных блобов, причём три
# файла (113, 98 и 94 МБ) перешагивают жёсткий лимит GitHub в 100 МБ на
# файл — такой коммит просто не уйдёт. Git LFS перенёс бы ту же стоимость
# в другое место: каждый клон всё равно весил бы 400 МБ ради файлов,
# которые не меняются никогда.
#
# Берутся квантованные варианты: e5 — 113 МБ против 449 МБ fp32, на
# телефоне это разница между «работает» и «не влезает».
set -e

DIR="${1:-models}"

# Качает файлы одной модели. Уже скачанное не перекачивает: прерванный
# набор докачивается повторным запуском.
#   grab <репозиторий HF> <папка в models/> <файл>...
grab() {
  repo="$1"; sub="$2"; shift 2
  base="https://huggingface.co/$repo/resolve/main"
  for f in "$@"; do
    out="$DIR/$sub/$f"
    if [ -s "$out" ]; then
      echo "  есть: $f"
      continue
    fi
    mkdir -p "$(dirname "$out")"
    echo "  качаю: $f"
    curl -fsSL "$base/$f" -o "$out" || { echo "НЕ СКАЧАЛОСЬ: $f"; exit 1; }
    # HuggingFace отдаёт html-страницу вместо файла при части ошибок, и
    # такой «файл модели» падает потом невнятно — на загрузке весов, а не
    # на скачивании. Поэтому проверка сразу, и битое удаляется: иначе
    # повторный запуск увидит непустой файл и пропустит его.
    #
    # 🔴 Порога «меньше килобайта» здесь мало: config.json у e5 весит
    # 658 Б, generation_config.json у Florence — 297 Б, и такая проверка
    # заваливала setup на совершенно исправном файле. Размер
    # спрашивается только с весов.
    bad=''
    [ "$(head -c 1 "$out")" = '<' ] && bad='html вместо файла'
    case "$f" in
      *.onnx) [ "$(wc -c < "$out")" -lt 1000000 ] && bad='весa меньше мегабайта' ;;
    esac
    if [ -n "$bad" ]; then
      rm -f "$out"
      echo "ИСПОРЧЕН ($bad), удалён: $f"
      exit 1
    fi
  done
}

echo "multilingual-e5-small (113 МБ) — эмбеддинги"
grab Xenova/multilingual-e5-small multilingual-e5-small \
  config.json \
  tokenizer.json \
  tokenizer_config.json \
  special_tokens_map.json \
  onnx/model_quantized.onnx

echo
# 🔴 Florence-2 нужен ДАЖЕ БЕЗ `--ocr florence`: src/assets.ts вшивает его
# статическим импортом `with { type: 'file' }`, поэтому без этих файлов не
# запускается ничего — ни --index, ни --search. Отсюда «Cannot find module
# ...onnx from src/assets.ts» на чистом клоне.
echo "Florence-2-base (275 МБ) — описание изображений"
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
echo "--- убираем native onnxruntime-node"
# Error relocating libonnxruntime.so.1: __getauxval: symbol not found
# это glibc-символ, а там musl. Используется web-сборка (см.
# src/runtime.ts), поэтому папку надо просто убрать.
rm -rf node_modules/onnxruntime-node && echo "убран" || echo "уже нет"

echo
echo "итог:"
du -sh "$DIR"/* 2>/dev/null
