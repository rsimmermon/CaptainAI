// Run on a disposable desktop. This exercises the actual system clipboard.
const { app, clipboard, ClipboardItem } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-native-paste-'));
app.setPath('userData', tmp);
process.env.CAPTAIN_DATA = tmp;
process.env.CAPTAIN_PORT = '0';
const started = Date.now();
let current;
// Name each step as it starts, so a stalled build shows where it stopped.
function step(name) {
  current = name;
  console.log('[' + ((Date.now() - started) / 1000).toFixed(1) + 's] ' + name);
}
step('Start the app');
const timeout = setTimeout(() => {
  console.error('Clipboard smoke test timed out during: ' + current);
  app.exit(1);
}, 45000);
async function until(check) {
  for (let i = 0; i < 120; i++) {
    if (await check()) return;
    await delay(50);
  }
  throw Error('Native clipboard check did not reach its expected state.');
}
async function verify(win) {
  const wc = win.webContents,
    run = (script) => wc.executeJavaScript(script);
  const chord = (key) => {
    for (const type of ['keyDown', 'keyUp'])
      wc.sendInputEvent({ type, keyCode: key, modifiers: ['control'] });
  };
  step('Create an office');
  await run('change(' + JSON.stringify({ Action: 'office', Name: 'Clipboard test', Root: tmp,
    Lead: { Name: 'Lead', Engine: 'Custom', Command: process.execPath } }) + ')');
  await until(() => run("Boolean(document.querySelector('#message'))"));
  step('Copy from the prompt');
  win.focus();
  wc.focus();
  await run(
    "const promptBox=document.querySelector('#message');promptBox.focus();promptBox.value='copy from prompt';promptBox.setSelectionRange(5,16)",
  );
  chord('C');
  await until(async () => (await clipboard.readText()) === 'from prompt');
  step('Write text to the clipboard');
  await clipboard.writeText('line one\nline two');
  step('Paste text into the prompt');
  chord('V');
  await until(() => run("promptBox.value==='copy line one\\nline two'"));
  step('Copy a conversation message');
  await run(
    "document.querySelector('[data-page=Conversations]').click();document.activeElement.blur();const msg=document.querySelector('[data-body]');const range=document.createRange();range.selectNodeContents(msg);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range)",
  );
  chord('C');
  await until(async () => (await clipboard.readText()) === 'Office opened.');
  step('Write an image to the clipboard');
  const png = fs.readFileSync(path.join(__dirname, '../web/icon-192.png'));
  await clipboard.write([
    new ClipboardItem({
      'image/png': new Blob([png], { type: 'image/png' }),
      'text/plain': 'image caption',
    }),
  ]);
  step('Paste the image');
  await run(
    "const input=document.querySelector('#message');input.focus();input.value='caption stays';input.dispatchEvent(new Event('input',{bubbles:true}))",
  );
  chord('V');
  await until(() => run("Boolean(document.querySelector('.draft-files img'))"));
  assert.equal(await run("document.querySelector('#message').value"), 'caption stays');
}
app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () =>
    verify(win)
      .then(() => {
        clearTimeout(timeout);
        step('Finished');
        console.log('Native prompt copy, output copy, text paste and image paste passed');
        // app.quit() would wait on the quit prompt, which nobody can answer in CI.
        app.exit(0);
      })
      .catch((error) => {
        console.error(error);
        app.exit(1);
      }),
  );
});
require('../dist/desktop');
