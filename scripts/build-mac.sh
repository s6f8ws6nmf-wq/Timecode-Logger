#!/usr/bin/env bash
# Builds the Mac app (both archs) into out/: Timecode-Logger-{AppleSilicon,Intel}.{dmg,zip}
# Needs: node_modules (electron, @electron/packager), rcodesign, xorriso, zip. Used by .github/workflows/mac.yml.
set -euo pipefail
cd "$(dirname "$0")/.."
STAGE="${STAGE_DIR:-/tmp/tcl-stage}"; OUT="${OUT_DIR:-out}"
mkdir -p "$OUT"
rm -rf dist && npm run pack:mac 2>&1 | grep -iE "error|bundling" || true
for a in arm64 x64; do rcodesign sign "dist/Timecode Logger-darwin-$a/Timecode Logger.app" >/dev/null 2>&1 && echo "signed $a"; done
for pair in "arm64:AppleSilicon" "x64:Intel"; do
  a=${pair%%:*}; n=${pair##*:}; st="$STAGE-$a"
  rm -rf "$st"; mkdir -p "$st"; cp -a "dist/Timecode Logger-darwin-$a/Timecode Logger.app" "$st/"
  ln -sfn /Applications "$st/Applications"; cp download/INSTALACIA.txt "$st/"
  xorriso -as mkisofs -V "TIMECODE_LOGGER" -R -iso-level 3 -o "$OUT/Timecode-Logger-$n.dmg" "$st" 2>&1 | grep -iE "error|warn" || true
  rm -f "$OUT/Timecode-Logger-$n.zip"; (cd "$st" && zip -qry "$OLDPWD/$OUT/Timecode-Logger-$n.zip" "Timecode Logger.app")
  rm -rf "$st"
done
ls -la "$OUT"
