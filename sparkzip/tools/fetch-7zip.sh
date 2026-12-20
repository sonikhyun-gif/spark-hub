#!/usr/bin/env bash
# Same as fetch-7zip.ps1, for building on Linux (needs curl + 7z/p7zip).
set -euo pipefail
OUT="${1:-engine}"
VERSION=26.06; FILE=7z2606-x64.exe
SHA256=9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec
TMP="$(mktemp -d)"
curl -sSfL -o "$TMP/$FILE" "https://github.com/ip7z/7zip/releases/download/$VERSION/$FILE"
echo "$SHA256  $TMP/$FILE" | sha256sum -c -
7z x -y "-o$TMP/x" "$TMP/$FILE" 7z.exe 7z.dll License.txt >/dev/null
mkdir -p "$OUT"
cp "$TMP/x/7z.exe" "$TMP/x/7z.dll" "$OUT/"
cp "$TMP/x/License.txt" "$OUT/License-7zip.txt"
ls -la "$OUT"
