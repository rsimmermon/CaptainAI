// Build a drag-to-Applications disk image from the packaged macOS app.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { version } = require('../package.json');

if (process.platform !== 'darwin') throw new Error('The macOS installer must be built on macOS.');

const out = path.resolve(process.argv[2] || path.join('release', 'darwin-' + process.arch));
const app = path.join(out, 'CaptainAI.app');
if (!fs.existsSync(app)) throw new Error('Package CaptainAI.app before creating the installer.');

const installer = path.join(path.dirname(out), `CaptainAI-${version}-mac-${process.arch}.dmg`);
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'captainai-dmg-'));
const partial = installer + '.partial.dmg';
try {
  fs.cpSync(app, path.join(staging, 'CaptainAI.app'), { recursive: true, verbatimSymlinks: true });
  fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
  execFileSync('hdiutil', [
    'create', '-volname', 'CaptainAI', '-srcfolder', staging,
    '-format', 'UDZO', '-ov', partial,
  ], { stdio: 'inherit' });
  fs.renameSync(partial, installer);
  console.log('Packaged macOS installer: ' + installer);
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(partial, { force: true });
}
