#!/bin/sh
# The external programs that read non-text formats.
#
# WHAT AND WHY:
#   poppler (pdftotext, pdftoppm)  the PDF text layer and page rendering
#   tesseract + languages          recognition of images and scans
#   ffmpeg                         audio and video transcription
#   imagemagick (magick)           image preparation for Florence-2
#
# WHY THEY ARE NOT EMBEDDED INTO THE BINARY the way the models are:
# tesseract with its language set weighs hundreds of megabytes, and most
# people already have ffmpeg and poppler. Embedding would bloat the
# binary for something a single command installs.
#
# WHY IT IS NOT FATAL: without them text, Markdown, CSV, HTML and PDFs
# with a text layer still work, i.e. the essentials. So the script
# always exits successfully, but says out loud what is missing.
#
# AUTOMATIC INSTALLATION HAPPENS ONLY THROUGH brew: it needs no
# administrator rights. For apt and scoop the command is printed and the
# person runs it: quietly asking for a sudo password from an install
# script is impolite.
set -e

have() { command -v "$1" >/dev/null 2>&1; }

report() {
  for pair in "pdftotext:the PDF text layer" \
              "pdftoppm:rendering PDF pages for OCR" \
              "tesseract:recognition of images and scans" \
              "ffmpeg:audio and video transcription" \
              "ffprobe:audio and video duration" \
              "magick:image descriptions through Florence-2"; do
    bin=${pair%%:*}
    what=${pair#*:}
    if have "$bin"; then
      printf '  ok:      %-10s %s\n' "$bin" "$what"
    else
      printf '  MISSING: %-10s %s\n' "$bin" "$what"
    fi
  done
}

echo "external programs"
report

missing=''
have pdftotext || missing="$missing poppler"
have tesseract || missing="$missing tesseract"
have ffmpeg    || missing="$missing ffmpeg"
have ffprobe   || missing="$missing ffmpeg"   # the same package
have magick    || missing="$missing imagemagick"

[ -z "$missing" ] && { echo "  all present"; exit 0; }

echo
case "$(uname -s)" in
  Darwin)
    if have brew; then
      # tesseract-lang holds the other 60+ languages: without it only
      # English is recognised, while our default is rus+eng.
      pkgs=$(printf '%s' "$missing" | sed 's/tesseract/tesseract tesseract-lang/')
      echo "installing through brew:$pkgs"
      # 🔴 NONINTERACTIVE is mandatory: brew asks "Do you want to
      # proceed? [y/n]", and from a script that is either a hang or an
      # "Invalid input" in response to an empty stdin.
      # shellcheck disable=SC2086
      NONINTERACTIVE=1 brew install $pkgs || {
        # Most often this is a lock: brew is already installing the
        # same thing in another window. There is nothing to retry, the
        # person will finish it.
        echo "  failed — install it by hand: brew install$pkgs"
      }
    else
      echo "install it by hand: brew install$missing"
    fi
    ;;
  Linux)
    apt_pkgs=$(printf '%s' "$missing" \
      | sed 's/poppler/poppler-utils/; s/tesseract/tesseract-ocr tesseract-ocr-rus/')
    echo "install it by hand (sudo required):"
    echo "  sudo apt install$apt_pkgs"
    ;;
  *)
    echo "install it by hand: scoop install$missing"
    ;;
esac

echo
echo "result:"
report
# Success either way: without these programs most formats still read.
exit 0
