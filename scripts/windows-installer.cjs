// Build a clean payload separately from the local runnable copy.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createWindowsInstaller } = require('electron-winstaller');
const manifest = require('../package.json');

async function build() {
  if (process.platform !== 'win32') throw Error('Build the Windows installer on Windows.');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'captainai-setup-'));
  const outputDirectory = path.resolve('release', 'installer', process.arch);
  const setupExe = `CaptainAI-${manifest.version}-${process.arch}-Setup.exe`;
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'package.cjs'), stage], {stdio:'inherit'});
    await createWindowsInstaller({
      appDirectory: stage, outputDirectory, setupExe, name:'CaptainAI', exe:'CaptainAI.exe',
      authors:'Rob Simmermon', description:manifest.description,
      iconUrl:'https://raw.githubusercontent.com/rsimmermon/CaptainAI/main/assets/icon.ico',
      setupIcon:path.resolve('assets/icon.ico'), loadingGif:path.resolve('assets/install-splash.gif'),
      additionalFiles:[{src:'LICENSES.chromium.html',target:'lib/net45'}], noMsi:true, noDelta:true,
    });
    console.log('Windows installer: ' + path.join(outputDirectory, setupExe));
  } finally {
    fs.rmSync(stage, {recursive:true,force:true});
  }
}
build().catch(err => {console.error(err);process.exitCode=1;});
