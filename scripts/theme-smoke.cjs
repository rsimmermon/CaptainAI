// Run the real renderer at desktop and phone sizes in both appearance modes.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startHost } = require('../dist/host');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-theme-smoke-'));
const output = process.env.CAPTAIN_DISPLAY_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'captain-theme-shots-'));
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

// capturePage() sometimes returns the previous view, so capture through DevTools.
async function screenshot(window, name) {
  const { data } = await window.webContents.debugger.sendCommand('Page.captureScreenshot');
  fs.writeFileSync(path.join(output, name + '.png'), Buffer.from(data, 'base64'));
}

const longText = 'Keyboard focus stays visible <b>everywhere</b> ' + 'unbroken'.repeat(12);
const plan = { Outcome: longText, Criteria: ['Tab reaches every control', 'Escape closes the dialog', longText],
  Phases: ['Design', 'Code', 'Tests', 'QA', 'Release'], Phase: 'QA' };
const tasks = [
  { Title: 'Planned work', Status: 'In-Progress', Plan: plan },
  { Title: 'Waiting on design', Status: 'Needs-Input', Plan: { ...plan, Phase: 'Design' } },
  { Title: 'Unplanned work', Status: 'In-Progress' },
  { Title: 'Finished with a plan', Status: 'Done', Plan: plan },
  { Title: 'Finished without a plan', Status: 'Done' },
];
// Open every task state on the board and check its card, editor and details.
async function checkTasks(window, size, theme) {
  const run = code => window.webContents.executeJavaScript(code);
  const check = (ok, what, detail) => {
    if (!ok) throw Error(what + ': ' + JSON.stringify({ size, theme, detail }));
  };
  const shot = async name => {
    await pause(120);
    await screenshot(window, size + '-' + theme + '-' + name);
  };
  const open = title => run(`[...document.querySelectorAll('.task')]
    .find(card => card.querySelector('b').textContent === '${title}').click()`);
  const dialogState = () => run(`(() => {
    const dialog = document.querySelector('#dialog'), box = dialog.getBoundingClientRect();
    const rows = [...dialog.querySelectorAll('.plan-phases label')].map(row => row.getBoundingClientRect());
    return {
      open: dialog.open, background: getComputedStyle(dialog).backgroundColor,
      text: dialog.innerText, injected: !!dialog.querySelector('#fields b'),
      fits: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
      wide: dialog.scrollWidth > dialog.clientWidth, scrolls: dialog.scrollHeight > dialog.clientHeight,
      expanded: dialog.querySelector('.delivery-plan')?.open,
      heading: dialog.querySelector('.delivery-plan summary')?.textContent,
      columns: new Set(rows.map(row => row.left)).size, rowHeight: Math.min(...rows.map(row => row.height)),
    };
  })()`);
  const surface = theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)';
  const checkDialog = (state, what) =>
    check(state.open && state.background === surface && state.fits && !state.wide && !state.injected, what, state);

  const cards = await run(`Object.fromEntries([...document.querySelectorAll('.task')].map(card =>
    [card.querySelector('b').textContent, { phase: card.querySelector('.task-phase')?.textContent || '',
      wide: card.scrollWidth > card.clientWidth }]))`);
  const phases = { 'Planned work': 'QA · In-Progress', 'Waiting on design': 'Design · Needs-Input',
    'Unplanned work': '', 'Finished with a plan': '', 'Finished without a plan': '' };
  for (const [title, phase] of Object.entries(phases))
    check(cards[title]?.phase === phase && !cards[title].wide, 'Task card is wrong', { title, card: cards[title] });
  await run("document.querySelector('.task').scrollIntoView({ block: 'nearest', inline: 'center' })");
  await shot('tasks');

  await open('Unplanned work');
  let state = await dialogState();
  checkDialog(state, 'Unplanned editor');
  check(!state.expanded && state.heading === 'Delivery plan · None', 'Unplanned section', state);
  await shot('task-unplanned');
  await run("document.querySelector('#dialog').close()");

  await open('Planned work');
  state = await dialogState();
  checkDialog(state, 'Planned editor');
  check(state.expanded === (size === 'desktop') && state.heading === 'Delivery plan · QA', 'Planned section', state);
  if (size === 'phone') await shot('task-collapsed');
  // Open the section from the keyboard when it starts closed.
  if (!state.expanded) {
    await run("document.querySelector('.delivery-plan summary').focus()");
    window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    window.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    await waitFor(window, "document.querySelector('.delivery-plan').open");
  }
  await run("document.querySelector('#dialog').scrollTop = 0");
  state = await dialogState();
  checkDialog(state, 'Expanded editor');
  check(state.columns === (size === 'phone' ? 1 : 2) && (size === 'desktop' || (state.rowHeight >= 44 && state.scrolls)),
    'Phase rows', state);
  await shot('task-planned');
  // A phone user scrolls to the checkbox first; on desktop it already shows. Focus it without scrolling further.
  if (size === 'phone')
    await run("document.querySelector('[name=\"Phase-QA\"]').parentElement.scrollIntoView({ block: 'nearest' })");
  const toggleQA = () => run(`(() => { const box = document.querySelector('[name="Phase-QA"]');
    box.focus({ preventScroll: true }); box.click(); })()`);
  await toggleQA();
  // Nothing scrolls between the reset and this check except the editor itself.
  const notice = await run(`(() => {
    const dialog = document.querySelector('#dialog'), note = document.querySelector('.plan-note');
    const box = note.getBoundingClientRect(), outer = dialog.getBoundingClientRect();
    const top = outer.top + dialog.clientTop, bottom = top + dialog.clientHeight;
    return { text: note.textContent, top: box.top, bottom: box.bottom, visibleTop: top, visibleBottom: bottom,
      focused: document.activeElement.name,
      inside: box.height > 0 && box.top >= top && box.bottom <= bottom,
      uncovered: [box.top + 2, box.bottom - 2].every(y => document.elementFromPoint(box.left + 5, y) === note) };
  })()`);
  check(notice.inside && notice.uncovered && notice.focused === 'Phase-QA', 'Phase reset notice is not visible', notice);
  await shot('task-reset');
  const reset = await run(`({ value: document.querySelector('#fields [name="Phase"]').value,
    note: document.querySelector('.plan-note').textContent,
    options: [...document.querySelectorAll('#fields [name="Phase"] option')].map(option => option.textContent) })`);
  check(reset.value === '' && /reset to Not set/.test(reset.note) &&
    reset.options.join() === 'Not set,Design,Code,Unit tests and fixes,Release', 'Current phase reset', reset);
  const phaseState = () => run(`({ value: document.querySelector('#fields [name="Phase"]').value,
    note: document.querySelector('.plan-note').textContent })`);
  const pick = phase => run(`(() => { const list = document.querySelector('#fields [name="Phase"]');
    list.value = '${phase}'; list.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await toggleQA();
  let after = await phaseState();
  check(after.value === '' && after.note === '', 'Notice after checking the phase again', after);
  await pick('QA');
  await toggleQA();
  after = await phaseState();
  check(after.value === '' && /reset to Not set/.test(after.note), 'Second reset', after);
  await pick('Code');
  after = await phaseState();
  check(after.value === 'Code' && after.note === '', 'Notice after choosing a phase', after);
  await run("document.querySelector('#dialog').scrollTop = 1e6");
  check(await run(`(() => { const box = document.querySelector('#submit').getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight; })()`), 'Save button is out of reach');
  await shot('task-planned-end');
  await run("document.querySelector('#dialog').close()");

  for (const [title, planned] of [['Finished with a plan', true], ['Finished without a plan', false]]) {
    await open(title);
    state = await dialogState();
    checkDialog(state, 'Done details');
    check(state.text.includes('Last phase') === planned && state.text.includes('Expected outcome') === planned, 'Done plan rows', state);
    await shot(planned ? 'task-done-planned' : 'task-done-unplanned');
    await run("document.querySelector('#dialog').close()");
  }
}

// The desktop sidebar's agent list scrolls only when its agents do not fit, and the last one stays reachable.
async function checkAgentList(window, theme) {
  const run = code => window.webContents.executeJavaScript(code);
  const resize = (method, size) => window.webContents.debugger.sendCommand('Emulation.' + method, size);
  await run(`(async () => {
    while (busy) await new Promise(r => setTimeout(r, 10));
    busy = true;
    document.querySelector('#toggle-roster').click();
  })()`);
  // In a short window the navigation scrolls as a whole, so the list does not.
  for (const [agents, height, scrolls] of [[6, 1100, false], [12, 1100, true], [12, 600, false]]) {
    await resize('setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 0, mobile: false });
    const state = await run(`(() => {
      update([{ ...office, Revision: office.Revision + 1, Agents: Array.from({ length: ${agents} }, (_, i) =>
        ({ ...office.Agents[0], ID: i ? 'sample-' + i : office.Lead, Name: 'Agent ' + (i + 1) })) }]);
      const list = document.querySelector('.rail-list'), nav = document.querySelector('#nav');
      const over = node => node.scrollHeight > node.clientHeight;
      const last = list.lastElementChild;
      last.scrollIntoView({ block: 'nearest' });
      const box = last.getBoundingClientRect();
      return { rows: list.children.length, scrolls: over(list), nested: over(list) && over(nav),
        reachable: [box.top + 2, box.bottom - 2].every(y => last.contains(document.elementFromPoint(box.left + 20, y))) };
    })()`);
    if (state.rows !== agents || state.scrolls !== scrolls || state.nested || !state.reachable)
      throw Error('Agent list does not fit the sidebar: ' + JSON.stringify({ theme, agents, height, state }));
  }
  // The pointer is usually over an agent, so the wheel there must still move the navigation.
  const point = await run(`(() => {
    document.querySelector('#nav').scrollTop = 0;
    const box = document.querySelector('.rail-agent').getBoundingClientRect();
    const x = box.left + 20, y = box.top + 10;
    return { x, y, agent: !!document.elementFromPoint(x, y)?.closest('.rail-agent') };
  })()`);
  if (!point.agent) throw Error('No agent under the pointer: ' + JSON.stringify({ theme, point }));
  await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
    { type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY: 200 });
  let scrolled = 0;
  for (let attempt = 0; attempt < 20 && !scrolled; attempt++) {
    await pause(50);
    scrolled = await run("document.querySelector('#nav').scrollTop");
  }
  if (!scrolled) throw Error('The wheel over an agent does not scroll the navigation: ' + JSON.stringify({ theme, point }));
  await resize('clearDeviceMetricsOverride');
  await run("document.querySelector('#toggle-roster').click(); busy = false; api().then(update)");
}

// Only a completed check counts as a pass. app.quit() would exit 0 even after a failure.
let host, window, exitCode = 1;
function finish() {
  // Run every step, so a cleanup error cannot hide the result or keep the app open.
  for (const clean of [() => host?.close(), () => fs.rmSync(scratch, { recursive: true, force: true })]) {
    try { clean(); } catch (error) { console.error(error); exitCode = 1; }
  }
  app.exit(exitCode);
}
app.on('window-all-closed', () => {
  console.error('The window closed before the check finished.');
  finish();
});
// A covered window or a crashed page can leave a page call waiting forever.
setTimeout(() => {
  console.error('The display check did not finish within two minutes.');
  finish();
}, 120000);
// Keep drawing when another window covers this one on Windows.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.whenReady().then(async () => {
  try {
    fs.mkdirSync(output, { recursive: true });
    host = await startHost({ dir: path.join(scratch, 'data'), root: scratch, port: 0 },
      async () => '{"Reply":"Reviewed."}');
    const [origin, token] = host.url.split('/#desktop=');
    const response = await fetch(origin + '/api/change', { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ Action: 'office', Name: 'Display test', Root: scratch,
        Lead: { Name: 'Orchestrator', Engine: 'Custom', Command: process.execPath } }) });
    if (!response.ok) throw Error(await response.text());
    const office = (await response.json())[0];
    // Each save queues a review, so wait for a quiet office before using its revision.
    const settled = async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const [current] = await (await fetch(origin + '/api/state', { headers: { Authorization: 'Bearer ' + token } })).json();
        if (!current.Running && !current.Queue.length) return current;
        await pause(20);
      }
      throw Error('The office did not finish its reviews.');
    };
    for (const task of tasks) {
      const saved = await fetch(origin + '/api/change', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ Action: 'task', OfficeID: office.ID, Revision: (await settled()).Revision,
          Task: { Brief: 'Check the board and its dialogs.', Assignee: office.Lead, ...task } }) });
      if (!saved.ok) throw Error(await saved.text());
    }
    await settled();
    window = new BrowserWindow({ width: 1280, height: 850, useContentSize: true, show: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.webContents.debugger.attach();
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
          if (page === 'Conversations') {
            await window.webContents.executeJavaScript(`(async () => {
              while (busy) await new Promise(r => setTimeout(r, 10));
              busy = true;
              const row = (From, To, Text) => ({ From, To, Text, Time: new Date().toISOString(), AgentIDs: [office.Lead] });
              update([{ ...office, Revision: office.Revision + 1, Inbox: [
                row('You', 'Orchestrator', 'How did verification go?'),
                row('Orchestrator', 'You', 'All checks passed.'),
                row('Builder', 'Orchestrator', 'Verification report\\n\\n' + 'The build and packaging checks passed. '.repeat(80)),
                { ...row('Builder', 'Office', 'Using Bash.'), Tool: { name: 'Bash', detail: 'npm test' } },
              ] }]);
              const cards = document.querySelectorAll('.session-message');
              const card = cards[2], toggle = card.querySelector('.turn-toggle'), body = card.querySelector('.turn-body');
              const stripe = node => getComputedStyle(node).borderInlineStartColor;
              if (new Set([...cards].slice(0, 3).map(stripe)).size !== 3 || stripe(cards[2]) !== stripe(cards[3]))
                throw Error('Expected distinct sender colors and a matching tool stripe');
              const height = card.offsetHeight;
              const pane = card.parentElement, style = getComputedStyle(pane);
              const available = pane.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
              if (Math.abs(card.offsetWidth - available) > 1)
                throw Error('Long message does not use the available conversation width');
              if (cards[1].offsetWidth >= cards[1].parentElement.clientWidth - 32)
                throw Error('Short incoming message stretches across the conversation');
              if (cards.length !== 4 || cards[1].offsetTop - (cards[0].offsetTop + cards[0].offsetHeight) < 10 ||
                  toggle.hidden || toggle !== card.lastElementChild) throw Error('Message spacing or disclosure missing');
              toggle.click();
              if (card.offsetHeight <= height || body.scrollHeight > body.clientHeight + 1 || toggle.hidden)
                throw Error('Expanded message did not grow to fit');
              render();
              const less = document.querySelector('[data-turn="2"]');
              if (less.hidden || less.getAttribute('aria-expanded') !== 'true') throw Error('Expanded disclosure lost on refresh');
              less.click();
              if (less.closest('article').offsetHeight !== height) throw Error('Message did not collapse');
              document.querySelector('.session-scroll').scrollTop = 0;
            })()`);
          }
          if (page === 'Home') {
            // Pause the page's own refresh, which could replace this sample before the screenshot.
            await window.webContents.executeJavaScript(`(async () => {
              while (busy) await new Promise(r => setTimeout(r, 10));
              busy = true;
              const worker = { ...office.Agents[0], ID: 'sample-worker', Name: 'Marcus' };
              const preview = { ...office, Revision: office.Revision + 1,
                Agents: [...office.Agents.filter(a => a.ID !== worker.ID), worker], Tasks: [{ ID: 'task', Title: 'Publish the feature branch', Status: 'In-Progress', Assignee: worker.ID }],
                Running: { AgentID: worker.ID, TaskID: 'task', RunID: 'sample-run', Kind: 'work' },
                Inbox: [{ From: worker.Name, Text: 'PR #4 is open. Waiting for CI.', RunID: 'sample-run', Time: new Date().toISOString() }] };
              update([preview]);
              const panel = document.querySelector('.home-activity');
              if (!panel?.textContent.includes('PR #4 is open') || panel.scrollWidth > panel.clientWidth + 2)
                throw Error('Active worker progress missing or overflowing');
            })()`);
          }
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
          if (state.headerHeight !== (size === 'phone' ? 38 : 56))
            throw Error('Page header height differs from Home: ' + JSON.stringify({ size, theme, state }));
          const header = await window.webContents.executeJavaScript(`(() => {
            const row = document.querySelector('main > header');
            const crumb = document.querySelector('#crumb');
            return { inset: crumb.getBoundingClientRect().left - row.getBoundingClientRect().left,
              font: getComputedStyle(crumb).fontSize, gap: getComputedStyle(row).columnGap };
          })()`);
          if (header.inset !== 12 || header.font !== '12px' || header.gap !== '13px')
            throw Error('Breadcrumb spacing or text differs from Home: ' + JSON.stringify({ size, theme, page, header }));
          if (page === 'Version Control' && state.prBackground !==
              (theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)'))
            throw Error('PR list did not change theme: ' + JSON.stringify({ size, theme, state }));
          if (['Home', 'Conversations', 'Agents', 'Version Control'].includes(page)) {
            await window.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
            await pause(240);
            await screenshot(window, size + '-' + theme + '-' + page.toLowerCase().replace(' ', '-'));
          }
          if (page === 'Home' || page === 'Conversations') await window.webContents.executeJavaScript('busy = false; api().then(update)');
          if (page === 'Tasks') await checkTasks(window, size, theme);
          if (page === 'Agents' && size === 'desktop') await checkAgentList(window, theme);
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
              await screenshot(window, size + '-' + theme + '-' + suffix);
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
            await screenshot(window, size + '-' + theme + '-dialog');
            await window.webContents.executeJavaScript("document.querySelector('#dialog').close()");
          }
          console.log(size + ' ' + theme + ' ' + page + ': ' + state.background);
        }
      }
    }
    console.log('Display screenshots: ' + output);
    exitCode = 0;
  } catch (error) {
    console.error(error);
  } finally {
    finish();
  }
}).catch(error => { console.error(error); app.exit(1); });
