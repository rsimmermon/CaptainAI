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

// This check loads the real page, so the AI services are replaced before the host starts.
const usage = require('../dist/usage');
const usageCalls = { Claude: 0, Codex: 0, Antigravity: 0 };
const inHours = hours => Date.now() + hours * 3600000;
const limit = (kind, used, hours, more = {}) => ({ kind, label: kind === 'session' ? 'Session · 5-hour' : 'Weekly',
  short: kind === 'session' ? '5h' : 'wk', scope: '', used, resetsAt: inHours(hours), idle: false, ...more });
const usageSample = {
  Claude: [{ name: '', limits: [limit('session', 13, 3), limit('weekly', 3, 150),
    limit('weekly', 0, 150, { label: 'Weekly · Example', scope: 'Example' })] }],
  Codex: [{ name: '', limits: [limit('weekly', 2, 149)] }],
  Antigravity: [{ name: 'Gemini Models', limits: [limit('weekly', 0, 168, { idle: true })] }],
};
usage.providers.installed = () => true;
for (const engine of Object.keys(usageCalls))
  usage.providers.readers[engine] = async () => { usageCalls[engine]++; return { groups: usageSample[engine], blocked: false }; };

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

// Every part of the title bar stays inside it, in order and without overlap, and can be clicked.
async function checkTitleBar(window, context) {
  const state = await window.webContents.executeJavaScript(`(() => {
    const row = document.querySelector('main > header'), bar = row.getBoundingClientRect();
    const parts = [...row.children].map(node => ({ node, box: node.getBoundingClientRect() })).filter(part => part.box.width);
    const summary = document.querySelector('#usage > summary'), button = summary.getBoundingClientRect();
    const middle = button.left + button.width / 2;
    const hits = y => summary.contains(document.elementFromPoint(middle, y));
    let top = Math.round(button.top), bottom = Math.round(button.bottom) - 1;
    while (hits(top - 1)) top--;
    while (hits(bottom + 1)) bottom++;
    return { items: summary.children.length, label: summary.getAttribute('aria-label'), height: bar.height, button: button.height,
      touch: bottom - top + 1, overlap: parts.some((part, i) => i && part.box.left < parts[i - 1].box.right - 0.5),
      outside: parts.some(part => part.box.left < bar.left || part.box.right > bar.right + 0.5 || part.box.top < bar.top || part.box.bottom > bar.bottom),
      cut: summary.scrollWidth > summary.clientWidth + 1 && innerWidth > 720 || [...summary.querySelectorAll('.usage-item *')].some(node => {
        const box = node.getBoundingClientRect(); return box.width && (box.left < button.left || box.right > button.right); }),
      names: [...summary.querySelectorAll('strong, abbr')].filter(node => node.offsetWidth).map(node => node.textContent).join() };
  })()`);
  if (state.items !== 3 || state.overlap || state.outside || state.cut || state.touch < (context.size === 'phone' ? 44 : 34))
    throw Error('Usage meters do not fit the title bar: ' + JSON.stringify({ ...context, state }));
  return state;
}

