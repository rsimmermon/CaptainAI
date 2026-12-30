// Assemble an unpacked, native app using the Electron distribution installed by npm.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const manifest = require('../package.json');
const distribution = path.dirname(require('electron'));
const mac = process.platform === 'darwin';
const out = path.resolve(process.argv[2] || path.join('release', process.platform + '-' + process.arch));
const app = mac ? path.join(out, 'CaptainAI.app') : out;
fs.mkdirSync(out, { recursive: true });
if (mac) fs.rmSync(app, { recursive: true, force: true });
fs.cpSync((mac ? path.resolve(distribution, '../..') : distribution), app, {
  recursive: true,
  verbatimSymlinks: true,
});
const resources = path.join(app, ...(mac ? ['Contents', 'Resources'] : ['resources']));
const payload = path.join(resources, 'app');
fs.mkdirSync(payload, { recursive: true });
for (const dir of ['dist', 'web']) fs.cpSync(dir, path.join(payload, dir), { recursive: true });
fs.copyFileSync('scripts/git-receiver.cjs', path.join(resources, 'git-receiver.cjs'));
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
  fs.copyFileSync('assets/icon.icns', path.join(resources, 'CaptainAI.icns'));
  const plist = path.join(app, 'Contents', 'Info.plist');
  for (const [key, value] of [
    ['CFBundleIconFile', 'CaptainAI.icns'],
    ['CFBundleName', 'CaptainAI'],
    ['CFBundleDisplayName', 'CaptainAI'],
    ['CFBundleIdentifier', 'app.captainai.desktop'],
    ['CFBundleShortVersionString', manifest.version],
    ['CFBundleVersion', manifest.version],
  ])
    execFileSync('plutil', ['-replace', key, '-string', value, plist]);
  if (spawnSync('plutil', ['-extract', 'CFBundleIconName', 'raw', plist]).status === 0)
    execFileSync('plutil', ['-remove', 'CFBundleIconName', plist]);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
} else {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const binary = path.join(out, 'CaptainAI' + ext);
  fs.renameSync(path.join(out, 'electron' + ext), binary);
  if (process.platform === 'win32') {
    const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');
    fs.mkdirSync(path.join(payload, 'assets'), { recursive: true });
    fs.copyFileSync('assets/icon.ico', path.join(payload, 'assets', 'icon.ico'));
    const exe = NtExecutable.from(fs.readFileSync(binary), { ignoreCert: true });
    const resources = NtExecutableResource.from(exe);
    const icons = Data.IconFile.from(fs.readFileSync('assets/icon.ico')).icons.map((icon) => icon.data);
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
    for (const { id, lang } of groups.length ? groups : [{ id: 1, lang: 1033 }]) {
      Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
    }
    for (const version of Resource.VersionInfo.fromEntries(resources.entries)) {
      for (const language of version.getAllLanguagesForStringValues()) {
        version.setStringValues(language, {
          ProductName: 'CaptainAI', FileDescription: 'CaptainAI', CompanyName: 'Rob Simmermon',
          OriginalFilename: 'CaptainAI.exe', InternalName: 'CaptainAI', SquirrelAwareVersion: '1',
        });
      }
      version.setProductVersion(manifest.version);
      version.setFileVersion(manifest.version);
      version.outputToResourceEntries(resources.entries);
    }
    resources.outputResource(exe);
    fs.writeFileSync(binary, Buffer.from(exe.generate()));
  } else if (process.platform === 'linux') {
    const installer = path.join(out, 'install-launcher.sh');
    fs.copyFileSync('scripts/install-launcher.sh', installer);
    fs.chmodSync(installer, 0o755);
  }
}
console.log('Packaged app: ' + app);
if (mac) execFileSync(process.execPath, [path.join(__dirname, 'mac-installer.cjs'), out], { stdio: 'inherit' });
