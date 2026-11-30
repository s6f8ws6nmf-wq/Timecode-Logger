// Packages the macOS app per architecture; bundles that architecture's helper binaries
// (offline speech-to-text: whisper-server, sharing: cloudflared) from vendor/.
const { execSync } = require('child_process');
const fs = require('fs');
for (const arch of ['x64', 'arm64']) {
  const extra = [`vendor/whisper/whisper-server-${arch}`, `vendor/cloudflared/cloudflared-${arch}`, 'vendor/speech/tcl-speech'].filter((f) => fs.existsSync(f));
  console.log(`[${arch}] bundling:`, extra.join(', ') || '(none)');
  const cmd = `npx electron-packager . "Timecode Logger" --platform=darwin --arch=${arch} --out=dist --overwrite ` +
    '--app-copyright="© 2026 CREATIVISION s. r. o. · info@creativision.sk" --app-bundle-id=sk.timecodelogger.app --icon=build/icon.icns --extend-info=build/Info.extra.plist ' +
    '--ignore=^/dist --ignore=^/build --ignore=^/download --ignore=^/vendor --ignore=^/ios --ignore=^/scripts --ignore=^/linux ' +
    extra.map((f) => `--extra-resource=${f}`).join(' ');
  execSync(cmd, { stdio: 'inherit' });
}