// Walk the meters through every state, with their details open, then through narrow title bars.
async function checkUsage(window, size, theme) {
  const run = code => window.webContents.executeJavaScript(code);
  const check = (ok, what, detail) => { if (!ok) throw Error(what + ': ' + JSON.stringify({ size, theme, detail })); };
  const key = async (name, code) => {
    for (const type of ['rawKeyDown', 'keyUp']) await window.webContents.debugger.sendCommand('Input.dispatchKeyEvent',
      { type, key: name, code: name, windowsVirtualKeyCode: code, ...(name === 'Enter' && type === 'rawKeyDown' ? { type: 'keyDown', text: '\r' } : {}) });
    await pause(40);
  };
  // Later answers come from a sample in the page instead of the host's shared result.
  await run(`(() => {
    window.realFetch ??= window.fetch;
    window.fetch = (url, options) => String(url).startsWith('/api/usage')
      ? Promise.resolve(new Response(JSON.stringify(window.usageSample))) : window.realFetch(url, options);
  })()`);
  const service = (name, short, groups, more = {}) => ({ id: name.toLowerCase(), name, short, state: 'ok',
    checkedAt: Date.now() - 120000, stale: false, blocked: false, message: '', groups, ...more });
  const both = (session, weekly) => [{ name: '', limits: [limit('session', session, 2), limit('weekly', weekly, 90)] }];
  const show = async (services, checking = false) => {
    await run('window.usageSample = ' + JSON.stringify({ now: Date.now(), checking, services }) + '; CaptainUsage.poll()');
    return run(`({ text: document.querySelector('#usage > summary').innerText, body: document.querySelector('.usage-body').innerText,
      label: document.querySelector('#usage > summary').getAttribute('aria-label'),
      icons: document.querySelectorAll('#usage > summary svg').length,
      levels: [...document.querySelectorAll('#usage > summary .usage-bar')].map(node => node.classList[1] || '').join() })`);
  };
  const shot = async name => { await pause(120); await screenshot(window, size + '-' + theme + '-usage-' + name); };
  const open = value => run("document.querySelector('#usage').open = " + value);
  const claude = service('Claude', 'Cl', usageSample.Claude), codex = service('Codex', 'Cx', usageSample.Codex),
    antigravity = service('Antigravity', 'Ag', usageSample.Antigravity);
  const desktop = size === 'desktop';

  // Keyboard: open, read, close, and keep focus and place while the figures change.
  await show([claude, codex, antigravity]);
  await run("document.querySelector('#usage > summary').focus()");
  await key('Enter', 13);
  check(await run("document.querySelector('#usage').open"), 'Enter did not open the usage details');
  await key('Tab', 9);
  check(await run("document.activeElement.id === 'usage-refresh'"), 'Tab did not reach Refresh');
  let state = await show([service('Claude', 'Cl', both(14, 4)), codex, antigravity]);
  check(/14% used/.test(state.body) && await run("document.querySelector('#usage').open && document.activeElement.id === 'usage-refresh'"),
    'An update moved focus or closed the details', state);
  await key('Escape', 27);
  check(await run("!document.querySelector('#usage').open && document.activeElement === document.querySelector('#usage > summary')"),
    'Escape did not close the details and return focus');
  await run("document.querySelector('#appearance-menu').open = true");
  await pause(40);
  await open(true);
  await pause(40);
  check(await run("!document.querySelector('#appearance-menu').open"), 'Both title bar menus stayed open');

  const states = [
    ['normal', [claude, codex, antigravity], s => s.icons === 0 && s.levels === ',,,' && /Starts when next used/.test(s.body) &&
      /Codex reports only a weekly limit/.test(s.body) && /Claude session 13 percent used, weekly 3 percent used/.test(s.label)],
    ['warning', [service('Claude', 'Cl', both(88, 47)), service('Codex', 'Cx', [{ name: '', limits: [limit('weekly', 2, 149),
      limit('other', 95, 720, { label: '30-day', short: '30d' })] }]), service('Antigravity', 'Ag', [{ name: 'Gemini Models', limits: [limit('weekly', 10, 90),
      limit('weekly', 83, 90, { scope: 'Example', label: 'Weekly · Example' })] }])],
      s => s.icons === 3 && s.levels === 'warn,,,' && s.text.includes('88%') === desktop && !s.text.includes('95%') && /30-day 95 percent/.test(s.label) && !s.text.includes('83%') && /Example 83 percent/.test(s.label)],
    ['full', [service('Claude', 'Cl', both(100, 91)), service('Codex', 'Cx', usageSample.Codex, { blocked: true }), service('Antigravity', 'Ag', both(81, 83))],
      s => s.icons === 3 && s.levels === 'full,warn,,warn,warn' && /Claude limit reached/.test(s.label) && /Codex reports that a limit/.test(s.body)],
    ['missing', [service('Claude', 'Cl', both(95, 20), { checkedAt: Date.now() - 3 * 3600000 - 60000 }),
      service('Codex', 'Cx', [], { state: 'unavailable', checkedAt: null, message: 'No limits reported. Codex may be signed out or using an API key.' }),
      service('Antigravity', 'Ag', [{ name: 'Gemini Models', limits: [limit('session', 90, -0.1), limit('weekly', 20, 90)] }])],
      s => s.icons === 1 && s.levels === 'stale,stale,none,' && s.text.includes('3h') === desktop && s.text.includes('—') && /Out of date/.test(s.body) &&
        /Codex may be signed out/.test(s.body) && /reset time has passed/.test(s.body) && !/90%/.test(s.body + s.text) && /Claude out of date/.test(s.label) && /Codex unavailable/.test(s.label)],
    ['failed', [service('Claude', 'Cl', [], { state: 'failed', checkedAt: null, message: "The last check didn't finish." }), codex,
      service('Antigravity', 'Ag', [], { state: 'checking', checkedAt: null })],
      s => s.levels === ',none,none' && /didn't finish/.test(s.body) && /Checking/.test(s.body)],
  ];
  for (const [name, services, expected] of states) {
    state = await show(services);
    check(expected(state), 'Unexpected usage state ' + name, state);
    await checkTitleBar(window, { size, theme, state: name });
    const panel = await run(`(() => {
      const panel = document.querySelector('.usage-panel'), box = panel.getBoundingClientRect(), body = document.querySelector('.usage-body');
      body.scrollTop = 1e6;
      const last = body.lastElementChild.getBoundingClientRect(), refresh = document.querySelector('#usage-refresh').getBoundingClientRect();
      const inside = box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
      const reachable = [[box.left + 20, last.bottom - 4], [refresh.left + 9, refresh.top + 9]].every(([x, y]) => panel.contains(document.elementFromPoint(x, y)));
      const wide = body.scrollWidth > body.clientWidth;
      body.scrollTop = 0;
      return { inside, reachable, wide, refresh: refresh.height, box: [box.left, box.top, box.right, box.bottom].map(Math.round) };
    })()`);
    check(panel.inside && panel.reachable && !panel.wide && (desktop || panel.refresh >= 44), 'Usage details are out of reach in ' + name, panel);
    await shot(name);
  }
  // A name from a service is text, never markup.
  state = await show([service('Claude', 'Cl', [{ name: '<img src=x>', limits: [limit('weekly', 5, 9)] }]), codex, antigravity]);
  check(state.body.includes('<img src=x>') && await run("!document.querySelector('.usage-body img')"), 'A provider name was not escaped', state);
  state = await show([claude, codex, antigravity], true);
  check(await run("document.querySelector('#usage-refresh').textContent === 'Checking…'"), 'Refresh does not show a running check');
  await show([claude, codex, antigravity]);
  check(await run("document.querySelector('#usage-status').textContent === 'Check finished.'"), 'The finished check was not announced');
  await open(false);

  // Names shorten instead of pushing anything out, at the widths where the short form takes over.
  const names = await run("[document.querySelector('#crumb').textContent, document.querySelector('#page').textContent]");
  const rename = (office, page) => run(`document.querySelector('#crumb').textContent = ${JSON.stringify(office)}; document.querySelector('#page').textContent = ${JSON.stringify(page)}`);
  const resize = (width, height = 800) => window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
  await show(states[2][1]);
  for (const [width, nav] of desktop ? [[1280], [1100], [1085], [1084], [1083], [1000], [724], [1000, 560], [910, 560]] : [[320], [360], [390], [720]]) {
    await resize(width);
    if (nav) {
      await pause(100); // The page restores the saved menu width when its window changes size.
      await run("document.body.style.setProperty('--nav-width', '" + nav + "px')");
      check(await run("document.querySelector('main > header').clientWidth") === width - nav, 'The side menu did not widen', { width, nav });
    }
    for (const [office, page] of [names, ['An office with a very long name '.repeat(3), 'A specialist with a long name '.repeat(3)]]) {
      await rename(office, page);
      await pause(30);
      state = await checkTitleBar(window, { size, theme, width, nav });
      const short = desktop && !nav && width >= 1085 ? 'Claude,Codex,Antigravity' : 'Cl,Cx,Ag';
      check(state.names === short, 'Service names do not match the width', { width, nav, state });
    }
    if (theme === 'light' ? width !== 1100 : width === 1084) await shot('width-' + width + (nav ? '-wide-menu' : ''));
    if (nav) await run("document.body.style.setProperty('--nav-width', '224px')");
  }
  await rename(...names);
  // In a short window the details still fit, above the bar if need be, and the keyboard can scroll them.
  await resize(desktop ? 1280 : 390, 480);
  await open(true);
  await pause(60);
  await run("document.querySelector('#usage-refresh').focus()");
  await key('Tab', 9);
  await key('End', 35);
  await pause(300);
  state = await run(`(() => {
    const box = document.querySelector('.usage-panel').getBoundingClientRect(), body = document.querySelector('.usage-body');
    const last = body.lastElementChild.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, height: innerHeight, scrolled: body.scrollTop, focused: document.activeElement === body,
      last: body.contains(document.elementFromPoint(last.left + 9, last.bottom - 4)) };
  })()`);
  check(state.top >= 0 && state.bottom <= state.height && state.focused && state.scrolled && state.last, 'Usage details do not fit a short window', state);
  await shot('short');
  await open(false);
  await window.webContents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
  state = await show([]);
  check(await run("document.querySelector('#usage').hidden"), 'The meters show with no service installed', state);
  await run('window.fetch = window.realFetch; CaptainUsage.poll()');
}

// Answer a two-question card with real clicks: on Home at each size, and in Conversations.
const questionSizes = { desktop: [[1280, 850]], phone: [[390, 844], [412, 915], [320, 568]] };
async function checkQuestions(window, size, theme) {
  const run = code => window.webContents.executeJavaScript(code);
  const command = (method, options) => window.webContents.debugger.sendCommand(method, options);
  const places = [...questionSizes[size].map(([width, height]) => ['Home', width, height]), ['Conversations', ...questionSizes[size][0]]];
  for (const [place, width, height] of places) {
    const name = [size, theme, 'question', place.toLowerCase(), width].join('-');
    const check = (ok, what, detail) => { if (!ok) throw Error(what + ': ' + JSON.stringify({ name, detail })); };
    const shot = async step => { await pause(120); await screenshot(window, name + '-' + step); };
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
    // The answer goes to a stand-in for the host, which counts requests and replies when told to.
    await run(`(() => {
      window.realFetch ??= window.fetch;
      window.answers = [];
      window.fetch = (url, options) => !String(url).startsWith('/api/change') ? window.realFetch(url, options)
        : new Promise((resolve, reject) => window.answers.push({ body: JSON.parse(options.body), resolve, reject }));
      const option = (id, label, description) => ({ id, label, description });
      window.sampleQuestion = { ID: '${name}', OfficeID: office.ID, AgentID: office.Lead, TaskID: '', State: 'open', kind: 'decision',
        blocking: true, requiresHuman: true, items: [
          { id: 'check', multiSelect: false, question: 'May the reviewer run one more check with the new code, before anything is published?',
            options: [option('yes', 'Yes, one check (recommended)', 'Prints only names, percentages and reset times, and changes nothing.'),
              option('no', 'No further check', 'Publish with the tests that use sample replies only.')] },
          { id: 'publish', multiSelect: false, question: 'How should the change be published? It covers eleven files and adds tests and a README paragraph.',
            options: [option('merge', 'Open a pull request and merge if the builds pass (recommended)', 'Merge after every platform build succeeds.'),
              option('pr', 'Open a pull request only', 'You review and merge it yourself.'),
              option('wait', 'Wait', 'Keep the change uncommitted for now.')] }] };
      window.sampleOffice = state => ({ ...office, Revision: office.Revision + 1, Running: null, Queue: [],
        Questions: [{ ...window.sampleQuestion, State: state }],
        Inbox: [{ From: 'Orchestrator', To: 'You', Text: 'The review is finished.', Time: new Date().toISOString(), AgentIDs: [office.Lead] }] });
      if ('${place}' === 'Conversations') { page = 'Conversations'; needsView = true; }
      update([window.sampleOffice('open')]);
    })()`);
    await pause(150);
    // What the operator can see: the card clipped by the window and by every pane that scrolls it.
    const read = () => run(`(() => {
      const card = document.querySelector('.question-card');
      if (!card) return { gone: true, requests: window.answers.length };
      const view = { top: 0, bottom: innerHeight };
      let pane = null;
      for (let node = card.parentElement; node && node !== document.body; node = node.parentElement) {
        if (getComputedStyle(node).overflowY === 'visible') continue;
        const box = node.getBoundingClientRect();
        view.top = Math.max(view.top, box.top);
        view.bottom = Math.min(view.bottom, box.bottom);
        pane ??= node;
      }
      const box = card.getBoundingClientRect(), groups = [...card.querySelectorAll('fieldset')];
      const starts = node => { const top = node.getBoundingClientRect().top; return top >= view.top - 1 && top <= view.bottom - 40; };
      const button = card.querySelector('button[type=submit]'), style = getComputedStyle(button);
      const message = card.querySelector('[role=status]'), error = card.querySelector('[role=alert]');
      return { requests: window.answers.length, message: message.textContent, messageShown: message.offsetHeight > 0,
        error: error.textContent, errorShown: error.offsetHeight > 0,
        missing: groups.map(group => group.classList.contains('missing')).join(),
        outlined: groups.map(group => getComputedStyle(group).outlineStyle !== 'none').join(),
        flagged: groups.map(group => group.querySelector('.question-flag').offsetHeight > 0).join(),
        starts: groups.map(starts).join(), focus: document.activeElement?.id || '',
        checked: [...card.querySelectorAll('input:checked')].map(input => input.id.split('-').slice(-2).join('-')).join(),
        disabled: button.disabled, fill: style.backgroundColor, ink: style.color, cursor: style.cursor, opacity: style.opacity,
        height: Math.round(box.height), offset: Math.round(box.top - view.top),
        shown: Math.round(Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)),
        paneScroll: pane?.scrollTop ?? 0, pageScroll: document.scrollingElement.scrollTop,
        wide: card.scrollWidth > card.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 2 };
    })()`);
    // Scroll to a control as an operator would, then press it with the mouse.
    const click = async selector => {
      const point = await run(`(async () => {
        const node = document.querySelector('.question-card').querySelector(${JSON.stringify(selector)});
        node.scrollIntoView({ block: 'nearest' });
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const box = node.getBoundingClientRect(), x = box.left + Math.min(box.width / 2, 60), y = box.top + box.height / 2;
        return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
      })()`);
      check(point.hit, 'Cannot reach ' + selector, point);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await command('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await pause(80);
    };
    const send = 'button[type=submit]', option = (item, choice) => 'fieldset:nth-of-type(' + item + ') label:nth-of-type(' + choice + ')';
    // The page redraws on every update from the host. Nothing the operator did may move or vanish.
    const redraw = async () => {
      const before = await read();
      await run("update([{ ...office, Revision: office.Revision + 1 }])");
      await pause(60);
      const after = await read();
      for (const key of ['message', 'error', 'missing', 'checked', 'disabled', 'focus', 'paneScroll', 'pageScroll', 'shown'])
        check(after[key] === before[key], 'A page update changed ' + key, { before, after });
      return after;
    };

    let state = await read();
    check(!state.gone && !state.wide, 'The question card is missing or too wide', state);
    if (place === 'Home') {
      // Room to read and answer, starting at the first question. A page too short to scroll further shows the whole card.
      check(state.shown >= Math.min(state.height, 320) && state.offset >= 0 && (state.offset <= 40 || state.shown === state.height) &&
        state.starts.startsWith('true'),
        'The card on Home has too little room or does not open at the first question', state);
    }
    check(!state.disabled && !state.message && !state.messageShown && state.missing === 'false,false' && state.flagged === 'false,false',
      'An untouched card already looks wrong', state);
    const ready = state.fill;
    await shot('open');

    await click(send);
    state = await read();
    check(state.requests === 0 && state.message === 'Still needs an answer: questions 1 and 2 of 2' && state.messageShown &&
      state.missing === 'true,true' && state.outlined === 'true,true' && state.flagged === 'true,true' && state.starts.startsWith('true') &&
      state.focus === name + '-0-0' && !state.disabled && state.fill === ready,
      'Send answer with nothing answered', state);
    await shot('missing-both');

    await click(option(2, 2));
    state = await redraw();
    check(state.message === 'Still needs an answer: question 1 of 2' && state.missing === 'true,false' && state.outlined === 'true,false' &&
      state.flagged === 'true,false' && state.checked === '1-1', 'Second question only', state);
    await click(send);
    state = await redraw();
    check(state.requests === 0 && state.message === 'Still needs an answer: question 1 of 2' && state.starts.startsWith('true') &&
      state.focus === name + '-0-0', 'Send answer with the first question missing', state);
    await shot('missing-first');

    await click(option(1, 1));
    state = await redraw();
    check(state.requests === 0 && !state.message && !state.messageShown && state.missing === 'false,false' && state.outlined === 'false,false' &&
      state.checked === '0-0,1-1' && !state.disabled && state.fill === ready, 'Both questions answered', state);

    // One press sends one request. Until the host replies the button is disabled and looks it.
    await click(send);
    state = await redraw();
    check(state.requests === 1 && state.disabled && state.fill !== ready && state.cursor === 'not-allowed', 'The button does not look disabled while sending', state);
    await shot('sending');
    await run("document.querySelector('.question-card button[type=submit]').click()");
    check((await read()).requests === 1, 'A second press sent a second request');
    await run("window.answers[0].reject(TypeError('Failed to fetch'))");
    await pause(60);
    state = await redraw();
    check(state.error === 'Failed to fetch' && state.errorShown && !state.disabled && state.fill === ready && state.checked === '0-0,1-1',
      'A failed answer is not reported or cannot be sent again', state);
    await shot('failed');

    await click(send);
    state = await read();
    check(state.requests === 2 && state.disabled && !state.error, 'The answer was not sent again', state);
    const sent = await run(`(() => {
      const { body, resolve } = window.answers[1];
      resolve(new Response(JSON.stringify([window.sampleOffice('answered')])));
      return body;
    })()`);
    check(sent.Action === 'answer' && sent.ID === name && JSON.stringify(sent.Answers) ===
      '[{"id":"check","choices":["yes"],"text":""},{"id":"publish","choices":["pr"],"text":""}]', 'The wrong answer was sent', sent);
    await waitFor(window, "!document.querySelector('.question-card')");
    check((await read()).requests === 2, 'An extra request followed the answer');
    await run("window.fetch = window.realFetch; page = 'Home'; needsView = false; render()");
  }
  await command('Emulation.clearDeviceMetricsOverride');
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
    await waitFor(window, "document.querySelectorAll('#usage .usage-item').length === 3");
    await waitFor(window, "/Claude session 13 percent used/.test(document.querySelector('#usage > summary').getAttribute('aria-label'))");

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
            // Phones leave out the office name, so the page name comes first.
            const first = [crumb, document.querySelector('#page')].find(node => node.offsetWidth);
            return { inset: first.getBoundingClientRect().left - row.getBoundingClientRect().left,
              font: getComputedStyle(first).fontSize, gap: getComputedStyle(row).columnGap };
          })()`);
          if (header.inset !== 12 || header.font !== '12px' || header.gap !== (size === 'phone' ? '7px' : '13px'))
            throw Error('Breadcrumb spacing or text differs from Home: ' + JSON.stringify({ size, theme, page, header }));
          await checkTitleBar(window, { size, theme, page });
          if (page === 'Version Control' && state.prBackground !==
              (theme === 'dark' ? 'rgb(32, 42, 40)' : 'rgb(255, 255, 255)'))
            throw Error('PR list did not change theme: ' + JSON.stringify({ size, theme, state }));
          if (['Home', 'Conversations', 'Agents', 'Version Control'].includes(page)) {
            await window.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
            await pause(240);
            await screenshot(window, size + '-' + theme + '-' + page.toLowerCase().replace(' ', '-'));
          }
          if (page === 'Home') {
            await checkUsage(window, size, theme);
            await checkQuestions(window, size, theme);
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
    if (Object.values(usageCalls).some(count => count !== 1))
      throw Error('Each service should be checked once: ' + JSON.stringify(usageCalls));
    console.log('Display screenshots: ' + output);
    exitCode = 0;
  } catch (error) {
    console.error(error);
  } finally {
    finish();
  }
}).catch(error => { console.error(error); app.exit(1); });
