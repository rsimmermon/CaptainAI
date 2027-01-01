// Run on a disposable desktop. This exercises the actual system clipboard.
const { app, clipboard, ClipboardItem } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
// Starting the app must not ask the real AI services for usage.
require('../dist/usage').providers.installed = () => false;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-native-paste-'));
app.setPath('userData', tmp);
process.env.CAPTAIN_DATA = tmp;
process.env.CAPTAIN_PORT = '0';
const started = Date.now();
let current, testWindow;
// Name each step as it starts, so a stalled build shows where it stopped.
function step(name) {
  current = name;
  console.log('[' + ((Date.now() - started) / 1000).toFixed(1) + 's] ' + name);
}
step('Start the app');
const timeout = setTimeout(async () => {
  console.error('Clipboard smoke test timed out during: ' + current);
  await describe().catch(console.error);
  app.exit(1);
}, 45000);
// Describe the input state after a failure without printing any text.
async function describe() {
  if (!testWindow) return;
  console.error('Window focused: ' + testWindow.isFocused());
  const page = testWindow.webContents.executeJavaScript(`(() => {
    const el = document.activeElement;
    return {
      pageFocused: document.hasFocus(),
      visibility: document.visibilityState,
      paints: performance.getEntriesByType('paint').length,
      activeElement: el?.tagName + (el?.id ? '#' + el.id : ''),
      textSelected: el?.selectionStart !== el?.selectionEnd || !getSelection().isCollapsed,
      eventsSeen: window.inputEvents,
    };
  })()`);
  const state = await Promise.race([page, delay(2000, 'The page did not respond.')]).catch(String);
  console.error('Page state: ' + JSON.stringify(state));
}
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
  step('Focus the window');
  await run(
    "window.inputEvents={keydown:0,copy:0,paste:0};for(const type in inputEvents)addEventListener(type,()=>inputEvents[type]++,true)",
  );
  // Focus can arrive late on a new window.
  for (let i = 0; !(await run('document.hasFocus()')); i++) {
    if (i === 120) throw Error('The window never received keyboard focus.');
    win.focus();
    wc.focus();
    await delay(50);
  }
  step('Wait for the page to accept keys');
  // Chromium drops keys until a new page starts rendering. Shift has no effect of its own.
  let attempts = 0;
  do {
    if (attempts++ === 240) throw Error('Simulated keys never reached the page.');
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Shift' });
    await delay(50);
  } while (!(await run('inputEvents.keydown')));
  console.log('Key presses sent before one arrived: ' + attempts);
  step('Copy from the prompt');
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
  testWindow = win;
  win.webContents.once('did-finish-load', () =>
    verify(win)
      .then(() => {
        clearTimeout(timeout);
        step('Finished');
        console.log('Native prompt copy, output copy, text paste and image paste passed');
        // app.quit() would wait on the quit prompt, which nobody can answer in CI.
        app.exit(0);
      })
      .catch(async (error) => {
        console.error(error);
        await describe().catch(console.error);
        app.exit(1);
      }),
  );
});
require('../dist/desktop');
