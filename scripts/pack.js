// Packages the macOS app; bundles the offline speech-to-text binaries that exist in vendor/whisper.
const { execSync } = require('child_process');
const fs = require('fs');
const extra = ['x64', 'arm64'].map((a) => `vendor/whisper/whisper-server-${a}`).filter((f) => fs.existsSync(f));
console.log('bundling:', extra.join(', ') || '(no offline transcription binaries!)');
const cmd = 'npx electron-packager . "Timecode Logger" --platform=darwin --arch=x64,arm64 --out=dist --overwrite ' +
  '--app-bundle-id=sk.timecodelogger.app --icon=build/icon.icns --extend-info=build/Info.extra.plist ' +
  '--ignore=^/dist --ignore=^/build --ignore=^/download --ignore=^/vendor --ignore=^/ios --ignore=^/scripts --ignore=^/linux ' +
  extra.map((f) => `--extra-resource=${f}`).join(' ');
execSync(cmd, { stdio: 'inherit' });
