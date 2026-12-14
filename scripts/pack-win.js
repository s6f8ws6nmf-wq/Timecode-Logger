// Windows x64 balík: `node scripts/pack-win.js` → dist/Timecode Logger-win32-x64
const { execSync } = require('child_process');
const fs = require('fs');
const cf = 'vendor/cloudflared/cloudflared-x64.exe';
const extra = fs.existsSync(cf) ? `--extra-resource="${cf}" ` : '';
console.log('bundling:', extra || '(nič)');
execSync(`npx electron-packager . "Timecode Logger" --platform=win32 --arch=x64 --out=dist --overwrite ${extra}` +
  '--app-copyright="© 2026 CREATIVISION s. r. o. · info@creativision.sk" --icon=build/icon.ico ' +
  '--win32metadata.CompanyName="CREATIVISION s. r. o." --win32metadata.FileDescription="Timecode Logger" --win32metadata.ProductName="Timecode Logger" --win32metadata.InternalName="Timecode Logger" ' +
  '--ignore=^/dist --ignore=^/build --ignore=^/download --ignore=^/vendor --ignore=^/ios --ignore=^/scripts --ignore=^/linux --ignore=^/out --ignore=^/stage --ignore=^/\\.github', { stdio: 'inherit' });
