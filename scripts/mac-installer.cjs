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
const writable = path.join(staging, 'writable.dmg');
let mount;
let attached = false;
function attach(image, readOnly = false) {
  const args = ['attach', '-plist', '-nobrowse', '-noautoopen'];
  if (readOnly) args.push('-readonly');
  const mounted = execFileSync('hdiutil', [...args, image]);
  const plist = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'],
    { input: mounted, encoding: 'utf8' }));
  const point = plist['system-entities']?.find((entry) => entry['mount-point'])?.['mount-point'];
  if (!point) throw new Error('macOS did not report the mounted installer volume.');
  return point;
}
function checkLayout(file) {
  const data = fs.readFileSync(file);
  if (data.toString('ascii', 4, 8) !== 'Bud1' || !data.includes(Buffer.from('background.png')))
    throw new Error('The saved Finder layout has no background. Refresh it from an interactive macOS session.');
}
try {
  const contents = path.join(staging, 'contents');
  fs.mkdirSync(contents);
  fs.cpSync(app, path.join(contents, 'CaptainAI.app'), { recursive: true, verbatimSymlinks: true });
  fs.symlinkSync('/Applications', path.join(contents, 'Applications'));
  fs.copyFileSync(path.join(__dirname, '..', 'assets', 'icon.icns'), path.join(contents, '.VolumeIcon.icns'));
  fs.mkdirSync(path.join(contents, '.background'));
  fs.copyFileSync(path.join(__dirname, '..', 'assets', 'dmg-background.png'),
    path.join(contents, '.background', 'background.png'));
  const layout = path.join(__dirname, '..', 'assets', 'dmg-layout.dsstore');
  if (process.env.CAPTAIN_DMG_REFRESH_LAYOUT !== '1') {
    checkLayout(layout);
    fs.copyFileSync(layout, path.join(contents, '.DS_Store'));
  }
  execFileSync('hdiutil', [
    'create', '-volname', 'CaptainAI', '-srcfolder', contents,
    '-fs', 'HFS+', '-format', 'UDRW', '-ov', writable,
  ], { stdio: 'inherit' });
  mount = attach(writable);
  attached = true;
  execFileSync('xcrun', ['SetFile', '-a', 'C', mount]);
  const refresh = process.env.CAPTAIN_DMG_REFRESH_LAYOUT === '1';
  if (refresh)
    execFileSync('osascript', [path.join(__dirname, 'dmg-layout.applescript'), mount], { stdio: 'inherit' });
  if (!fs.existsSync(path.join(mount, '.DS_Store')))
    throw new Error('The mounted installer has no Finder layout.');
  execFileSync('hdiutil', ['detach', mount], { stdio: 'inherit' });
  attached = false;
  if (refresh) {
    // Finder flushes its view settings while the writable volume is detached.
    mount = attach(writable, true);
    attached = true;
    fs.copyFileSync(path.join(mount, '.DS_Store'), layout);
    checkLayout(layout);
    execFileSync('hdiutil', ['detach', mount], { stdio: 'inherit' });
    attached = false;
  }
  execFileSync('hdiutil', ['convert', writable, '-format', 'UDZO', '-ov', '-o', partial],
    { stdio: 'inherit' });
  fs.renameSync(partial, installer);
  console.log('Packaged macOS installer: ' + installer);
} finally {
  let detached = !attached;
  if (attached) {
    try { execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' }); detached = true; }
    catch { console.warn('Could not detach temporary installer volume at ' + mount); }
  }
  if (detached) fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(partial, { force: true });
}
