#!/usr/bin/env bash
# Builds and publishes a Mac release: scripts/release-mac.sh 1.18.0 "• novinka 1\n• novinka 2"
# Needs: node_modules (electron, @electron/packager), rcodesign, xorriso, zip, git-lfs.
set -euo pipefail
VER="$1"; NOTES="${2:-}"
cd "$(dirname "$0")/.."
STAGE="${STAGE_DIR:-/tmp/tcl-stage}"
python3 - "$VER" "$NOTES" <<'PY'
import json, sys
ver, notes = sys.argv[1], sys.argv[2].replace('\\n', '\n')
d = json.load(open('package.json')); d['version'] = ver
json.dump(d, open('package.json', 'w'), indent=2, ensure_ascii=False); open('package.json', 'a').write('\n')
v = json.load(open('version.json')); v['version'] = ver
if notes: v['notes'] = notes
json.dump(v, open('version.json', 'w'), ensure_ascii=False, indent=2)
PY
rm -rf dist && npm run pack:mac 2>&1 | grep -iE "error|bundling" || true
for a in arm64 x64; do rcodesign sign "dist/Timecode Logger-darwin-$a/Timecode Logger.app" >/dev/null 2>&1 && echo "signed $a"; done
for pair in "arm64:AppleSilicon" "x64:Intel"; do
  a=${pair%%:*}; n=${pair##*:}; st="$STAGE-$a"
  rm -rf "$st"; mkdir -p "$st"; cp -a "dist/Timecode Logger-darwin-$a/Timecode Logger.app" "$st/"
  ln -sfn /Applications "$st/Applications"; cp download/INSTALACIA.txt "$st/"
  xorriso -as mkisofs -V "TIMECODE_LOGGER" -R -iso-level 3 -o "download/Timecode-Logger-$n.dmg" "$st" 2>&1 | grep -iE "error|warn" || true
  rm -f "download/Timecode-Logger-$n.zip"; (cd "$st" && zip -qry "$OLDPWD/download/Timecode-Logger-$n.zip" "Timecode Logger.app")
  rm -rf "$st"
done
git add -A src package.json version.json download/INSTALACIA.txt download/*.dmg download/*.zip
git commit -qm "Mac $VER" -m "${COMMIT_BODY:-}" || true
git push origin main 2>&1 | tail -1 || (git pull -q --rebase origin main && git push origin main 2>&1 | tail -1)
echo "released $VER"
