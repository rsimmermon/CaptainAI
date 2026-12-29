// Assemble an unpacked, native app using the Electron distribution installed by npm.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const manifest = require('../package.json');
const source = path.dirname(require.resolve('electron/package.json'));
const mac = process.platform === 'darwin';
const out = path.resolve('release', process.platform + '-' + process.arch);
const app = mac ? path.join(out, 'CaptainAI.app') : out;
fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(source, 'dist', ...(mac ? ['Electron.app'] : [])), app, {
  recursive: true,
  verbatimSymlinks: true,
});
const resources = path.join(app, ...(mac ? ['Contents', 'Resources'] : ['resources']));
const payload = path.join(resources, 'app');
fs.mkdirSync(payload, { recursive: true });
for (const dir of ['dist', 'web']) fs.cpSync(dir, path.join(payload, dir), { recursive: true });
fs.writeFileSync(
  path.join(payload, 'package.json'),
  JSON.stringify({
    name: manifest.name,
    productName: manifest.productName,
    version: manifest.version,
    main: manifest.main,
  }),
);
if (mac) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  for (const [key, value] of [
    ['CFBundleName', 'CaptainAI'],
    ['CFBundleDisplayName', 'CaptainAI'],
    ['CFBundleIdentifier', 'app.captainai.desktop'],
  ])
    execFileSync('plutil', ['-replace', key, '-string', value, plist]);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
} else {
  const ext = process.platform === 'win32' ? '.exe' : '';
  fs.renameSync(path.join(out, 'electron' + ext), path.join(out, 'CaptainAI' + ext));
}
console.log('Packaged app: ' + app);
