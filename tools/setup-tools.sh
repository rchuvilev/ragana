#!/bin/sh
# Внешние программы, которыми читаются не-текстовые форматы.
#
# ЧТО И ЗАЧЕМ:
#   poppler (pdftotext, pdftoppm)  текстовый слой PDF и рендер страниц
#   tesseract + языки              распознавание картинок и сканов
#   ffmpeg                         расшифровка аудио и видео
#   imagemagick (magick)           подготовка картинок для Florence-2
#
# ПОЧЕМУ НЕ ВШИТЫ В БИНАРЬ, как модели: tesseract с набором языков весит
# сотни мегабайт, а ffmpeg и poppler у большинства уже стоят. Вшивание
# раздуло бы бинарь ради того, что ставится одной командой.
#
# ПОЧЕМУ НЕ ФАТАЛЬНО: без них работают текст, Markdown, CSV, HTML и PDF с
# текстовым слоем, то есть основное. Поэтому скрипт всегда завершается
# успешно, но вслух говорит, чего не хватает.
#
# СТАВИТСЯ АВТОМАТИЧЕСКИ ТОЛЬКО ЧЕРЕЗ brew: он не требует прав
# администратора. apt и scoop — команда печатается, запускает человек:
# тихо просить пароль sudo из скрипта установки неприлично.
set -e

have() { command -v "$1" >/dev/null 2>&1; }

report() {
  for pair in "pdftotext:текстовый слой PDF" \
              "pdftoppm:рендер страниц PDF для OCR" \
              "tesseract:распознавание картинок и сканов" \
              "ffmpeg:расшифровка аудио и видео" \
              "ffprobe:длительность аудио и видео" \
              "magick:описание картинок через Florence-2"; do
    bin=${pair%%:*}
    what=${pair#*:}
    if have "$bin"; then
      printf '  есть: %-10s %s\n' "$bin" "$what"
    else
      printf '  НЕТ:  %-10s %s\n' "$bin" "$what"
    fi
  done
}

echo "внешние программы"
report

missing=''
have pdftotext || missing="$missing poppler"
have tesseract || missing="$missing tesseract"
have ffmpeg    || missing="$missing ffmpeg"
have ffprobe   || missing="$missing ffmpeg"   # тот же пакет
have magick    || missing="$missing imagemagick"

[ -z "$missing" ] && { echo "  всё на месте"; exit 0; }

echo
case "$(uname -s)" in
  Darwin)
    if have brew; then
      # tesseract-lang — остальные 60+ языков: без него распознаётся
      # только английский, а значение по умолчанию у нас rus+eng.
      pkgs=$(printf '%s' "$missing" | sed 's/tesseract/tesseract tesseract-lang/')
      echo "ставлю через brew:$pkgs"
      # 🔴 NONINTERACTIVE обязателен: brew спрашивает «Do you want to
      # proceed? [y/n]», и из скрипта это либо зависание, либо
      # «Invalid input» в ответ на пустой stdin.
      # shellcheck disable=SC2086
      NONINTERACTIVE=1 brew install $pkgs || {
        # Чаще всего это блокировка: brew уже ставит то же самое в другом
        # окне. Повторять нечего, человек доведёт сам.
        echo "  не удалось — поставьте вручную: brew install$pkgs"
      }
    else
      echo "поставьте вручную: brew install$missing"
    fi
    ;;
  Linux)
    apt_pkgs=$(printf '%s' "$missing" \
      | sed 's/poppler/poppler-utils/; s/tesseract/tesseract-ocr tesseract-ocr-rus/')
    echo "поставьте вручную (нужен sudo):"
    echo "  sudo apt install$apt_pkgs"
    ;;
  *)
    echo "поставьте вручную: scoop install$missing"
    ;;
esac

echo
echo "итог:"
report
# Успех в любом случае: без этих программ основная часть форматов читается.
exit 0
