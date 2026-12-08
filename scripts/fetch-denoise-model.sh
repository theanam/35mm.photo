#!/bin/sh
# Fetches the weights AI denoise runs: NAFNet width 32, fine-tuned for
# high-ISO camera noise, fp16 — 59 MB, published in three parts by
# https://github.com/AVGVSTVS96/denoise (MIT). The file is committed; this is
# how it was obtained, and reproduces it byte for byte: what arrives is
# checked against the SHA-256 below and refused if it differs. See
# public/models/README.md.
set -eu

SHA=20bcbdcbbd70cc8ca754f58861dfadc0eb8d32cfd7b45db1ecb2a6578401e720
BASE=https://raw.githubusercontent.com/AVGVSTVS96/denoise/main/public/model/20bcbdcb
OUT="$(cd "$(dirname "$0")/.." && pwd)/public/models/nafnet-w32-hiso-fp16.onnx"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

for part in 0 1 2; do
  curl -sSfL -o "$TMP/part$part" "$BASE/nafnet-w32-hiso-fp16.part$part"
done
cat "$TMP/part0" "$TMP/part1" "$TMP/part2" > "$TMP/model.onnx"

GOT="$(shasum -a 256 "$TMP/model.onnx" | cut -d' ' -f1)"
if [ "$GOT" != "$SHA" ]; then
  echo "checksum mismatch: got $GOT, expected $SHA" >&2
  exit 1
fi

mv "$TMP/model.onnx" "$OUT"
echo "wrote $OUT"
