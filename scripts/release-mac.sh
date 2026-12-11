#!/usr/bin/env bash
# Mac release: scripts/release-mac.sh 2.0.6 "• novinka 1\n• novinka 2"
# Bumps package.json + version.json, commits and pushes. The repository is private and over its Git LFS budget,
# so the DMG/ZIP are NOT committed: .github/workflows/mac.yml builds them (scripts/build-mac.sh) and publishes
# the GitHub Release v<ver>; the app updates from releases/latest through the API (token in src/main.js).
set -euo pipefail
VER="$1"; NOTES="${2:-}"
cd "$(dirname "$0")/.."
python3 - "$VER" "$NOTES" <<'PY'
import json, sys
ver, notes = sys.argv[1], sys.argv[2].replace('\\n', '\n')
d = json.load(open('package.json')); d['version'] = ver
json.dump(d, open('package.json', 'w'), indent=2, ensure_ascii=False); open('package.json', 'a').write('\n')
v = json.load(open('version.json')); v['version'] = ver
if notes: v['notes'] = notes
base = 'https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/download/v' + ver + '/Timecode-Logger-'
v['zip'] = {'x64': base + 'Intel.zip', 'arm64': base + 'AppleSilicon.zip'}
json.dump(v, open('version.json', 'w'), ensure_ascii=False, indent=2)
PY
git add -A src scripts .github package.json version.json download/INSTALACIA.txt
git commit -qm "Mac $VER" -m "${COMMIT_BODY:-}" || true
git push origin main 2>&1 | tail -1 || (git pull -q --rebase origin main && git push origin main 2>&1 | tail -1)
echo "pushed $VER – GitHub Actions (mac.yml) builds the DMG/ZIP and publishes release v$VER (about 5–8 min)"
