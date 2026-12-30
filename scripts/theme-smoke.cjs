// Run the real renderer at desktop and phone sizes in both appearance modes.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startHost } = require('../dist/host');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-theme-smoke-'));
const output = process.env.CAPTAIN_DISPLAY_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'captain-theme-shots-'));
fs.mkdirSync(output, { recursive: true });
require('../dist/pull-requests').pullRequests = async () => ({
  isRepository: true, repository: 'captain/display-test', login: 'operator', total: 2,
  rows: [
    { number: 42, title: 'A longer pull request title that wraps beside its labels on a phone',
      state: 'OPEN', isDraft: false, author: { login: 'agent' }, createdAt: new Date(Date.now() - 90 * 60000).toISOString(),
      url: 'https://example.test/pr/42', headRefName: 'feature/appearance', baseRefName: 'main',
      labels: { nodes: [{ name: 'needs-human', color: '8b3a24' }, { name: 'agent-cleared', color: 'b8e49a' }] } },
    { number: 41, title: 'Verify the theme in every view', state: 'MERGED', isDraft: false,
      author: { login: 'operator' }, createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
      url: 'https://example.test/pr/41', headRefName: 'theme-check', baseRefName: 'main', labels: { nodes: [] } },
  ],
});

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(window, expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await pause(100);
  }
  throw Error('Timed out waiting for the renderer: ' + expression);
}

let host, window;
app.whenReady().then(async () => {
  try {
    host = await startHost({ dir: path.join(scratch, 'data'), root: scratch, port: 0 });
    const [origin, token] = host.url.split('/#desktop=');
    const response = await fetch(origin + '/api/change', { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ Action: 'office', Name: 'Display test', Root: scratch,
        Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } }) });
    if (!response.ok) throw Error(await response.text());
    const office = (await response.json())[0];
    window = new BrowserWindow({ width: 1280, height: 850, useContentSize: true, show: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadURL(origin + '/?office=' + office.ID + '#desktop=' + token);
    await waitFor(window, "!!document.querySelector('[data-page=\"Version Control\"]')");

    for (const [size, width, height] of [['desktop', 1280, 850], ['phone', 390, 844]]) {
      window.setContentSize(width, height);
      for (const theme of ['light', 'dark']) {
        await window.webContents.executeJavaScript(`CaptainTheme.choose('${theme}')`);
        for (const page of ['Home', 'Tasks', 'Conversations', 'Automations', 'Agents', 'Version Control']) {
          await window.webContents.executeJavaScript(
            `document.querySelector('[data-page="${page}"]').click()`);
          await waitFor(window, `document.querySelector('#page').textContent === '${page}'`);
          if (page === 'Version Control') await waitFor(window, "!!document.querySelector('.pr-results ul')");
          const state = await window.webContents.executeJavaScript(`({
            theme: document.documentElement.dataset.theme,
            background: getComputedStyle(document.documentElement).backgroundColor,
            page: document.querySelector('#page').textContent,
            headerHeight: document.querySelector('main > header').getBoundingClientRect().height,
            selected: document.querySelector('input[name="captain-theme"]:checked')?.value,
            overflow: document.documentElement.scrollWidth > innerWidth + 2,
            prBackground: document.querySelector('.pr-results') &&
              getComputedStyle(document.querySelector('.pr-results')).backgroundColor
          })`);
          if (state.theme !== theme || state.selected !== theme || state.page !== page)
            throw Error('Appearance or navigation did not apply: ' + JSON.stringify({ size, theme, page, state }));
          if (page !== 'Tasks' && state.overflow)
            throw Error('Horizontal page overflow: ' + JSON.stringify({ size, theme, page }));
          if (page === 'Home' && state.headerHeight !== (size === 'phone' ? 38 : 56))
            throw Error('Home header is missing or incorrectly sized: ' + JSON.stringify({ size, theme, state }));
          if (page === 'Version Control' && state.prBackground !==
              (theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)'))
            throw Error('PR list did not change theme: ' + JSON.stringify({ size, theme, state }));
          if (['Home', 'Conversations', 'Agents', 'Version Control'].includes(page)) {
            await pause(80);
            fs.writeFileSync(path.join(output, size + '-' + theme + '-' + page.toLowerCase().replace(' ', '-') + '.png'),
              (await window.webContents.capturePage()).toPNG());
          }
          if (page === 'Version Control') {
            for (const [selector, surface, suffix] of [
              ['#appearance-menu summary', '.appearance-options', 'appearance'],
              ['.pr-filter-menu summary', '.pr-filter-popup', 'filters'],
            ]) {
              const menuState = await window.webContents.executeJavaScript(`(() => {
                document.querySelector('${selector}').click();
                return {
                  open: document.querySelector('${selector}').parentElement.open,
                  background: getComputedStyle(document.querySelector('${surface}')).backgroundColor,
                };
              })()`);
              if (!menuState.open || menuState.background !==
                  (theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)'))
                throw Error('Menu did not open with the expected theme: ' + JSON.stringify({ size, theme, suffix, menuState }));
              await pause(100);
              fs.writeFileSync(path.join(output, size + '-' + theme + '-' + suffix + '.png'),
                (await window.webContents.capturePage()).toPNG());
              await window.webContents.executeJavaScript(`document.querySelector('${selector}').parentElement.open = false`);
            }
            const dialogState = await window.webContents.executeJavaScript(`(() => {
              document.dispatchEvent(new Event('captain-office-properties'));
              return {
                open: document.querySelector('#dialog').open,
                background: getComputedStyle(document.querySelector('#dialog')).backgroundColor,
              };
            })()`);
            if (!dialogState.open || dialogState.background !==
                (theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)'))
              throw Error('Dialog did not open with the expected theme: ' + JSON.stringify({ size, theme, dialogState }));
            await pause(100);
            fs.writeFileSync(path.join(output, size + '-' + theme + '-dialog.png'),
              (await window.webContents.capturePage()).toPNG());
            await window.webContents.executeJavaScript("document.querySelector('#dialog').close()");
          }
          console.log(size + ' ' + theme + ' ' + page + ': ' + state.background);
        }
      }
    }
    console.log('Display screenshots: ' + output);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    window?.destroy();
    host?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
    app.quit();
  }
}).catch(error => { console.error(error); process.exitCode = 1; app.quit(); });
