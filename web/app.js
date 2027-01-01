const $ = (selector) => document.querySelector(selector);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const paths = {
  Edit: 'M4 20l4-1 12-12-3-3L5 16z M14 7l3 3',
  Pause: 'M8 5v14 M16 5v14',
  Enable: 'M7 4l12 8-12 8z',
  Delete: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 10v7 M14 10v7',
  Session: 'M5 5h14v11H9l-4 4z',
  Home: 'M3 10 12 3l9 7v10h-6v-7H9v7H3z',
  Tasks: 'M3 4h18v16H3z M9 4v16 M15 4v16',
  'Version Control': 'M7 8v9 M17 17v-4q0-7-6-7 m3-3-3 3 3 3 M9 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M9 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M19 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  Conversations: 'M3 14l3-9h12l3 9v5H3z M3 14h5l2 3h4l2-3h5',
  Automations: 'M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9 M12 7v5l4 2',
  Agents:
    'M16 21v-2a5 5 0 0 0-10 0v2 M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 5q6 3 1 7 M18 15q4 1 4 5',
};
const icon = (key) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + paths[key] + '"/></svg>';
function cardAction(action, id, glyph, label = glyph) {
  return '<button type="button" data-' + action + '="' + esc(id) + '">' + icon(glyph) + esc(label) + '</button>';
}
const stages = ['To-Do', 'In-Progress', 'Blocked', 'Needs-Input', 'Done'];
const colors = ['#8e9c91', '#518fbc', '#b76552', '#c29233', '#4e8c67'];
let offices = [],
  office,
  page = 'Home',
  busy = false,
  draft = {},
  revision = '',
  modalAction,
  timer;
const windowParams = new URLSearchParams(location.search);
const managingOffices = windowParams.get('view') === 'manage';
let selectedOffice = windowParams.get('office') ?? localStorage.getItem('captain-office');
let managerPopup;
const credentials = new URLSearchParams(location.hash.slice(1));
async function connect() {
  const admin = credentials.get('desktop'),
    code = credentials.get('pair');
  if (admin || code) history.replaceState(null, '', location.pathname + (location.search || ''));
  if (admin) {
    localStorage.setItem('captain-token', admin);
    localStorage.setItem('captain-admin', 'yes');
  } else if (code) {
    const res = await fetch('/api/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw Error(await res.text());
    localStorage.setItem('captain-token', (await res.json()).token);
    localStorage.removeItem('captain-admin');
  }
  $('#pair').hidden = !localStorage.getItem('captain-admin');
  await refresh();
  setInterval(refresh, 1800);
  // The Manage Offices window has no title bar to show usage in.
  if (!managingOffices) CaptainUsage.start(api);
  // Keeps the working line's clock moving between refreshes.
  setInterval(() => {
    for (const node of document.querySelectorAll('[data-since]'))
      node.textContent = elapsed(Date.now() - Date.parse(node.dataset.since));
  }, 1000);
  setInterval(() => {
    for (const node of document.querySelectorAll('[data-pr-opened]'))
      node.textContent = relativeAge(node.dataset.prOpened);
  }, 60000);
}
function toast(msg) {
  $('#toast').textContent = msg;
  clearTimeout(timer);
  timer = setTimeout(() => ($('#toast').textContent = ''), 3800);
}
// The host sends whole conversations once, then only messages saved since stateCursor.
let stateCursor = '';
const inboxes = new Map();
const rowCache = new Map();
function mergeState(data) {
  if (Array.isArray(data)) return data;
  const [epoch, seq] = data.Cursor.split(':'), [heldEpoch, heldSeq] = stateCursor.split(':');
  // An answer older than one already merged must not undo newer messages.
  const stale = epoch === heldEpoch && Number(seq) < Number(heldSeq);
  let complete = true;
  for (const o of data.Offices) {
    if (o.Inbox) inboxes.set(o.ID, o.Inbox);
    else {
      const known = inboxes.get(o.ID) || [];
      if (!stale) {
        known.length = o.InboxLength;
        for (const [index, message] of o.InboxChanges) known[index] = message;
      }
      inboxes.set(o.ID, known);
      for (let i = 0; i < known.length; i++) if (!known[i]) complete = false;
    }
    o.Inbox = inboxes.get(o.ID).filter(Boolean);
    // Questions and tasks arrive as their current order plus the rows that changed.
    for (const [list, order, changes] of [['Questions', 'QuestionOrder', 'QuestionChanges'], ['Tasks', 'TaskOrder', 'TaskChanges']]) {
      const key = o.ID + '/' + list;
      if (o[list]) { rowCache.set(key, new Map(o[list].map((row) => [row.ID, row]))); continue; }
      const known = rowCache.get(key) || new Map();
      if (!stale) {
        for (const row of o[changes]) known.set(row.ID, row);
        for (const id of known.keys()) if (!o[order].includes(id)) known.delete(id);
        if (o[order].some((id) => !known.has(id))) complete = false;
      }
      rowCache.set(key, known);
      o[list] = o[order].map((id) => known.get(id)).filter(Boolean);
    }
  }
  for (const id of inboxes.keys()) if (!data.Offices.some((o) => o.ID === id)) inboxes.delete(id);
  for (const key of rowCache.keys()) if (!data.Offices.some((o) => key.startsWith(o.ID + '/'))) rowCache.delete(key);
  // A gap means this copy and the host disagree; ask for everything next time.
  if (!complete) stateCursor = '';
  else if (!stale) stateCursor = data.Cursor;
  return data.Offices;
}
async function api(change, route) {
  const response = await fetch(route || (change ? '/api/change' : '/api/state') + '?since=' + encodeURIComponent(stateCursor), {
    method: change ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + (localStorage.getItem('captain-token') || ''),
      'Content-Type': 'application/json',
    },
    body: change ? JSON.stringify(change) : undefined,
  });
  if (!response.ok) throw Error(await response.text());
  return route ? response.json() : mergeState(await response.json());
}
function update(list) {
  offices = list;
  office = list.find((o) => o.ID === selectedOffice);
  $('#connection').textContent = 'Host connected';
  paintOffices();
  if (managingOffices || !office || page === 'Offices') {
    const next = 'choose:' + list.map((o) => o.ID + ':' + o.Name + ':' + o.Revision + ':' + Boolean(o.Running)).join('|');
    if (next !== revision) {
      revision = next;
      renderOfficeChooser();
    }
    return;
  }
  if (typeof history !== 'undefined' && !location.search)
    history.replaceState(null, '', '/?office=' + encodeURIComponent(office.ID));
  document.title = office.Name + ' · CaptainAI';
  for (const k of ['Tasks', 'Queue', 'Inbox', 'Questions']) office[k] ??= [];
  $('#crumb').title = $('#crumb').textContent = office.Name;
  const next =
    office.ID +
    ':' +
    office.Revision +
    ':' +
    page +
    ':' +
    office.Agents.map((a) => a.Context + agentStatus(a)).join('|');
  if (next !== revision) {
    revision = next;
    render();
  }
}
function selectingConversation() {
  const input = document.activeElement;
  if (input?.id === 'message' && input.selectionStart !== input.selectionEnd) return true;
  const selected = window.getSelection();
  if (!selected || selected.isCollapsed) return false;
  return [selected.anchorNode, selected.focusNode].some((node) => {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(element?.closest('.session-message'));
  });
}
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const latest = await api();
    // Replacing the transcript DOM mid-selection clears the native copy range.
    if (!office || (!resizingHome && !selectingConversation())) update(latest);
  } catch (e) {
    $('#connection').textContent = 'Disconnected';
    if (!office)
      $('#content').innerHTML =
        '<div class="wrap"><h1>Connect to your office</h1><p class="sub">' +
        esc(e.message) +
        '</p></div>';
  } finally {
    busy = false;
  }
}
async function change(values) {
  const result = await api({ OfficeID: office?.ID, Revision: office?.Revision, ...values });
  if (values.Action === 'office' && !managingOffices) {
    selectOfficeForWindow(result.at(-1).ID);
    page = 'Home';
  } else if (values.Action === 'deleteOffice' && selectedOffice === values.OfficeID) {
    selectedOffice = '';
    if (localStorage.getItem('captain-office') === values.OfficeID) localStorage.removeItem('captain-office');
    page = 'Offices';
  }
  update(result);
}
function dialog(title, fields, label, action) {
  $('#dialogtitle').textContent = title;
  $('#fields').innerHTML = fields;
  $('#cancel-task').hidden = true;
  $('#cancel-task').onclick = null;
  $('#submit').textContent = label;
  $('#submit').disabled = false;
  $('#formerror').textContent = '';
  modalAction = action;
  $('#dialog').showModal();
}
$('#close').onclick = () => $('#dialog').close();
$('#form').onsubmit = async (e) => {
  e.preventDefault();
  $('#submit').disabled = true;
  const action = modalAction;
  try {
    if (await action(Object.fromEntries(new FormData(e.target))) !== false) $('#dialog').close();
  } catch (err) {
    $('#formerror').textContent = err.message;
  } finally {
    if (modalAction === action) $('#submit').disabled = false;
  }
};
const field = (name, label, value = '', required = false) =>
  '<label>' +
  label +
  '<input name="' +
  name +
  '" value="' +
  esc(value) +
  '" ' +
  (required ? 'required' : '') +
  '></label>';
const area = (name, label, value = '') =>
  '<label>' + label + '<textarea name="' + name + '">' + esc(value) + '</textarea></label>';
function select(name, label, options, value) {
  return (
    '<label>' +
    label +
    '<select name="' +
    name +
    '">' +
    optionList(options, value) +
    '</select></label>'
  );
}
function optionList(options, value) {
  return options
    .map(
      ([key, text]) =>
        '<option value="' +
        esc(key) +
        '" ' +
        (key === value ? 'selected' : '') +
        '>' +
        esc(text) +
        '</option>',
    )
    .join('');
}
function openOfficeMenu() {
  if (managerPopup && !managerPopup.closed) return managerPopup.focus();
  managerPopup = window.open('/?view=manage&office=' + encodeURIComponent(office?.ID || ''),
    '_blank', 'popup,width=740,height=720');
  if (managerPopup) managerPopup.focus();
  else toast('Allow the Manage Offices popup to open.');
}
function selectOfficeForWindow(id) {
  selectedOffice = id;
  localStorage.setItem('captain-office', id);
  if (typeof history !== 'undefined') history.replaceState(null, '', '/?office=' + encodeURIComponent(id));
}
function openManagedOffice(id) {
  if (!window.opener || window.opener.closed) {
    location.replace('/?office=' + encodeURIComponent(id));
    return;
  }
  if (id === office?.ID) return window.close();
  const replace = () => {
    window.opener.postMessage({type:'captain-select-office', id}, location.origin);
    window.close();
  };
  if (!office) return replace();
  const target = offices.find(o => o.ID === id);
  dialog('Open ' + target.Name + '?',
    '<p>' + esc(office.Name) + ' is currently displayed. Choose where to open ' + esc(target.Name) + '.</p>' +
    '<div class="office-card-actions"><button type="button" class="outline" id="office-add-window">Open in another window</button>' +
    '<button type="button" id="office-open-cancel">Cancel</button></div>',
    'Replace current office', replace);
  $('#office-open-cancel').onclick = () => $('#dialog').close();
  $('#office-add-window').onclick = () => {
    const added = window.open('/?office=' + encodeURIComponent(id), '_blank');
    if (!added) { $('#formerror').textContent = 'Allow the new office window to open.'; return; }
    added.focus();
    window.close();
  };
}
if (typeof window !== 'undefined') window.addEventListener?.('message', e => {
  if (!managerPopup || e.source !== managerPopup || e.origin !== location.origin ||
      e.data?.type !== 'captain-select-office' || typeof e.data.id !== 'string') return;
  // The manager may have just created this office ahead of this window's next poll.
  chooseOffice(e.data.id);
  void refresh();
});
function renderOfficeChooser() {
  if (managingOffices) {
    document.body.classList.add('office-manager-window');
    document.title = 'Manage Offices · CaptainAI';
  }
  homeObserver?.disconnect();
  resizingHome = false;
  $('#crumb').title = $('#crumb').textContent = 'Workspace';
  $('#page').title = $('#page').textContent = 'Offices';
  $('#nav').innerHTML = '';
  $('#content').innerHTML = '<div class="wrap office-setup"><h1>' +
    (offices.length ? 'Manage offices' : 'Set up your first office') + '</h1>' +
    '<p class="sub">' + (offices.length
      ? 'Open an office, change its name or orchestrator, or remove an office you no longer need.'
      : 'Choose a project folder, configure an orchestrator, and name your office.') + '</p>' +
    '<div class="office-menu-list">' + offices.map((o) =>
      '<div class="office-card"><div><strong>' + esc(o.Name) + '</strong>' +
      (o.ID === office?.ID ? '<span class="office-current">Currently displayed</span>' : '') +
      '<small>' + esc(o.Root) + '</small></div><div class="office-card-actions">' +
      '<button type="button" class="outline" data-office-option="' + esc(o.ID) + '">Open</button>' +
      '<button type="button" class="outline" data-office-properties="' + esc(o.ID) + '">Properties</button>' +
      '<button type="button" class="outline" data-office-remove="' + esc(o.ID) + '"' +
      (o.Running ? ' disabled title="Wait for the current run to finish"' : '') + '>Delete</button>' +
      '</div></div>').join('') +
    '<div class="office-card-actions"><button type="button" class="primary" data-office-option="+">Open a new office</button>' +
    (managingOffices ? '<button type="button" class="outline" id="office-manager-cancel">Cancel</button>' : '') +
    '</div></div></div>';
}
function openOfficeSetup() {
  let step = 0;
  let enginesPromise;
  const draft = { Root: '', Avatar: Math.floor(Math.random() * 16), LeadName: 'Orchestrator',
    LeadEngine: '', LeadModel: '', LeadEffort: 'medium', LeadCommand: '', LeadArgs: '', Name: '' };
  const remember = () => Object.assign(draft, Object.fromEntries(new FormData($('#form'))));
  dialog('Open a new office', '', 'Continue', () => false);
  async function showStep() {
    $('#formerror').textContent = '';
    $('#dialogtitle').textContent = ['1 of 3 · Project folder', '2 of 3 · Orchestrator', '3 of 3 · Office name'][step];
    $('#submit').textContent = step === 2 ? 'Create office' : 'Continue';
    $('#submit').disabled = step === 1;
    const back = step ? '<button type="button" class="outline setup-back" id="setup-back">← Back</button>' : '';
    if (step === 0) {
      $('#fields').innerHTML = '<p class="sub">Choose the existing folder CaptainAI will use for repository work. Project files stay in this folder.</p>' +
        field('Root', 'Absolute project folder on this host', draft.Root, true) +
        (window.captainFolders ? '<button type="button" class="outline" id="browse-repo">Browse folders…</button>' : '') + back;
      if (window.captainFolders) $('#browse-repo').onclick = async () => {
        try {
          const folder = await window.captainFolders.chooseRepository();
          if (folder && $('#browse-repo')) $('[name=Root]').value = folder;
        } catch (err) { $('#formerror').textContent = err.message; }
      };
    } else if (step === 1) {
      $('#fields').innerHTML = '<p class="sub">The orchestrator assigns work, reviews agent reports, and brings decisions to you. Choose the local AI CLI it will run.</p>' +
        '<p id="discovering" role="status">Checking engines on the office host…</p>' + back;
      $('#setup-back').onclick = () => { remember(); step--; void showStep(); };
      try {
        enginesPromise ??= api(null, '/api/engines');
        const engines = await enginesPromise;
        if (!$('#dialog').open || step !== 1) return;
        const options = engines.map((e) => [e.engine, e.engine]);
        options.push(['Custom', 'Other installed executable…']);
        $('#discovering').remove();
        $('#fields').insertAdjacentHTML('beforeend',
          avatarPicker(Number(draft.Avatar), []) +
          field('LeadName', 'Orchestrator name', draft.LeadName, true) +
          select('LeadEngine', 'AI engine', options, draft.LeadEngine || options[0][0]) +
          '<div id="setup-model"></div>' +
          field('LeadEffort', 'Reasoning effort', draft.LeadEffort) +
          '<div id="setup-custom">' +
          field('LeadCommand', 'Executable name or path on the host', draft.LeadCommand) +
          area('LeadArgs', 'Arguments (one per line)', draft.LeadArgs) +
          '<p class="sub">Arguments can use {model}, {effort}, {root}, and {prompt}.</p></div>');
        $('#fields').append($('#setup-back'));
        const engine = $('[name=LeadEngine]');
        function toggle() {
          const custom = engine.value === 'Custom';
          $('#setup-custom').hidden = !custom;
          $('[name=LeadCommand]').required = custom;
          const models = engines.find((e) => e.engine === engine.value)?.models || [];
          const current = engine.value === draft.LeadEngine ? draft.LeadModel : '';
          $('#setup-model').innerHTML = custom
            ? field('LeadModel', 'Model (optional)', current)
            : select('LeadModel', 'Model', [['', 'CLI default'], ...models.map((m) => [m.id, m.label])], current);
        }
        engine.onchange = toggle;
        toggle();
        $('#submit').disabled = false;
      } catch (err) {
        enginesPromise = undefined;
        if ($('#discovering')) $('#discovering').textContent = 'Could not read installed engines. Go back and continue to retry. ' + err.message;
      }
    } else {
      $('#fields').innerHTML = '<p class="sub">Give this office a name, then review what will be saved.</p>' +
        field('Name', 'Office name', draft.Name, true) +
        '<dl class="office-properties"><dt>Project folder</dt><dd>' + esc(draft.Root) +
        '</dd><dt>Orchestrator</dt><dd>' + esc(draft.LeadName) + ' · ' + esc(draft.LeadEngine) +
        (draft.LeadModel ? ' · ' + esc(draft.LeadModel) : ' · CLI default model') +
        ' · ' + esc(draft.LeadEffort || 'default effort') + '</dd></dl>' +
        '<p class="sub">CaptainAI will save the office and its settings. It will not copy or change project files.</p>' + back;
    }
    if (step) $('#setup-back').onclick = () => { remember(); step--; void showStep(); };
    modalAction = async (values) => {
      Object.assign(draft, values);
      if (step < 2) { step++; await showStep(); return false; }
      await change({ Action: 'office', Name: draft.Name, Root: draft.Root,
        Lead: { Name: draft.LeadName, Avatar: Number(draft.Avatar), Engine: draft.LeadEngine,
          Model: draft.LeadModel, Effort: draft.LeadEffort, Command: draft.LeadCommand,
          Args: draft.LeadArgs.split('\n').filter(Boolean) } });
    };
  }
  void showStep();
}
function showOfficeProperties(target) {
  const lead = target.Agents.find((a) => a.ID === target.Lead);
  dialog('Office properties',
    field('Name', 'Office name', target.Name, true) +
    '<dl class="office-properties"><dt>Project folder</dt><dd>' + esc(target.Root) +
    '</dd><dt>Orchestrator</dt><dd>' + portrait(lead) + ' ' + esc(lead.Name) +
    '</dd><dt>AI engine</dt><dd>' + esc(lead.Engine) +
    '</dd><dt>Model</dt><dd>' + esc(lead.Model || 'CLI default') +
    '</dd><dt>Reasoning effort</dt><dd>' + esc(lead.Effort || 'Default') + '</dd></dl>' +
    '<p class="sub">The project folder stays fixed for this office. Open a new office to use another folder.</p>' +
    '<div class="office-card-actions"><button type="button" class="outline" id="office-lead-settings">Edit orchestrator</button>' +
    '<button type="button" class="outline" id="office-guardrails">Permissions &amp; guardrails</button>' +
    '<button type="button" class="outline" id="office-webhook">Notifications</button>' +
    '<button type="button" class="outline" id="office-delete"' +
    (target.Running ? ' disabled title="Wait for the current run to finish"' : '') + '>Delete office</button></div>',
    'Save office name', (v) => change({ Action: 'renameOffice', OfficeID: target.ID,
      Revision: target.Revision, Name: v.Name }));
  $('#office-lead-settings').onclick = () => {
    $('#dialog').close();
    editAgent(lead, target);
  };
  $('#office-delete').onclick = () => { $('#dialog').close(); confirmOfficeDeletion(target); };
  $('#office-guardrails').onclick = () => { $('#dialog').close(); showGuardrails(target); };
  $('#office-webhook').onclick = () => { $('#dialog').close(); showWebhook(target); };
}
function showWebhook(target) {
  const status = target.WebhookStatus?.startsWith('Delivered ')
    ? 'Last delivery succeeded ' + new Date(target.WebhookStatus.slice(10)).toLocaleString() + '.'
    : target.WebhookStatus || 'No delivery since the host started.';
  dialog('Notifications',
    '<p>CaptainAI posts a short message to this webhook when a question needs you, a task is done, a run fails, or a notify automation fires. Slack-style incoming webhooks that accept JSON <code>{"text"}</code> work. Messages include question and task text, so use a private channel.</p>' +
    (target.WebhookHost ? '<p>Connected to ' + esc(target.WebhookHost) + '. ' + esc(status) +
      '</p><button type="button" class="outline" id="webhook-remove">Remove webhook</button>' : '') +
    field('Url', target.WebhookHost ? 'Replace with HTTPS webhook address' : 'HTTPS webhook address', '', true),
    'Save and send test', v => change({ Action: 'webhook', OfficeID: target.ID, Revision: target.Revision, Url: v.Url }));
  if (target.WebhookHost) $('#webhook-remove').onclick = async () => {
    try {
      await change({ Action: 'webhook', OfficeID: target.ID, Revision: target.Revision, Url: '' });
      $('#dialog').close();
    } catch (err) { $('#formerror').textContent = err.message; }
  };
}
function tokenCost(tokens, price) {
  return price ? ' · about $' + ((tokens * price) / 1e6).toFixed(2) : '';
}
function showGuardrails(target) {
  const p = target.Guardrails || { repository: 'origin', branch: 'main', push: 'allow',
    failureLimit: 0, dailyTokens: 0, agentDailyTokens: 0 };
  const paused = Object.entries(target.Failures || {}).filter(([, v]) => v.paused);
  const counts = target.DailyUsage?.day === new Date().toISOString().slice(0, 10) ? target.DailyUsage.agents : {};
  const limit = (key, label) => '<label>' + label + '<input type="number" min="0" step="1" required name="' +
    key + '" value="' + esc(p[key]) + '"></label>';
  dialog('Permissions & guardrails',
    '<fieldset><legend>Protected Git pushes</legend><p>Applies to pushes received by a self-managed Git server with the CaptainAI hooks installed. GitHub-hosted branches use GitHub rules.</p>' +
    field('repository', 'Receiver name', p.repository, true) + field('branch', 'Protected branch', p.branch, true) +
    select('push', 'When this branch receives a push', [['allow','Allow'],['ask','Ask me each time'],['block','Block']], p.push) +
    '<p>' + (target.ReceiverSeen ? 'Last receiver contact: ' + esc(new Date(target.ReceiverSeen).toLocaleString()) :
      target.ReceiverPaired ? 'Credential issued. Waiting for receiver contact.' : 'No receiver paired.') +
    '</p><button type="button" class="outline" id="receiver-setup">Receiver setup</button></fieldset>' +
    '<fieldset><legend>Worker permissions</legend>' +
    select('native', 'Provider approval requests', [['default','Provider defaults · Claude auto review'],['ask','Ask me for Bash, Edit and Write'],['block','Decline requests'],['files','Restricted file tools · Claude workers']], p.native || 'default') +
    '<p>Claude workers use provider auto review for routine commands and send permission requests to Needs You. Ask mode requires approval for Bash, Edit and Write. Restricted file tools confine Claude workers to workspace reads and approved edits, with shell tools disabled. Codex reviews untrusted commands when Ask mode is selected. Antigravity workers edit files under provider defaults, run only commands its own settings allow, and cannot use Ask or restricted modes.</p></fieldset>' +
    '<fieldset><legend>Run limits</legend><p>Zero disables a limit. Daily limits pause new turns and reset at midnight UTC.</p>' +
    select('interrupted', 'After a run is interrupted by closing or restarting the app', [['ask','Ask me whether to resume'],['resume','Resume automatically']], p.interrupted || 'ask') +
    '<p>Resuming sends the agent back to the same turn in its saved session and tells it to check what is already done first. After two automatic attempts on one turn, or for a custom command, CaptainAI asks you.</p>' +
    limit('failureLimit', 'Pause a task after repeated worker failures') +
    limit('dailyTokens', 'Reported tokens per office per day') + limit('agentDailyTokens', 'Reported tokens per agent per day') +
    '<label>Estimated price per million tokens (US dollars, zero hides cost)<input type="number" min="0" step="any" required name="tokenPrice" value="' + esc(p.tokenPrice || 0) + '"></label>' +
    target.Agents.map(a => '<p>' + esc(a.Name) + ' · ' + (a.Engine === 'Custom' ? 'usage unavailable' :
      (counts[a.ID] || 0).toLocaleString() + ' tokens today' + tokenCost(counts[a.ID] || 0, p.tokenPrice)) + '</p>').join('') +
    (p.tokenPrice ? '<p>Office today · ' + Object.values(counts).reduce((n, v) => n + v, 0).toLocaleString() + ' tokens' +
      tokenCost(Object.values(counts).reduce((n, v) => n + v, 0), p.tokenPrice) + '</p>' : '') +
    paused.map(([id]) => '<button type="button" class="outline" data-guard-resume="' + esc(id) + '">Resume ' +
      esc(target.Tasks.find(t => t.ID === id)?.Title || 'task') + '</button>').join('') + '</fieldset>' +
    '<fieldset><legend>Verify worker results</legend><p>After each completed work turn the host runs this command in the worker’s folder and gives the orchestrator the result with the workspace’s latest commit and uncommitted files. While it fails, the orchestrator cannot mark that task Done. Leave the command empty to turn this off. The command runs without a shell; for a shell line use an executable such as /bin/zsh with the arguments -lc and the line.</p>' +
    field('verifyCommand', 'Executable', p.verifyCommand || '') +
    area('verifyArgs', 'Arguments, one per line', (p.verifyArgs || []).join('\n')) + '</fieldset>',
    'Save guardrails', v => change({ Action: 'guardrails', OfficeID: target.ID, Revision: target.Revision,
      Guardrails: { version: 1, repository: v.repository, branch: v.branch, push: v.push, native: v.native,
        failureLimit: Number(v.failureLimit), dailyTokens: Number(v.dailyTokens), agentDailyTokens: Number(v.agentDailyTokens),
        tokenPrice: Number(v.tokenPrice), interrupted: v.interrupted, verifyCommand: v.verifyCommand,
        verifyArgs: v.verifyArgs.split('\n').filter(Boolean) } }));
  document.querySelectorAll('[data-guard-resume]').forEach(b => b.onclick = async () => {
    try { await change({ Action: 'resumeGuardrail', OfficeID: target.ID, Revision: target.Revision, ID: b.dataset.guardResume });
      $('#dialog').close(); } catch (err) { $('#formerror').textContent = err.message; }
  });
  $('#receiver-setup').onclick = () => {
    $('#dialog').close();
    dialog('Pair Git receiver',
      '<p>On the receiving Git server, install git-receiver.cjs as described in the CaptainAI README. Keep its configuration readable only by the receiver account. Issuing a credential replaces the previous one.</p>',
      'Issue receiver credential', async () => {
        const { token } = await api({ OfficeID: target.ID }, '/api/pair-receiver');
        $('#dialog').close();
        dialog('Receiver configuration', '<p>Save this JSON on the receiving server. For a remote receiver, use the HTTPS address of your CaptainAI host.</p><pre class="receiver-config">' +
          esc(JSON.stringify({ origin: location.origin, token }, null, 2)) + '</pre>', 'Close', () => {});
        return false;
      });
  };
}
function confirmOfficeDeletion(target) {
  if (target.Running) return toast('Wait for the current office run to finish before deleting it.');
  dialog('Delete ' + target.Name + '?',
    '<p>Deleting this office permanently removes its CaptainAI task board, conversations, questions, automations, queued work, agent settings, and uploaded attachments. Running work must finish first.</p>' +
    '<p class="sub">The project folder, its files, and dedicated agent worktrees stay on disk.</p>' +
    field('ConfirmName', 'Type ' + esc(target.Name) + ' to confirm', '', true),
    'Delete office', (v) => change({ Action: 'deleteOffice', OfficeID: target.ID,
      Revision: target.Revision, ConfirmName: v.ConfirmName }));
}
function chooseOffice(key) {
  if (key === 'properties') return showOfficeProperties(office);
  if (key === '+') return openOfficeSetup();
  if (managingOffices) return openManagedOffice(key);
  selectOfficeForWindow(key);
  page = 'Home';
  update(offices);
}
document.addEventListener('captain-office-properties', () => {
  if (!office || $('#dialog').open) return;
  chooseOffice('properties');
});
$('#pair').onclick = async () => {
  try {
    const res = await fetch('/api/pair', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + localStorage.getItem('captain-token') },
    });
    if (!res.ok) throw Error(await res.text());
    const { code, origin, devices } = await res.json();
    dialog(
      'Pair a phone',
      '<p>Enter the HTTPS address that reaches this host from your phone. The link grants office control and expires in five minutes.</p>' +
        (devices ? '<p>' + devices + (devices === 1 ? ' device is' : ' devices are') +
          ' paired and will stay paired until you unpair. <button type="button" class="outline" id="unpair">Unpair all devices</button></p>' : '') +
        field(
          'origin',
          'Remote HTTPS address',
          origin || localStorage.getItem('captain-origin') || '',
          true,
        ),
      'Create link',
      async (v) => {
        const url = new URL(v.origin);
        if (url.protocol !== 'https:')
          throw Error('Use the HTTPS address of the host or its reverse proxy.');
        localStorage.setItem('captain-origin', url.origin);
        setTimeout(
          () =>
            dialog(
              'Phone pairing link',
              area('link', 'Open on your phone within five minutes', url.origin + '/#pair=' + code),
              'Close',
              async () => {},
            ),
          0,
        );
      },
    );
    if (devices) $('#unpair').onclick = async () => {
      try {
        await api({}, '/api/unpair');
        $('#dialog').close();
        toast('All paired devices were removed.');
      } catch (err) { $('#formerror').textContent = err.message; }
    };
  } catch (err) {
    toast(err.message);
  }
};
const nameOf = (id) => office.Agents.find((a) => a.ID === id)?.Name || 'Unassigned';
function toolbar(sub, action = '') {
  return '<div class="title"><div class="sub">' + esc(sub) + '</div>' + action + '</div>';
}
function title(name, sub, action = '') {
  return (
    '<div class="title"><div><h1>' +
    esc(name) +
    '</h1><div class="sub">' +
    esc(sub) +
    '</div></div>' +
    action +
    '</div>'
  );
}
let sessionID = '',
  inboxRecipient = '';
const expandedTurns = new Set(),
  sending = new Set(),
  steeringDrafts = new Map(),
  scrollPositions = new Map();
function recipient() {
  const key =
    page === 'Session' ? sessionID : page === 'Conversations' ? inboxRecipient : office.Lead;
  return office.Agents.find((a) => a.ID === key) || office.Agents.find((a) => a.ID === office.Lead);
}
function tasksFor(a, o = office) {
  return (o.Tasks || []).filter(
    (t) =>
      t.Assignee === a.ID || (a.ID === o.Lead && !t.Assignee && t.Status === 'Needs-Input'),
  );
}
let needsView = false;
function pendingQuestions(agent, o = office) {
  return (o.Questions || []).filter(
    (q) => q.State === 'open' && (!agent || (q.SubjectAgentID || q.AgentID) === agent.ID),
  );
}
function questionList(open) {
  if (!open.length) return '';
  // The list scrolls in Conversations and in a session, and keeps its place when the page redraws.
  const place = [office.ID, 'questions', page, needsView ? 'needs' : sessionID].join('/');
  return (
    '<div class="question-list" data-board-scroll="' + esc(place) + '">' +
    open.map((q) => '<div data-answer-question="' + esc(q.ID) + '"></div>').join('') +
    '</div>'
  );
}
function inboxFilter(mode) {
  const label =
    mode === 'all' ? 'All conversations' : 'Needs You (' + pendingQuestions().length + ')';
  const pressed =
    page === 'Conversations' ? ' aria-pressed="' + ((mode === 'needs') === needsView) + '"' : '';
  return (
    '<button type="button" class="outline" data-inbox-mode="' +
    mode +
    '"' +
    pressed +
    '>' +
    label +
    '</button>'
  );
}
function agentStatus(a, o = office) {
  if (pendingQuestions(a, o).length) return 'Needs You';
  if (o.Running?.AgentID === a.ID) return o.Running.Kind === 'compact' ? 'Compacting' : 'Working';
  const tasks = tasksFor(a, o);
  if (
    tasks.some(
      (t) =>
        t.Status === 'Needs-Input' &&
        !(o.Questions || []).some(
          (q) => q.TaskID === t.ID && (q.State === 'review' || q.Delivery === 'queued'),
        ),
    )
  )
    return 'Awaiting input';
  if (o.Queue?.some((j) => j.AgentID === a.ID)) return 'Queued';
  if (a.LastError) return 'Failed';
  if (tasks.some((t) => t.Status === 'Blocked')) return 'Blocked';
  if (a.SessionState === 'sleeping' || (!a.SessionState && a.LastTurnEndedAt && Date.now() - a.LastTurnEndedAt >= 15 * 60_000)) return 'Sleeping';
  return 'Idle';
}
// A queued agent names the run it is behind, since an office runs one turn at a time.
function statusLabel(a, status = agentStatus(a), o = office) {
  const ahead = status === 'Queued' && o.Running && o.Running.AgentID !== a.ID &&
    o.Agents.find((v) => v.ID === o.Running.AgentID);
  return ahead ? 'Waiting for ' + ahead.Name : status;
}
function badge(a) {
  const status = agentStatus(a);
  return '<span class="session-status" data-state="' + status + '"><i></i>' + esc(statusLabel(a, status)) + '</span>';
}
// The orchestrator's status for one office, plus anything elsewhere in it worth switching for:
// an open question from any agent, or the specialist whose turn is running.
function officeStatus(o) {
  const lead = o.Agents.find((a) => a.ID === o.Lead);
  const questions = pendingQuestions(undefined, o).length;
  if (questions)
    return { state: 'Needs You', label: 'Needs You' + (questions > 1 ? ' · ' + questions + ' questions' : '') };
  if (!lead) return { state: 'Idle', label: 'Idle' };
  const state = agentStatus(lead, o);
  const worker = o.Running && o.Running.AgentID !== lead.ID &&
    o.Agents.find((a) => a.ID === o.Running.AgentID);
  if (worker && state !== 'Queued')
    return { state: 'Working', label: state + ' · ' + worker.Name + ' working' };
  return { state, label: statusLabel(lead, state, o) };
}
let switcherMarkup = '';
const officesCollapsed = () => localStorage.getItem('captain-offices-collapsed') === 'yes';
function paintOffices() {
  const region = $('#office-switcher');
  if (!region || managingOffices) return;
  const collapsed = officesCollapsed();
  // A closed list still says when an office that is not on screen is waiting on the operator.
  const waiting = collapsed
    ? offices.filter((o) => o.ID !== office?.ID && officeStatus(o).state === 'Needs You').length
    : 0;
  const markup = offices.length
    ? '<div class="office-switcher-head"><button type="button" id="toggle-offices" aria-expanded="' + !collapsed + '">' +
      '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>Offices</button>' +
      (waiting ? '<span class="office-waiting">' + waiting + (waiting === 1 ? ' needs' : ' need') + ' you</span>' : '') +
      (collapsed ? '' : '<button type="button" class="office-new" data-office-option="+" aria-label="New office" title="New office">+ New</button>') +
      '</div>' + (collapsed ? '' : '<div class="office-tabs">' + offices.map((o) => {
        const status = officeStatus(o);
        return '<button type="button" class="office-tab" data-office-switch="' + esc(o.ID) + '" title="' +
          esc(o.Name + ' — ' + o.Root) + '"' + (o.ID === office?.ID ? ' aria-current="true"' : '') +
          '><strong>' + esc(o.Name) + '</strong><span class="session-status" data-state="' + status.state +
          '"><i></i><span>' + esc(status.label) + '</span></span></button>';
      }).join('') + '</div>')
    : '';
  region.hidden = !markup;
  // Repainting only on change keeps keyboard focus and the list's scroll position between polls.
  if (markup === switcherMarkup) return;
  const focused = document.activeElement?.dataset?.officeSwitch;
  const previous = region.querySelector?.('.office-tabs');
  const scroll = [previous?.scrollTop || 0, previous?.scrollLeft || 0];
  region.innerHTML = switcherMarkup = markup;
  const list = region.querySelector?.('.office-tabs');
  if (!list) return;
  [list.scrollTop, list.scrollLeft] = scroll;
  if (focused) [...list.children].find((b) => b.dataset.officeSwitch === focused)?.focus({ preventScroll: true });
}
function contextPercent(value) {
  const text = String(value ?? '').trim();
  const ratio = text.match(/^([\d,.'\s]+)\s*\/\s*([\d,.'\s]+)(?:\s+tokens)?$/i);
  const direct = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  const count = (v) => Number(v.replace(/[,.‘'\s]/g, ''));
  const percent =
    ratio && count(ratio[2]) > 0
      ? (100 * count(ratio[1])) / count(ratio[2])
      : direct
        ? Number(direct[1])
        : NaN;
  return Number.isFinite(percent) ? Math.min(100, Math.max(0, Math.round(percent))) : null;
}
function contextMeter(a) {
  const used = contextPercent(a.Context);
  if (used === null && /^[\d,]+ tokens$/.test(a.Context || ''))
    return '<span class="ctx-meter" title="Token count reported. Context window size has not been reported.">' +
      esc(a.Context) + '</span>';
  const label = used === null ? 'Unavailable' : used + '%';
  return (
    '<span class="ctx-meter" title="Last reported model context, including instructions and tool definitions: ' +
    label +
    '"><span class="ctx-track" ' +
    (used === null
      ? 'aria-hidden="true"'
      : 'role="meter" aria-label="Context used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
        used +
        '"') +
    '><i style="width:' +
    (used ?? 0) +
    '%"></i></span><span>' +
    label +
    '</span></span>'
  );
}
const agentQueries = new Map();
function agentInfo(a) {
  const tasks = tasksFor(a);
  const job =
    office.Running?.AgentID === a.ID
      ? office.Running
      : office.Queue.find((j) => j.AgentID === a.ID);
  const task =
    office.Tasks.find((t) => t.ID === job?.TaskID) ||
    ['Needs-Input', 'Blocked', 'In-Progress', 'To-Do']
      .map((status) => tasks.find((t) => t.Status === status))
      .find(Boolean);
  const last = office.Inbox.findLast(
    (m) => m.From !== 'You' && m.AgentIDs?.includes(a.ID) && (m.From === a.Name || m.To === 'You'),
  );
  return { task, note: a.LastError || last?.Text || '' };
}
function rosterSearch(scope) {
  return (
    '<input type="search" id="' +
    scope +
    '-search" class="roster-search" aria-label="Search agents and notes" placeholder="Search agents and notes" value="' +
    esc(agentQueries.get(office.ID + '/' + scope) || '') +
    '">'
  );
}
function portrait(a) {
  const n = Number.isInteger(a.Avatar) ? a.Avatar : 0;
  return (
    '<span class="roster-avatar" aria-hidden="true" style="background-position:' +
    ((n % 4) * 100) / 3 +
    '% ' +
    (Math.floor(n / 4) * 100) / 3 +
    '%"></span>'
  );
}
function rosterRow(a, compact) {
  const { task, note } = agentInfo(a),
    status = agentStatus(a),
    lead = a.ID === office.Lead;
  const model = a.Model || 'Default model',
    engine = a.Engine === 'Custom' ? a.Command : a.Engine;
  const search = esc(
    [a.Name, model, engine, status, a.Effort, task?.Title, note.slice(0, 1024)]
      .join(' ')
      .toLowerCase(),
  );
  const id = esc(a.ID),
    avatar = portrait(a);
  const name =
    '<strong>' +
    esc(a.Name) +
    '</strong>' +
    (lead ? ' <small class="lead-tag">Orchestrator</small>' : '');
  if (compact)
    return (
      '<button class="rail-agent" data-session="' +
      id +
      '" data-search="' +
      search +
      '" ' +
      (page === 'Session' && sessionID === a.ID ? 'aria-current="page"' : '') +
      '>' +
      avatar +
      '<span class="rail-details"><span class="rail-name">' +
      name +
      '</span><span class="rail-model"><span>' +
      esc(a.Model || a.Engine) +
      '</span>' +
      badge(a) +
      '</span>' +
      contextMeter(a) +
      (task ? '<span class="rail-task">' + esc(task.Title) + '</span>' : '') +
      (pendingQuestions(a).length
        ? '<span class="rail-question">' + esc(pendingQuestions(a)[0].items[0].question) + '</span>'
        : '') +
      '</span></button>'
    );
  return (
    '<article class="roster-card ' +
    (lead ? 'roster-lead' : '') +
    '" data-search="' +
    search +
    '"><div class="roster-head">' +
    avatar +
    '<div class="roster-who"><h2>' +
    name +
    '</h2><span>' +
    esc(engine) +
    ' · ' +
    esc(model) +
    ' · Reasoning effort: ' +
    esc(a.Effort || 'default') +
    '</span></div>' +
    badge(a) +
    '</div>' +
    (task
      ? '<button class="roster-task" data-task="' +
        esc(task.ID) +
        '">' +
        esc(task.Title) +
        '</button>'
      : '') +
    agentProfile(a) +
    questionList(pendingQuestions(a)) +
    (note ? '<p class="roster-note">' + esc(note.slice(0, 280)) + '</p>' : '') +
    '<div class="roster-context"><span>Context</span>' +
    contextMeter(a) +
    '</div>' +
    (lead
      ? '<div class="roster-stats">' +
        [
          ['In progress', 'In-Progress'],
          ['Blocked', 'Blocked'],
          ['Needs you', 'Needs-Input'],
        ]
          .map(
            ([label, s]) =>
              '<span><b>' +
              office.Tasks.filter((t) => t.Status === s).length +
              '</b> ' +
              label +
              '</span>',
          )
          .join('') +
        '</div>'
      : '') +
    '<div class="card-actions">' +
    cardAction('edit', a.ID, 'Edit', lead ? 'Orchestrator settings' : 'Edit') +
    (lead ? '' : cardAction('delete', a.ID, 'Delete')) +
    cardAction('session', a.ID, 'Session', 'Open session') +
    '</div>' +
    '</article>'
  );
}
function expandedRoster() {
  return localStorage.getItem('captain-agent-tree/' + office.ID) === 'open';
}
function paintNavigation() {
  const open = expandedRoster();
  const roster =
    '<section id="agent-tree" ' +
    (open ? '' : 'hidden') +
    '>' +
    (open
      ? rosterSearch('rail') +
        '<div class="rail-list">' +
        office.Agents.map((a) => rosterRow(a, true)).join('') +
        '</div><p class="roster-empty" hidden>No matching agents</p>'
      : '') +
    '</section>';
  const links = ['Home', 'Tasks', 'Conversations', 'Automations', 'Version Control', 'Agents']
    .map((k) => {
      const active = k === page || (page === 'Session' && k === 'Agents');
      const link =
        '<button data-page="' +
        k +
        '" ' +
        (active ? 'class="active" aria-current="page"' : '') +
        '>' +
        icon(k) +
        k +
        '</button>';
      return k === 'Agents'
        ? '<div class="agents-nav-group"><div class="agents-branch">' +
            link +
            '<button id="toggle-roster" aria-controls="agent-tree" aria-expanded="' +
            open +
            '" aria-label="' +
            (open ? 'Collapse' : 'Expand') +
            ' agent list">' +
            '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>' +
            '</button></div>' + roster + '</div>'
        : link;
    })
    .join('');
  const oldTop = $('#agent-tree .rail-list')?.scrollTop || 0;
  $('#nav').innerHTML = links;

  document.body.classList.toggle('tree-open', open);
  if (open) {
    bindSearch('rail', $('#agent-tree'));
    $('#agent-tree .rail-list').scrollTop = oldTop;
  }
}
function bindSearch(scope, region) {
  const input = $('#' + scope + '-search');
  const filter = () => {
    const query = input.value.trim().toLowerCase();
    let hits = 0;
    for (const row of region.querySelectorAll('[data-search]')) {
      row.hidden = !row.dataset.search.includes(query);
      if (!row.hidden) hits++;
    }
    region.querySelector('.roster-empty').hidden = hits > 0;
  };
  input.oninput = () => {
    agentQueries.set(office.ID + '/' + scope, input.value);
    filter();
  };
  filter();
}
function sessionTitle(a) {
  return (
    '<div class="session-bar">' +
    portrait(a) +
    '<strong>' +
    esc(a.Name) +
    '</strong>' +
    badge(a) +
    '<span>' +
    esc(a.Engine) +
    '</span><button type="button" class="session-config" data-edit="' +
    esc(a.ID) +
    '">Settings</button></div>'
  );
}
function queueList(a, all = false) {
  const jobs = office.Queue.filter((j) => all || j.AgentID === a.ID || j.RequestedAgentID === a.ID);
  if (!jobs.length) return '';
  return (
    '<div class="session-queue"><strong>Queued · ' +
    jobs.length +
    '</strong>' +
    jobs
      .map(
        (j) =>
          '<div class="queued-row"><span>' +
          esc(nameOf(j.AgentID)) +
          ' · ' +
          esc(j.Brief) +
          (j.Attachments?.length ? ' · ' + j.Attachments.map((f) => esc(f.name)).join(', ') : '') +
          '</span>' +
          (j.MessageID
            ? '<button type="button" aria-label="Remove queued message" data-withdraw="' +
              esc(j.MessageID) +
              '">Remove</button>'
            : '') +
          '</div>',
      )
      .join('') +
    '</div>'
  );
}
const attachmentDrafts = new Map();
const iconButton = (path) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
  path +
  '"/></svg>';
const planeIcon = iconButton('m22 2-7 20-4-9-9-4 20-7ZM11 13 22 2');
const clipIcon = iconButton(
  'm8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2a2 2 0 0 1 1-1 M6 15l9-9',
);
function addFiles(key, files) {
  const staged = attachmentDrafts.get(key) || [];
  const incoming = Array.from(files);
  if (
    staged.length + incoming.length > 10 ||
    [...staged.map((f) => f.file), ...incoming].reduce((n, f) => n + f.size, 0) > 24 * 1024 * 1024
  ) {
    toast('Choose up to 10 attachments totaling 24 MiB or less.');
    return;
  }
  if (
    incoming.some((f) => /^image\/(jpeg|png|gif|webp)$/.test(f.type) && f.size > 7 * 1024 * 1024)
  ) {
    toast('Images must be 7 MiB or smaller.');
    return;
  }
  for (const file of incoming)
    staged.push({
      file,
      preview: /^image\/(png|jpeg|webp|gif)$/.test(file.type) ? URL.createObjectURL(file) : '',
    });
  attachmentDrafts.set(key, staged);
  render();
}
function filePayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('Could not read ' + file.name));
    reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  });
}
function draftChips(key) {
  return (attachmentDrafts.get(key) || [])
    .map(
      ({ file, preview }, i) =>
        '<div class="file-chip">' +
        (preview ? '<img src="' + esc(preview) + '" alt="">' : clipIcon) +
        '<span>' +
        esc(file.name) +
        '</span><button type="button" data-remove-file="' +
        i +
        '" aria-label="Remove ' +
        esc(file.name) +
        '">×</button></div>',
    )
    .join('');
}
function pasteFiles(data) {
  let files = Array.from(data?.files || []);
  if (!files.length)
    files = Array.from(data?.items || [])
      .filter((i) => i.kind === 'file')
      .map((i) => i.getAsFile())
      .filter(Boolean);
  const images = files.filter((f) => f.type.startsWith('image/'));
  return images.length ? images : files;
}
function pasteIntoComposer(event, key, input) {
  const data = event.clipboardData,
    files = pasteFiles(data);
  if (files.length) {
    event.preventDefault();
    addFiles(key, files);
    return;
  }
  // Browsers own ordinary text paste. On desktop Chromium sometimes exposes
  // only the text flavor of a native bitmap, so check during this paste gesture.
  if (!window.captainClipboard || !event.isTrusted) return;
  const read = window.captainClipboard.imageForPaste();
  if (!read) return;
  event.preventDefault();
  const text = data?.getData('text/plain') || '';
  const original = input.value,
    start = input.selectionStart,
    end = input.selectionEnd;
  const insertText = () => {
    if (!text) return;
    const current = $('#message');
    if (current && office.ID + '/' + recipient().ID === key) {
      if (current.value === original) current.setSelectionRange(start, end);
      if (document.activeElement === current && document.execCommand('insertText', false, text))
        return;
      current.setRangeText(text, current.selectionStart, current.selectionEnd, 'end');
      current.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const value = draft[key] ?? input.value;
      draft[key] = value.slice(0, start) + text + value.slice(end);
    }
  };
  return read
    .then((image) => {
      if (image?.error) {
        toast(image.error);
        return;
      }
      if (!image) {
        insertText();
        return;
      }
      const file = new File([image.bytes], 'paste-' + Date.now() + '.' + image.type.split('/')[1], {
        type: image.type,
      });
      addFiles(key, [file]);
    })
    .catch((err) => {
      if (text) insertText();
      else toast(err.message);
    });
}
function composerKey(e, input, submit) {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    input.setRangeText('\n', input.selectionStart, input.selectionEnd, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (!e.repeat && input.value.trim()) submit();
}
function composer() {
  const a = recipient(),
    key = office.ID + '/' + a.ID,
    pending = Boolean(office.Running || office.Queue.length);
  const steerRun = steeringDrafts.get(key);
  const available = office.SteerRunID && [office.Running?.AgentID, office.Running?.RequestedAgentID].includes(a.ID);
  const label = steerRun ? 'Steer active turn' : pending ? 'Queue message' : 'Send message';
  const locked = sending.has(key);
  const mode = '<div class="delivery-mode" role="group" aria-label="Message delivery">' +
    '<button type="button" data-mode="send" aria-pressed="' + !steerRun + '" title="Send in queue order"' +
    (locked ? ' disabled' : '') + '>Send</button>' +
    '<button type="button" data-mode="steer" aria-pressed="' + Boolean(steerRun) + '" title="' +
    (available ? 'Guide the active turn' : 'Steer requires an active Codex turn in this chat') + '"' +
    (!available || locked ? ' disabled' : '') + '>Steer</button></div>';
  const running = office.Running;
  const stop = running && running.Kind !== 'compact'
    ? '<button type="button" class="stop-turn" data-stop="' + esc(running.RunID) +
      '" title="End this turn and the commands it is running">Stop ' + esc(nameOf(running.AgentID)) + '</button>'
    : '';
  const composerLabel = steerRun ? 'Guide the active turn' :
    a.ID === office.Lead
      ? 'Message ' + a.Name
      : 'Message ' + nameOf(office.Lead) + ' about ' + a.Name;
  const targets =
    page === 'Conversations'
      ? '<select id="recipient" aria-label="Agent context for the orchestrator">' +
        office.Agents.map(
          (v) =>
            '<option value="' +
            esc(v.ID) +
            '" ' +
            (v.ID === a.ID ? 'selected' : '') +
            '>' +
            esc(v.Name) +
            '</option>',
        ).join('') +
        '</select>'
      : '<strong>' + esc(a.Name) + '</strong>';
  return (
    '<form class="session-compose" id="chat">' +
    queueList(a, page === 'Conversations') +
    '<div class="compose-target">' +
    targets +
    badge(a) + stop + mode +
    '</div><div class="draft-files">' +
    draftChips(key) +
    '</div><div class="session-input"><button id="attach" type="button" title="Attach files or images" aria-label="Attach files or images">' +
    clipIcon +
    '</button><textarea id="message" enterkeyhint="send" aria-label="' +
    esc(composerLabel) +
    '" placeholder="' +
    esc(composerLabel) +
    '…">' +
    esc(draft[key] || '') +
    '</textarea><button ' +
    (sending.has(key) || (!(draft[key] || '').trim() && !attachmentDrafts.get(key)?.length)
      ? 'disabled'
      : '') +
    ' type="submit" class="send-turn" aria-label="' +
    label +
    '" title="' +
    label +
    '">' +
    planeIcon +
    '</button></div><div class="session-meta"><span>' +
    esc(a.Model || a.Engine + ' default') +
    '</span><span>Reasoning effort: ' +
    esc(a.Effort || 'default') +
    '</span>' +
    (page === 'Agents' ? '' : '<span>' + esc(a.Context || 'Context unavailable') + '</span>') +
    ' </div></form>'
  );
}
function chatFileButton(file, action) {
  const thumbnail = /\.(png|gif|jpe?g|webp)$/i.test(file.name) && !(file.size > 2 * 1024 * 1024);
  return '<button type="button" class="file-chip" data-' + action + '="' + esc(file.id) +
    '" title="' + esc(file.relativePath || file.name) + '">' + (thumbnail ?
      '<img alt="" hidden data-thumbnail="' + esc(file.id) + '">' : clipIcon) + esc(file.name) + '</button>';
}
const chatThumbnails = new Map();
let thumbnailObserver;
function bindChatThumbnails() {
  thumbnailObserver?.disconnect();
  const images = document.querySelectorAll('[data-thumbnail]');
  if (!images.length) return;
  thumbnailObserver ??= new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      thumbnailObserver.unobserve(target);
      const img = target.querySelector('[data-thumbnail]');
      const url = '/api/output/' + encodeURIComponent(office.ID) + '/' + encodeURIComponent(img.dataset.thumbnail) + '?thumbnail=1';
      if (!chatThumbnails.has(url)) {
        const loaded = fetch(url, {headers:{Authorization:'Bearer ' + localStorage.getItem('captain-token')}})
          .then(async response => response.ok ? URL.createObjectURL(await response.blob()) : '').catch(() => '');
        chatThumbnails.set(url, loaded);
        if (chatThumbnails.size > 24) {
          const oldest = chatThumbnails.keys().next().value;
          chatThumbnails.get(oldest).then(src => { if (src) URL.revokeObjectURL(src); });
          chatThumbnails.delete(oldest);
        }
      }
      chatThumbnails.get(url).then(src => {
        if (src && img.isConnected) {
          img.onload = () => { img.hidden = false; };
          img.src = src;
        }
      });
    }
  });
  images.forEach(img => thumbnailObserver.observe(img.parentElement));
}
// Conversation rows follow three voices. People and agents speak in messages, tool
// calls are one quiet expandable line, and host status is a note. A byline names the
// sender and recipient whenever either changes from the row above.
const statusSenders = new Set(['Host', 'Automation', 'Office', 'Git receiver']);
const statusRecipients = new Set(['Office', 'Everyone', 'Board']);
const openTools = new Set();
function toolOf(e) {
  if (e.Tool) return e.Tool;
  // History from before commands were recorded carries only the activity line.
  if (e.From === 'You' || statusSenders.has(e.From) || e.QuestionID || e.RetryJob ||
      e.Outputs?.length || e.Attachments?.length) return;
  const used = /^Using ([A-Za-z_][\w.:-]{0,60})\.$/.exec(e.Text);
  if (used) return { name: used[1], detail: '' };
  const ran = /^Running ([\s\S]+)$/.exec(e.Text);
  if (ran && office.Agents.some((a) => a.Name === e.From && a.Engine === 'Codex'))
    return { name: 'Shell', detail: ran[1] };
}
// The first line of a command, without the login-shell wrapper Codex puts around it.
function commandLine(detail) {
  const line = detail.split('\n', 1)[0];
  const inner = /^\S*\/(?:ba|z)?sh -l?c (["'])(.*)\1$/.exec(line);
  return inner ? inner[2] : line;
}
function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
}
// Keep the worker's last report visible when a subsequent tool call is still running.
function homeActivity() {
  const job = office.Running;
  const questions = pendingQuestions();
  const title = job && office.Tasks.find(t => t.ID === job.TaskID)?.Title;
  const kind = { work: 'Working', review: 'Reviewing', chat: 'Responding', compact: 'Compacting context' };
  let html = '<div class="home-activity" data-board-scroll="' + esc(office.ID + '/activity') + '">';
  if (questions.length) html += inboxFilter('needs');
  else html += '<p>No open questions for you.</p>';
  if (job) {
    html += '<h2>' + esc(nameOf(job.AgentID)) + ' · ' + esc(kind[job.Kind] || 'Active') + '</h2>' +
      (title ? '<p><strong>' + esc(title) + '</strong></p>' : '');
    const report = job.RunID && office.Inbox.findLast(m => m.RunID === job.RunID &&
      m.From === nameOf(job.AgentID) && m.Text && !m.QuestionID && !toolOf(m));
    if (report) html += '<p><b>Last update</b> · ' + esc(report.Text.slice(0, 650)) +
      (report.Text.length > 650 ? '…' : '') + '</p>';
    const completed = job.RunID && office.Inbox.findLast(m => m.RunID === job.RunID && m.Tool?.output !== undefined);
    if (completed && /^no checks reported on the .+ branch\s*$/im.test(completed.Tool.output))
      html += '<p>GitHub CLI last reported no checks on the branch.</p>';
    html += workingLine() + '<button type="button" class="outline" data-session="' + esc(job.AgentID) + '">Open ' +
      esc(nameOf(job.AgentID)) + '’s session</button>';
  } else html += '<h2>No active turn</h2>';
  if (office.Queue.length) {
    const usage = office.DailyUsage?.day === new Date().toISOString().slice(0, 10) ? office.DailyUsage.agents : {};
    const total = Object.values(usage).reduce((sum, value) => sum + value, 0);
    html += '<p><b>Queued turns (' + office.Queue.length + ')</b></p><ul>' + office.Queue.map(q => {
      const task = office.Tasks.find(t => t.ID === q.TaskID);
      let wait = '';
      if (office.Failures?.[q.TaskID]?.paused) wait = 'Paused after repeated failures';
      else if (office.Guardrails?.dailyTokens && total >= office.Guardrails.dailyTokens) wait = 'Office daily token limit reached';
      else if (office.Guardrails?.agentDailyTokens && usage[q.AgentID] >= office.Guardrails.agentDailyTokens) wait = 'Agent daily token limit reached';
      else if (job) wait = 'Waiting for ' + nameOf(job.AgentID);
      return '<li>' + esc(nameOf(q.AgentID)) + ' · ' + esc(task?.Title || kind[q.Kind] || 'Turn') +
        (wait ? ' · ' + esc(wait) : '') + '</li>';
    }).join('') + '</ul>';
  }
  return html + '</div>';
}
// What the host has observed for this turn.
function workingLine() {
  const job = office.Running, name = nameOf(job.AgentID);
  let last;
  for (let i = office.Inbox.length - 1; i >= 0; i--)
    if (job.RunID && office.Inbox[i].RunID === job.RunID) { last = office.Inbox[i]; break; }
  const tool = last && toolOf(last);
  const step = job.Kind === 'compact' ? 'is compacting its context'
    : !tool ? 'has an active turn'
    : tool.name === 'Thinking' ? 'is thinking'
    : tool.output !== undefined ? 'last used ' + tool.name + (tool.failed ? ' (failed)' : ' (finished)')
    : tool.detail ? 'is running ' + commandLine(tool.detail).slice(0, 120)
    : 'is using ' + tool.name;
  return '<div class="waiting-turn" role="status"><i></i><strong>' + esc(name) + '</strong> ' + esc(step) +
    (job.Started ? ' · <span data-since="' + esc(job.Started) + '">' +
      esc(elapsed(Date.now() - Date.parse(job.Started))) + '</span>' : '') +
    (last ? ' · last step ' + esc(new Date(last.Time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })) : '') +
    '</div>';
}
function messageKind(e) {
  if (toolOf(e)) return 'tool';
  if (e.From === 'You') return 'outgoing';
  if (!e.QuestionID && !e.RetryJob && (statusSenders.has(e.From) || statusRecipients.has(e.To))) return 'note';
  return 'incoming';
}
// Assign hues in office history order so filtering the transcript or adding a hire
// preserves established colors. The lead always gets the first hue.
function messageTints() {
  const roster = new Map(office.Agents.map(a => [a.Name, a.ID]));
  const hues = new Map([[office.Lead, 170]]);
  const sender = m => m.SenderID || roster.get(m.From) || m.From;
  for (const message of office.Inbox) {
    if (message.From === 'You' || statusSenders.has(message.From)) continue;
    const id = sender(message);
    if (!hues.has(id)) hues.set(id, (170 + hues.size * 137.508) % 360);
  }
  return message => message.From === 'You' || statusSenders.has(message.From) ? undefined : hues.get(sender(message));
}
function messageRow(e, index, prev, tint) {
  const kind = messageKind(e);
  const block = 'session-message ' + (prev && prev.From !== e.From ? 'sender-change ' : '');
  const hue = tint(e);
  const stripe = hue === undefined ? '' : ' style="border-inline-start-color:oklch(var(--sender-lightness) 0.15 ' + hue + ')"';
  const clock = new Date(e.Time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (kind === 'tool') {
    const tool = toolOf(e), key = office.ID + '/' + index;
    const line = commandLine(tool.detail);
    const thinking = tool.name === 'Thinking';
    const summary =
      '<span class="chat-tool-from">' + esc(e.From) + '</span>' +
      '<span class="chat-tool-name">' + esc(tool.name) + '</span>' +
      (line ? '<span class="chat-tool-detail">' + esc(line.length > 160 ? line.slice(0, 159) + '…' : line) + '</span>' : '') +
      (tool.failed ? '<span class="chat-tool-failed">failed</span>' : '') +
      (tool.ms >= 1000 ? '<span class="chat-tool-time">' + esc(elapsed(tool.ms)) + '</span>' : '');
    return tool.detail || tool.output
      ? '<details class="' + block + 'chat-tool' + (thinking ? ' chat-thinking' : '') + '"' + stripe + ' data-tool="' + index +
        '" title="' + esc(e.From + ' · ' + clock) + '"' +
        (openTools.has(key) ? ' open' : '') + '><summary>' + summary + '</summary>' +
        (tool.detail ? '<pre class="chat-tool-input">' + esc(tool.detail) + '</pre>' : '') +
        (tool.output ? '<pre class="chat-tool-output">' + esc(tool.output) + '</pre>' : '') + '</details>'
      : '<div class="' + block + 'chat-tool is-plain"' + stripe + ' title="' + esc(e.From + ' · ' + clock) + '">' + summary + '</div>';
  }
  const expanded = expandedTurns.has(office.ID + '/' + index);
  const question = e.QuestionID && office.Questions?.find((q) => q.ID === e.QuestionID);
  // Status with no real recipient names only its sender.
  const to = statusRecipients.has(e.To) ? '' : e.To;
  const task = e.TaskID !== (prev?.TaskID ?? '') && office.Tasks.find((t) => t.ID === e.TaskID);
  return (
    '<article class="' + block + kind + '"' + stripe + ' title="' + esc(clock) + '">' +
    '<h3 class="turn-heading"><strong>' + esc(e.From) + '</strong>' +
      (to ? '<span class="turn-route"><span aria-hidden="true">→</span> ' + esc(to) + '</span>' : '') +
      '<time datetime="' + esc(e.Time) + '">' + esc(clock) + '</time></h3>' +
    '<div class="turn-body" id="turn-body-' + index + '" data-expanded="' + expanded +
    '"><div class="chat-bubble is-markdown" data-body="' + index + '"></div></div>' +
    (e.Outputs || []).map(f => chatFileButton(f, 'output')).join('') +
    (e.Attachments || []).map(f => chatFileButton(f, 'download')).join('') +
    (e.RetryJob
      ? '<p><strong>No work was dispatched.</strong> <button type="button" data-retry-decision="' +
        index +
        '">Retry original request</button></p>'
      : '') +
    '<div class="message-actions">' +
    (question
      ? '<button data-session="' +
        esc(question.AgentID) +
        '">' +
        esc(
          question.State === 'open'
            ? 'Needs You'
            : question.State === 'review'
              ? 'Orchestrator reviewing'
              : question.Delivery === 'unconfirmed'
                ? 'Delivery unconfirmed'
                : question.Delivery
                  ? 'Answer · ' + question.Delivery
                  : question.State,
        ) +
        '</button>'
      : '') +
    (task ? '<button data-task="' + esc(e.TaskID) + '">' + esc(task.Title || 'Task') + '</button>' : '') +
    '</div><button hidden type="button" class="turn-toggle" data-turn="' + index +
    '" aria-controls="turn-body-' + index + '" aria-expanded="' + expanded + '">' +
    (expanded ? 'Show Less' : 'Show More') + '</button></article>'
  );
}
// Rendering replaces the transcript, so an opened command is remembered here.
document.addEventListener('toggle', (event) => {
  const row = event.target;
  if (row?.dataset?.tool === undefined || !office) return;
  const key = office.ID + '/' + row.dataset.tool;
  if (row.open) openTools.add(key);
  else openTools.delete(key);
}, true);
function transcript(a, all = false) {
  const tint = messageTints();
  let prev;
  const rows = office.Inbox.map((e, i) => {
    if (!all && !e.AgentIDs?.includes(a.ID)) return '';
    const row = messageRow(e, i, prev, tint);
    prev = e;
    return row;
  }).join('');
  return (
    '<div class="session-scroll" data-scroll="' +
    esc(office.ID + '/' + (all ? 'inbox' : a.ID)) +
    '">' +
    (rows || '<div class="session-empty">Start a conversation with ' + esc(a.Name) + '.</div>') +
    (office.Running && (all || office.Running.AgentID === a.ID)
      ? workingLine()
      : '') +
    '</div>'
  );
}
let turnObserver;
function measureTurn(body) {
  const button = body.closest('.session-message').querySelector('.turn-toggle');
  const panel = body.parentElement;
  button.hidden = panel.dataset.expanded !== 'true' && body.getBoundingClientRect().height <= panel.clientHeight + 0.5;
}
let resizingHome = false;
let homeObserver;
function homePaneLimits(available) {
  const min = Math.min(145, Math.round(available * 0.65));
  const max = Math.max(min, available - Math.min(90, Math.round(available * 0.25)));
  return { min, max };
}
// The height the operator chose while a question card was open, by office.
const answerHeights = new Map();
function bindHomeDivider() {
  const group = $('.home-panes'),
    handle = $('#home-divider'),
    chat = $('#home-conversation'),
    questions = chat.querySelector('.question-list');
  if (!questions) answerHeights.delete(office.ID);
  const key = 'captain-home-chat-height/' + office.ID;
  let preferred = Number(localStorage.getItem(key)) || 0,
    height = 0,
    offset = 0;
  function fit(requested) {
    const available = Math.max(0, group.clientHeight - handle.offsetHeight);
    const { min, max } = homePaneLimits(available);
    height = Math.round(Math.max(min, Math.min(max, requested || Math.min(320, available * 0.32))));
    group.style.setProperty('--chat-height', height + 'px');
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(height));
    handle.setAttribute('aria-valuetext', height + ' pixels for conversation');
  }
  // An open question card gets the room it needs, up to the usual limit, until the
  // operator drags the divider. That choice lasts while a card is open and is not saved.
  function settle() {
    fit(preferred);
    if (!questions) return;
    let room = questions.offsetHeight + chat.offsetHeight - chat.clientHeight;
    for (const part of chat.children)
      if (!part.contains(questions)) room += part.scrollHeight + part.offsetHeight - part.clientHeight;
    fit(answerHeights.get(office.ID) || Math.max(height, room));
  }
  function remember() {
    if (questions) return void answerHeights.set(office.ID, height);
    preferred = height;
    localStorage.setItem(key, String(height));
  }
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    handle.focus({ preventScroll: true });
    offset = group.getBoundingClientRect().bottom - e.clientY - height;
    handle.setPointerCapture(e.pointerId);
    resizingHome = true;
  };
  handle.onpointermove = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    fit(group.getBoundingClientRect().bottom - e.clientY - offset);
  };
  handle.onlostpointercapture = () => {
    resizingHome = false;
    remember();
  };
  handle.onkeydown = (e) => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const step = e.shiftKey ? 64 : 16;
    fit(
      e.key === 'Home'
        ? 1
        : e.key === 'End'
          ? Infinity
          : height + (e.key === 'ArrowUp' ? step : -step),
    );
    remember();
  };
  settle();
  homeObserver = new ResizeObserver(() => {
    if (!resizingHome) settle();
  });
  homeObserver.observe(group);
}
function relativeAge(timestamp, now = Date.now()) {
  const ms = Math.max(0, now - Date.parse(timestamp));
  if (!Number.isFinite(ms)) return 'unknown time';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'just now';
  const units = minutes < 60 ? ['minute', minutes]
    : minutes < 1440 ? ['hour', Math.floor(minutes / 60)]
    : minutes < 10080 ? ['day', Math.floor(minutes / 1440)]
    : minutes < 43200 ? ['week', Math.floor(minutes / 10080)]
    : minutes < 525600 ? ['month', Math.floor(minutes / 43200)]
    : ['year', Math.floor(minutes / 525600)];
  return units[1] + ' ' + units[0] + (units[1] === 1 ? '' : 's') + ' ago';
}
function prLabelStyle(color) {
  if (typeof color !== 'string' || !/^[0-9a-f]{6}$/i.test(color)) return '';
  const channels = [0, 2, 4].map(offset => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return ' style="--pr-label-bg:#' + color + ';--pr-label-ink:' + (luminance > 0.179 ? '#000' : '#fff') + '"';
}
function pullRequestRow(pr) {
  const status = pr.state === 'MERGED' ? 'Merged' : pr.state === 'CLOSED' ? 'Closed' : pr.isDraft ? 'Draft' : 'Open';
  const author = pr.author?.login ? '@' + pr.author.login : 'Unknown author';
  const name = /^https:\/\//i.test(pr.url)
    ? '<a href="' + esc(pr.url) + '" target="_blank" rel="noopener noreferrer">' + esc(pr.title) + '</a>'
    : esc(pr.title);
  const labels = (pr.labels?.nodes || []).filter(Boolean).map(label =>
    '<span class="pr-label"' + prLabelStyle(label.color) + '>' + esc(label.name) + '</span>').join('');
  return '<li><div class="pr-main"><div class="pr-title-line">' + name +
    (labels ? ' <span class="pr-labels" aria-label="Labels">' + labels + '</span>' : '') +
    '</div><small>#' + esc(pr.number) + ' · ' + esc(author) + ' · opened <time datetime="' +
    esc(pr.createdAt) + '" data-pr-opened="' + esc(pr.createdAt) + '" title="' +
    esc(new Date(pr.createdAt).toLocaleString()) + '">' + esc(relativeAge(pr.createdAt)) +
    '</time></small><small class="pr-branches"><span class="pr-branch" title="Source branch">' +
    esc(pr.headRefName) + '</span><span class="pr-branch-arrow">→</span>' +
    '<span class="pr-branch" title="Target branch">' + esc(pr.baseRefName) + '</span></small>' +
    '</div><span class="pr-status ' + status.toLowerCase() + '">' + status + '</span></li>';
}
function mountPullRequests(panel, target) {
  panel.dataset.office = target.ID;
  panel.dataset.root = target.Root;
  const context = panel.querySelector('.pr-context');
  const results = panel.querySelector('.pr-results');
  const pager = panel.querySelector('.pr-pager');
  const filters = panel.querySelector('.pr-filters');
  const menu = filters.querySelector('.pr-filter-menu');
  const form = menu.querySelector('form');
  const state = form.querySelector('[name="state"]');
  const author = form.querySelector('[name="author"]');
  const draft = form.querySelector('[name="draft"]');
  const summary = menu.querySelector('.pr-filter-summary');
  const refresh = panel.querySelector('.pr-refresh');
  let applied = { state: 'open', author: '', draft: 'all' };
  let page = 1;
  let perPage = 25;
  let generation = 0;
  function describeFilters() {
    const labels = [applied.state === 'all' ? 'All states' :
      applied.state[0].toUpperCase() + applied.state.slice(1)];
    if (applied.author) labels.push(applied.author.startsWith('@') ? applied.author : '@' + applied.author);
    if (applied.draft !== 'all') labels.push(applied.draft === 'draft' ? 'Draft' : 'Ready');
    summary.textContent = labels.join(' · ');
  }
  describeFilters();
  async function load() {
    const request = ++generation;
    refresh.disabled = true;
    results.textContent = 'Loading pull requests…';
    pager.hidden = true;
    try {
      const query = new URLSearchParams({office: target.ID, state: applied.state, author: applied.author,
        draft: applied.draft, page: String(page), perPage: String(perPage)});
      const data = await api(null, '/api/pull-requests?' + query);
      if (request !== generation || !panel.isConnected) return;
      filters.hidden = !data.isRepository;
      if (!data.isRepository) {
        context.textContent = target.Root;
        results.textContent = 'This office folder isn’t a Git repository.';
        return;
      }
      context.textContent = data.repository + ' · Signed in as @' + data.login;
      const lastPage = Math.max(1, Math.ceil(data.total / perPage));
      if (page > lastPage) {
        page = lastPage;
        void load();
        return;
      }
      if (!data.rows.length) {
        results.textContent = 'No pull requests match these filters.';
      } else {
        results.innerHTML = '<ul>' + data.rows.map(pullRequestRow).join('') + '</ul>';
      }
      CaptainPager.mount(pager, { total: data.total, page, perPage,
        onPage: next => { page = next; void load(); },
        onPerPage: size => { perPage = size; page = 1; void load(); } });
      pager.hidden = false;
    } catch (error) {
      if (request !== generation || !panel.isConnected) return;
      context.textContent = target.Root;
      results.textContent = error.message;
    } finally {
      if (request === generation) refresh.disabled = false;
    }
  }
  menu.querySelector('summary').onclick = () => {
    if (menu.open) return;
    state.value = applied.state;
    author.value = applied.author;
    draft.value = applied.draft;
  };
  form.onsubmit = event => {
    event.preventDefault();
    applied = { state: state.value, author: author.value.trim(), draft: draft.value };
    page = 1;
    menu.open = false;
    describeFilters();
    void load();
  };
  form.querySelector('.pr-author-me').onclick = () => { author.value = '@me'; author.focus(); };
  form.querySelector('.pr-filter-reset').onclick = () => {
    state.value = 'open';
    author.value = '';
    draft.value = 'all';
    form.requestSubmit();
  };
  form.onkeydown = event => {
    if (event.key === 'Escape') { menu.open = false; event.preventDefault(); }
  };
  function closeFilters(event) {
    if (!panel.isConnected) { document.removeEventListener('pointerdown', closeFilters); return; }
    if (!menu.contains(event.target)) menu.open = false;
  }
  document.addEventListener('pointerdown', closeFilters);
  refresh.onclick = load;
  void load();
}
function render() {
  turnObserver?.disconnect();
  homeObserver?.disconnect();
  resizingHome = false;
  const questionFocus = document.activeElement?.closest('.question-card')
    ? document.activeElement
    : null;
  const focusedTurn = document.activeElement?.dataset?.turn;
  const dividerFocused = document.activeElement?.id === 'home-divider';
  if (page === 'Session' && !office.Agents.some((a) => a.ID === sessionID)) page = 'Agents';
  for (const pane of document.querySelectorAll('[data-board-scroll]')) {
    scrollPositions.set(pane.dataset.boardScroll, pane.classList.contains('board') ? pane.scrollLeft : pane.scrollTop);
  }
  const oldScroll = $('.session-scroll');
  const pageTop = document.scrollingElement?.scrollTop;
  if (oldScroll)
    scrollPositions.set(
      oldScroll.dataset.scroll,
      // A pane that holds a question card stays exactly where the operator left it.
      !oldScroll.querySelector('.question-card') &&
        oldScroll.scrollHeight - oldScroll.scrollTop - oldScroll.clientHeight < 40
        ? Infinity
        : oldScroll.scrollTop,
    );
  const focused = document.activeElement?.id === 'message',
    selection = focused ? [$('#message').selectionStart, $('#message').selectionEnd] : null;
  $('#page').title = $('#page').textContent = page === 'Session' ? recipient().Name : page;
  const searchFocus = document.activeElement?.matches('.roster-search')
    ? {
        id: document.activeElement.id,
        start: document.activeElement.selectionStart,
        end: document.activeElement.selectionEnd,
      }
    : null;
  paintNavigation();
  const activePanel = $('#pull-requests');
  if (page === 'Version Control' && activePanel?.dataset.office === office.ID && activePanel.dataset.root === office.Root) return;
  let html;
  if (page === 'Home') {
    const response = office.Inbox.findLastIndex(
      (e) => e.To === 'You' && e.AgentIDs?.includes(office.Lead),
    );
    html =
      '<div class="home-panes"><div class="floor" id="home-floor"><div class="floorhead"><span class="avatar">⌗</span><strong class="floor-name">' + esc(office.Name) + '</strong><span class="micro">OFFICE ACTIVITY</span></div>' + homeActivity() + '<div class="floorfoot"><span class="micro">' +
      office.Agents.length +
      ' AGENT' +
      (office.Agents.length === 1 ? '' : 'S') +
      '</span><span class="micro">' +
      office.Tasks.filter((t) => t.Status === 'In-Progress').length +
      ' IN PROGRESS</span></div></div>' +
      '<div id="home-divider" role="separator" tabindex="0" aria-label="Orchestrator conversation height" aria-orientation="horizontal" aria-controls="home-conversation"></div>' +
      '<section class="session home-chat" id="home-conversation"><div class="session-scroll" data-scroll="' +
      esc(office.ID + '/home' + pendingQuestions().slice(0, 1).map((q) => '/' + q.ID)) +
      '">' +
      (response >= 0 ? messageRow(office.Inbox[response], response, undefined, messageTints()) : '') +
      questionList(pendingQuestions()) +
      '</div>' +
      (pendingQuestions().length ? inboxFilter('needs') : '') +
      composer() +
      '</section></div>';
  } else if (page === 'Tasks') {
    html =
      toolbar(
        office.Tasks.length + ' tasks in this office',
        '<button class="primary" id="addTask">+ New task</button>',
      ) +
      '<div class="board" data-board-scroll="' + esc(office.ID) + '/board">' +
      stages
        .map((s, i) => {
          const items = office.Tasks.filter((t) => t.Status === s);
          return (
            '<section class="column"><h2><i style="--color:' +
            colors[i] +
            '"></i>' +
            s +
            '<span>' +
            items.length +
            '</span></h2><div class="column-cards" data-board-scroll="' + esc(office.ID) + '/board/' + s + '">' +
            items
              .map(
                (t) =>
                  '<button class="task" data-task="' +
                  esc(t.ID) +
                  '"><b>' +
                  esc(t.Title) +
                  '</b>' +
                  (t.Plan?.Phase && s !== 'Done'
                    ? '<small class="task-phase">' + esc(t.Plan.Phase + ' · ' + s) + '</small>' : '') +
                  '<small>' +
                  esc(nameOf(t.Assignee)) +
                  (t.AutomationNotice ? ' · ⚑ ' + esc(t.AutomationNotice) : '') +
                  (t.Verification && office.Guardrails?.verifyCommand
                    ? ' · ' + (t.Verification.ok ? '✓ Verified' : '✗ Verification failed') : '') +
                  '</small></button>' +
                  questionList(pendingQuestions().filter((q) => q.TaskID === t.ID)),
              )
              .join('') +
            '</div></section>'
          );
        })
        .join('') +
      '</div>';
  } else if (page === 'Version Control') {
    html = '<section id="pull-requests"><div class="title"><div><h1>Pull requests</h1><div class="sub pr-context">' +
      esc(office.Root) + '</div></div><button class="outline pr-refresh">Refresh</button></div>' +
      '<div class="pr-filters"><details class="pr-filter-menu"><summary>Filters <span class="pr-filter-summary">Open</span></summary>' +
      '<form class="pr-filter-popup"><label>State<select name="state"><option value="open">Open</option>' +
      '<option value="closed">Closed</option><option value="merged">Merged</option><option value="all">All states</option></select></label>' +
      '<label>Author <span class="pr-author-input"><input name="author" type="text" autocomplete="off" ' +
      'placeholder="Username or @me" pattern="@me|@?[A-Za-z0-9][A-Za-z0-9-]*(\\[bot\\])?" ' +
      'title="Enter a GitHub username or @me"><button type="button" class="pr-author-me">Me</button></span></label>' +
      '<label>Draft status<select name="draft"><option value="all">Any</option><option value="draft">Draft</option>' +
      '<option value="ready">Ready for review</option></select></label>' +
      '<div class="pr-filter-actions"><button type="button" class="outline pr-filter-reset">Reset</button>' +
      '<button type="submit" class="primary">Apply filters</button></div></form></details></div>' +
      '<div class="pr-results" aria-live="polite"></div>' +
      '<div class="pager pr-pager" hidden></div></section>';
  } else if (page === 'Automations') {
    html = automationPage();
  } else if (page === 'Conversations') {
    html =
      toolbar('Office conversations in chronological order') +
      '<section class="session">' +
      '<div class="question-tabs" role="group" aria-label="Conversation filters">' +
      inboxFilter('all') +
      inboxFilter('needs') +
      '</div>' +
      (needsView
        ? questionList(pendingQuestions()) ||
          '<p class="session-empty">No questions awaiting your answer.</p>'
        : transcript(recipient(), true) + questionList(pendingQuestions()) + composer()) +
      '</section>';
  } else if (page === 'Session') {
    const a = recipient();
    html =
      title(
        a.Name,
        a.ID === office.Lead ? 'Office orchestrator' : 'Office agent',
        '<button class="outline" data-page="Agents">All agents</button>',
      ) +
      '<section class="session">' +
      sessionTitle(a) +
      agentProfile(a) +
      transcript(a) +
      questionList(pendingQuestions(a.ID === office.Lead ? null : a)) +
      composer() +
      '</section>';
  } else {
    html =
      toolbar(
        office.Agents.length + ' agents in this office',
        '<button class="primary" id="addAgent">+ New agent</button>',
      ) +
      '<section id="agent-roster">' +
      rosterSearch('roster') +
      '<div class="roster-grid">' +
      office.Agents.map((a) => rosterRow(a, false)).join('') +
      '</div><p class="roster-empty" hidden>No matching agents</p></section>';
  }
  document.body.classList.toggle('home-open', page === 'Home');
  document.body.classList.toggle('agent-open', page === 'Session');
  for (const profile of document.querySelectorAll('[data-profile]'))
    profile.ontoggle = () => openProfiles[profile.open ? 'add' : 'delete'](profile.dataset.profile);
  $('#content').innerHTML = '<div class="wrap">' + html + '</div>';
  if (page === 'Version Control') mountPullRequests($('#pull-requests'), office);
  const openById = new Map(pendingQuestions().map((q) => [q.ID, q]));
  for (const slot of document.querySelectorAll('[data-answer-question]')) {
    const q = openById.get(slot.dataset.answerQuestion);
    OfficeQuestionCards.mount(
      slot,
      q,
      nameOf(q.AgentID),
      office.Tasks.find((t) => t.ID === q.TaskID)?.Title,
      page === 'Conversations',
      (Answers) => change({ Action: 'answer', OfficeID: q.OfficeID, ID: q.ID, Answers }),
    );
  }
  if (questionFocus?.id) {
    const next = document.getElementById(questionFocus.id);
    next?.focus({ preventScroll: true });
    if (next?.tagName === 'TEXTAREA')
      next.setSelectionRange(questionFocus.selectionStart, questionFocus.selectionEnd);
  }
  if (page === 'Agents') bindSearch('roster', $('#agent-roster'));
  if (searchFocus) {
    const box = document.getElementById(searchFocus.id);
    if (box) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(searchFocus.start, searchFocus.end);
    }
  }
  if (page === 'Home') {
    bindHomeDivider();
    if (dividerFocused) $('#home-divider').focus({ preventScroll: true });
  }
  document.querySelectorAll('[data-body]').forEach((node) => {
    Transcript.appendMessageText(node, office.Inbox[Number(node.dataset.body)].Text, true);
  });
  bindChatThumbnails();
  const bodies = document.querySelectorAll('[data-body]');
  if (bodies.length) {
    turnObserver ??= new ResizeObserver(entries => {
      for (const entry of entries) if (entry.target.isConnected) measureTurn(entry.target);
    });
  }
  bodies.forEach(node => {
    measureTurn(node);
    turnObserver.observe(node);
  });
  for (const pane of document.querySelectorAll('[data-board-scroll]')) {
    const offset = scrollPositions.get(pane.dataset.boardScroll) || 0;
    if (pane.classList.contains('board')) pane.scrollLeft = offset;
    else pane.scrollTop = offset;
  }
  const scroll = $('.session-scroll');
  if (scroll) {
    const y = scrollPositions.get(scroll.dataset.scroll);
    const questions = page === 'Home' && scroll.querySelector('.question-list');
    // A question that has just appeared on Home starts at its first item. Where the pane
    // does not scroll, on a phone, the page scrolls to the card whenever Home opens.
    if (questions && oldScroll?.dataset.scroll !== scroll.dataset.scroll &&
        (y === undefined || scroll.scrollHeight <= scroll.clientHeight)) questions.scrollIntoView();
    else scroll.scrollTop = Number.isFinite(y) ? y : scroll.scrollHeight;
    // The page is rebuilt in steps, which would otherwise move a phone's page under the card.
    if (questions && oldScroll?.dataset.scroll === scroll.dataset.scroll) document.scrollingElement.scrollTop = pageTop;
  }
  if (focusedTurn !== undefined && oldScroll?.dataset.scroll === scroll?.dataset.scroll)
    scroll?.querySelector('[data-turn="' + focusedTurn + '"]')?.focus({ preventScroll: true });
  if ($('#recipient'))
    $('#recipient').onchange = (e) => {
      inboxRecipient = e.target.value;
      render();
    };
  if ($('#message')) {
    const a = recipient(),
      oid = office.ID,
      key = oid + '/' + a.ID,
      input = $('#message');
    const stop = $('.stop-turn');
    if (stop)
      stop.onclick = () => {
        stop.disabled = true;
        change({ Action: 'stop', RunID: stop.dataset.stop }).catch((error) => toast(error.message));
      };
    for (const button of document.querySelectorAll('[data-mode]')) {
      button.onclick = () => {
        if (button.dataset.mode === 'steer') steeringDrafts.set(key, office.SteerRunID);
        else steeringDrafts.delete(key);
        render();
        $('#message').focus();
      };
    }
    input.oninput = (e) => {
      draft[key] = e.target.value;
      $('#chat .send-turn').disabled =
        sending.has(key) || (!input.value.trim() && !attachmentDrafts.get(key)?.length);
    };
    if (focused) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(...selection);
    }
    const submit = () => $('#chat').requestSubmit();
    input.onkeydown = (e) => composerKey(e, input, submit);
    input.onbeforeinput = (e) => {
      if (['insertParagraph', 'insertLineBreak'].includes(e.inputType) && !e.isComposing) {
        e.preventDefault();
        if (input.value.trim()) submit();
      }
    };
    $('#attach').onclick = () => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.multiple = true;
      picker.onchange = () => addFiles(key, picker.files);
      picker.click();
    };
    input.onpaste = (event) => pasteIntoComposer(event, key, input);
    $('#chat').ondragover = (e) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault();
    };
    $('#chat').ondrop = (e) => {
      if (e.dataTransfer.files.length) {
        e.preventDefault();
        addFiles(key, e.dataTransfer.files);
      }
    };
    for (const btn of document.querySelectorAll('[data-remove-file]'))
      btn.onclick = () => {
        const files = attachmentDrafts.get(key) || [];
        const [removed] = files.splice(Number(btn.dataset.removeFile), 1);
        if (removed?.preview) URL.revokeObjectURL(removed.preview);
        render();
      };
    $('#chat').onsubmit = async (e) => {
      e.preventDefault();
      const original = input.value,
        text = original.trim();
      const staged = [...(attachmentDrafts.get(key) || [])];
      if ((!text && !staged.length) || sending.has(key)) return;
      const run = steeringDrafts.get(key);
      if (run && run !== office.SteerRunID) {
        toast('That turn has ended. Choose Send to queue your message.');
        return;
      }
      sending.add(key);
      for (const button of e.target.querySelectorAll('[data-mode]')) button.disabled = true;
      const button = e.target.querySelector('.send-turn');
      button.disabled = true;
      try {
        const attachments = await Promise.all(staged.map((x) => filePayload(x.file)));
        await change({
          Action: run ? 'steer' : 'message',
          RunID: run,
          OfficeID: oid,
          AgentID: a.ID,
          Text: text,
          Attachments: attachments,
        });
        steeringDrafts.delete(key);
        attachmentDrafts.set(
          key,
          (attachmentDrafts.get(key) || []).filter((f) => !staged.includes(f)),
        );
        for (const item of staged) if (item.preview) URL.revokeObjectURL(item.preview);
        if (draft[key] === original) draft[key] = '';
      } catch (err) {
        toast(err.message);
      } finally {
        sending.delete(key);
        render();
      }
    };
  }
}
// Stored delivery phases in order, with the label used in the task editor.
const phaseLabels = new Map([
  ['Analysis', 'Analysis'],
  ['Design', 'Design'],
  ['Code', 'Code'],
  ['Tests', 'Unit tests and fixes'],
  ['QA', 'QA/UAT'],
  ['Release', 'Release'],
]);
const phaseOptions = (phases) => [['', 'Not set'], ...phases.map((p) => [p, phaseLabels.get(p) || p])];
function planFields(plan) {
  const phases = plan?.Phases || [];
  return '<details class="delivery-plan"' +
    (plan && !matchMedia('(max-width: 720px)').matches ? ' open' : '') +
    '><summary>Delivery plan · <span class="plan-heading">' +
    esc(plan ? plan.Phase || 'Not set' : 'None') + '</span></summary>' +
    area('Outcome', 'Expected outcome', plan?.Outcome) +
    area('Criteria', 'Acceptance criteria (one per line)', plan?.Criteria.join('\n')) +
    '<fieldset class="plan-phases"><legend>Applicable phases</legend>' +
    [...phaseLabels].map(([phase, label]) =>
      '<label class="rule-check"><input type="checkbox" name="Phase-' + phase + '" value="' + phase + '"' +
      (phases.includes(phase) ? ' checked' : '') + '>' + label + '</label>').join('') +
    '</fieldset>' +
    select('Phase', 'Current phase', phaseOptions(phases), plan?.Phase || '') +
    '<p class="plan-note" role="status"></p></details>';
}
function planValue(v) {
  return {
    Outcome: v.Outcome,
    Criteria: v.Criteria.split('\n'),
    Phases: [...phaseLabels.keys()].filter((phase) => v['Phase-' + phase]),
    Phase: v.Phase,
  };
}
function bindPlan() {
  const section = $('#fields .delivery-plan'),
    current = section.querySelector('[name="Phase"]'),
    note = section.querySelector('.plan-note');
  section.oninput = (e) => {
    const phases = [...section.querySelectorAll('.plan-phases input')].filter((box) => box.checked).map((box) => box.value);
    // The notice describes only the latest phase change.
    if (e.target === current || e.target.type === 'checkbox') note.textContent = '';
    if (e.target.type === 'checkbox') {
      const removed = current.value && !phases.includes(current.value) ? current.value : '';
      current.innerHTML = optionList(phaseOptions(phases), removed ? '' : current.value);
      if (removed) {
        note.textContent = 'Current phase was reset to Not set because ' + phaseLabels.get(removed) + ' is no longer applicable.';
        // Scroll without moving focus from the checkbox.
        note.scrollIntoView({ block: 'nearest' });
      }
    }
    const planned = phases.length || [...section.querySelectorAll('textarea')].some((box) => box.value.trim());
    section.querySelector('.plan-heading').textContent = current.value || (planned ? 'Not set' : 'None');
  };
}
function editTask(t = { Status: 'To-Do' }) {
  const rev = office.Revision,
    id = office.ID;
  if (t.Status === 'Done' && t.ID) {
    const assignee = office.Agents.find((agent) => agent.ID === t.Assignee);
    const details = [
      ['Title', t.Title],
      ['Work brief', t.Brief || 'No work brief'],
      ['Status', t.Status],
      ['Assigned agent', assignee?.Name || 'Unassigned'],
    ];
    if (t.Plan)
      details.push(
        ['Expected outcome', t.Plan.Outcome || 'Not set'],
        ['Acceptance criteria', t.Plan.Criteria.map((c) => '• ' + c).join('\n') || 'Not set'],
        ['Applicable phases', t.Plan.Phases.map((p) => phaseLabels.get(p) || p).join(', ') || 'Not set'],
        ['Last phase', phaseLabels.get(t.Plan.Phase) || 'Not set'],
      );
    dialog('Task details', '<dl class="task-details">' + details.map(([label, value]) =>
      '<dt>' + label + '</dt><dd>' + esc(value) + '</dd>').join('') + '</dl>', 'Close', () => {});
    return;
  }
  dialog(
    t.ID ? 'Edit task' : 'New task',
    field('Title', 'Title', t.Title, true) +
      area('Brief', 'Work brief', t.Brief) +
      select(
        'Status',
        'Status',
        stages.map((s) => [s, s]),
        t.Status,
      ) +
      select(
        'Assignee',
        'Assigned agent',
        [['', 'Unassigned'], ...office.Agents.map((a) => [a.ID, a.Name])],
        t.Assignee,
      ) +
      planFields(t.Plan),
    'Save task',
    (v) => change({ Action: 'task', OfficeID: id, Revision: rev, Task: {
      ID: t.ID || '', Title: v.Title, Brief: v.Brief, Status: v.Status, Assignee: v.Assignee, Plan: planValue(v),
    } }),
  );
  bindPlan();
  if (t.ID) {
    $('#cancel-task').hidden = false;
    $('#cancel-task').onclick = () => {
      $('#dialog').close();
      dialog(
        'Cancel ' + t.Title + '?',
        '<p>This removes the task from the board and closes its pending questions.</p>',
        'Cancel task',
        () => change({ Action: 'cancelTask', OfficeID: id, Revision: rev, ID: t.ID }),
      );
    };
  }
}
function roleOptions(role) {
  const names = Object.keys(roleTemplates);
  if (role && !names.includes(role)) names.push(role);
  return [['', 'Custom role'], ...names.map((name) => [name, name])];
}
const roleTemplates = {
  'Software Engineer': {
    description:
      'Implements and maintains software in the office repository. Turns an assigned brief into a working change that fits the existing codebase.',
    goals:
      'Meet the acceptance criteria with a focused change.\nVerify normal behavior and relevant edge cases.\nReport changed files, test results, and remaining risks to the orchestrator.',
  },
  'QA Engineer': {
    description:
      'Evaluates an assigned change from the user’s perspective. Investigates failures and supplies evidence the team can reproduce.',
    goals:
      'Map acceptance criteria and high-risk paths to test cases.\nRecord expected and actual behavior with reproduction steps.\nReport coverage, regressions, and release blockers to the orchestrator.',
  },
  'Product Manager': {
    description:
      'Clarifies the user problem and the outcome an assigned feature should deliver. Translates product decisions into a brief the orchestrator can assign.',
    goals:
      'Identify the target user, need, and success measure.\nDefine scope and testable acceptance criteria.\nPresent trade-offs and unresolved decisions to the orchestrator.',
  },
  'Graphic Designer': {
    description:
      'Creates visual assets for an assigned audience, message, and medium. Applies the project’s brand, typography, and production specifications.',
    goals:
      'Develop a visual direction that communicates the brief.\nDeliver editable artwork and exports at the required sizes.\nGive the orchestrator usage notes and flag missing assets or approvals.',
  },
  'Dev Ops': {
    description:
      'Maintains build, delivery, and runtime infrastructure within the assigned scope. Makes changes reproducible and operational outcomes observable.',
    goals:
      'Automate repeatable build and deployment steps.\nVerify health checks, recovery steps, and rollback instructions.\nReport verification evidence and request approval from the orchestrator before production changes.',
  },
  'UI/UX Designer': {
    description:
      'Designs how users move through an assigned workflow. Defines interface behavior, layout, and feedback across screen sizes and input methods.',
    goals:
      'Map the primary flow and its empty, loading, and error states.\nSpecify accessible interactions and responsive layouts.\nDeliver a prototype or annotated handoff and explain design decisions to the orchestrator.',
  },
};
// Kept across renders, so a live update does not close what the operator opened.
const openProfiles = new Set();
function agentProfile(a) {
  return (
    '<details class="agent-profile" data-profile="' + esc(a.ID) + '"' + (openProfiles.has(a.ID) ? ' open' : '') + '>' +
    '<summary>' + esc(a.Role || 'Role and goals') + '</summary><div class="agent-profile-body">' +
    '<div><b>Workspace</b><p>' +
    (a.Workspace === 'worktree'
      ? 'Dedicated Git worktree' +
        (a.WorkPath ? ' · ' + esc(a.WorkPath) : ' · will be set up on next run')
      : 'Shared office folder') +
    '</p></div>' +
    (a.Description ? '<div><b>Description</b><p>' + esc(a.Description) + '</p></div>' : '') +
    (a.Goals ? '<div><b>Goals</b><p>' + esc(a.Goals) + '</p></div>' : '') +
    '</div></details>'
  );
}
const portraitLabels = [
  'Dark updo and cream blouse', 'Round glasses and navy jacket', 'Braids and gold hoops', 'Silver hair and beard',
  'Dark curls and blue shirt', 'Silver bob and dark glasses', 'Black bob and white blouse', 'Round glasses and beard',
  'Dark hair and plum scarf', 'Brown curls and grey jacket', 'Red curls and cream sweater', 'Grey hair and dark blazer',
  'Silver updo and hoop earrings', 'Short curls and purple shirt', 'Short curls and dark jacket', 'Long hair and gold glasses',
];
function avatarPicker(current, agents = office?.Agents || []) {
  const available = portraitLabels.map((_, i) => i).filter(i => !agents.some(a => a.Avatar === i));
  const selected = current ?? (available.length ? available[Math.floor(Math.random() * available.length)] : Math.floor(Math.random() * portraitLabels.length));
  return '<fieldset class="avatar-picker"><legend>Avatar</legend><div class="portrait-options">' +
    portraitLabels.map((label, i) => '<label title="' + label + '"><input type="radio" name="Avatar" aria-label="' +
      label + '" value="' + i + '"' + (i === selected ? ' checked' : '') + '>' + portrait({Avatar:i}) + '</label>').join('') +
    '</div></fieldset>';
}
async function editAgent(a = { Effort: 'medium' }, target = office) {
  const id = target.ID,
    rev = target.Revision;
  const lead = Boolean(a.ID && a.ID === target.Lead);
  dialog(
    lead ? 'Orchestrator settings' : a.ID ? 'Edit agent' : 'New agent',
    '<p id="discovering" role="status">Checking engines on the office host…</p>',
    'Save agent',
    () => {
      throw Error('Engine discovery is still running.');
    },
  );
  const loading = $('#discovering');
  $('#submit').disabled = true;
  try {
    const engines = await api(null, '/api/engines');
    if (!loading.isConnected || !$('#dialog').open || (!managingOffices && office?.ID !== id)) return;
    const available = engines.map((e) => [e.engine, e.engine]);
    available.push(['Custom', 'Other installed executable…']);
    const missing = a.ID && !available.some(([key]) => key === a.Engine);
    if (missing) available.unshift(['', 'Choose an installed engine']);
    $('#fields').innerHTML =
      '<div class="agent-fields">' + avatarPicker(a.Avatar, target.Agents) +
      field('Name', 'Name', a.Name, true) +
      (lead ? field('Role', 'Role title', a.Role ?? 'Orchestrator') :
        select('Role', 'Role template', roleOptions(a.Role), a.Role || '')) +
      area('Description', 'Role description', a.Description) +
      area('Goals', 'Goals', a.Goals) +
      '<div>' + select(
        'Workspace',
        'Working folder',
        [
          ['shared', 'Shared office folder'],
          ['worktree', 'Dedicated Git worktree'],
        ],
        a.Workspace || 'shared',
      ) + '<small>A dedicated worktree starts at office HEAD and keeps its branch between runs.</small></div>' +
      select('Engine', 'AI engine', available, missing ? '' : a.Engine) +
      '<div id="model-picker"></div>' +
      field('Effort', 'Reasoning effort', a.Effort) +
      '<div id="custom">' +
      field('Command', 'Executable name or path on the host', a.Command) +
      area('Args', 'Arguments (one per line)', (a.Args || []).join('\n')) +
      '<p class="sub">Available placeholders: {model}, {effort}, {root}, {prompt}. The CLI also receives the prompt on stdin.</p></div>' +
      '<div class="launch-preview"><b>Startup command</b><pre><code id="launch-command"></code></pre><small id="launch-note"></small></div></div>';
    if (!lead) $('[name=Role]').onchange = (e) => {
      const preset = roleTemplates[e.target.value];
      if (preset) {
        $('[name=Description]').value = preset.description;
        $('[name=Goals]').value = preset.goals;
      }
    };
    const engine = $('[name=Engine]');
    const code = $('#launch-command');
    const note = $('#launch-note');
    let previewTimer, previewVersion = 0;
    function preview() {
      const version = ++previewVersion;
      clearTimeout(previewTimer);
      const values = Object.fromEntries(new FormData($('#form')));
      note.textContent = values.Engine === 'Codex' ? 'Model and reasoning effort are sent when the turn starts.' :
        values.Engine === 'Claude' ? 'Shown for a launch without attachments. A warm session reuses its running process.' :
        values.Engine === 'Antigravity' ? 'The prompt is sent on standard input. Shell commands need an allow rule in Antigravity settings.' :
        'Task-specific values are filled in at launch.';
      if (!values.Engine || (values.Engine === 'Custom' && !values.Command.trim())) {
        code.textContent = values.Engine ? 'Enter an executable to preview its command.' : 'Choose an engine.';
        return;
      }
      code.textContent = 'Loading…';
      previewTimer = setTimeout(async () => {
        if (!code.isConnected) return;
        try {
          const result = await api({OfficeID:id, ID:a.ID, Engine:values.Engine, Workspace:values.Workspace,
            Model:values.Model, Effort:values.Effort, Command:values.Command, Args:values.Args.split('\n').filter(Boolean)},
            '/api/launch-preview');
          if (version === previewVersion) code.textContent = result.command;
        } catch (err) {
          if (version === previewVersion) code.textContent = err.message;
        }
      }, 120);
    }
    const previewInput = e => {
      if (['Engine','Workspace','Model','Effort','Command','Args'].includes(e.target.name)) preview();
    };
    code.closest('.agent-fields').addEventListener('input', previewInput);
    code.closest('.agent-fields').addEventListener('change', previewInput);
    const toggle = () => {
      const custom = engine.value === 'Custom';
      $('#custom').hidden = !custom;
      $('[name=Command]').required = custom;
      const current = engine.value === a.Engine ? a.Model || '' : '';
      const models = engines.find((e) => e.engine === engine.value)?.models || [];
      const options = [['', 'CLI default'], ...models.map((m) => [m.id, m.label])];
      if (custom && current) options.push([current, current]);
      const unavailable = Boolean(current && !options.some(([key]) => key === current));
      $('#model-picker').innerHTML = select('Model', 'Model', options, current);
      const model = $('[name=Model]');
      if (unavailable) {
        const hint = new Option('Saved model unavailable — choose a replacement', '', true, true);
        hint.disabled = true;
        model.prepend(hint);
        model.selectedIndex = 0;
      }
      const ready = () =>
        ($('#submit').disabled = !engine.value || model.selectedOptions[0]?.disabled);
      model.onchange = ready;
      ready();
    };
    engine.onchange = toggle;
    toggle();
    preview();
    modalAction = (v) =>
      change({
        Action: 'agent',
        OfficeID: id,
        Revision: rev,
        Agent: { ...v, Avatar: Number(v.Avatar), ID: a.ID || '', Args: v.Args.split('\n').filter(Boolean) },
      });
  } catch (err) {
    if (loading.isConnected)
      loading.textContent = 'Could not read installed engines. ' + err.message;
  }
}
async function openChatFile(button) {
  const id = button.dataset.output || button.dataset.download || '';
  const reference = button.dataset.fileReference;
  const message = Number(button.closest('[data-body]')?.dataset.body);
  if (reference && !Number.isInteger(message)) throw Error('Open the file from its conversation.');
  const file = id && office.Inbox.flatMap(m => [...(m.Outputs || []), ...(m.Attachments || [])]).find(f => f.id === id);
  const name = file?.name || reference?.split(/[\\/]/).pop();
  if (!name) throw Error('File unavailable.');
  if (window.captainOutputs && /\.(pdf|xlsx|docx|pptx|csv|txt|png|jpe?g|gif|webp|bmp|tiff?|ico|avif|heic|heif|svg)$/i.test(name)) {
    await window.captainOutputs.open(office.ID, id, message, reference);
    return;
  }
  const endpoint = '/api/output/' + encodeURIComponent(office.ID) + '/' + encodeURIComponent(id || 'reference') +
    (reference ? '?' + new URLSearchParams({message:String(message),path:reference}) : '');
  const response = await fetch(endpoint, { headers: { Authorization: 'Bearer ' + localStorage.getItem('captain-token') } });
  if (!response.ok) throw Error('File unavailable in the office workspace.');
  const blob = await response.blob();
  if (/\.(md|markdown)$/i.test(name) && blob.size <= 2 * 1024 * 1024) {
    const text = await blob.text();
    dialog(name, '<article class="output-preview chat-bubble is-markdown"></article>', 'Close', () => {});
    Transcript.appendMessageText($('.output-preview'), text, true);
    return;
  }
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
document.addEventListener('click', (e) => {
  const imageLink = e.target.closest('a[data-web-image]');
  if (imageLink?.href && typeof window !== 'undefined' && window.captainOutputs && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    e.preventDefault();
    void window.captainOutputs.webImage(imageLink.href).catch(err => toast(err.message));
    return;
  }
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.id === 'office-manager-cancel') return window.close();
  if (btn.id === 'office-menu') return openOfficeMenu();
  if (btn.id === 'toggle-offices') {
    localStorage.setItem('captain-offices-collapsed', officesCollapsed() ? 'no' : 'yes');
    paintOffices();
    $('#toggle-offices')?.focus?.({ preventScroll: true });
    return;
  }
  if (btn.dataset.officeSwitch) {
    if (btn.dataset.officeSwitch !== office?.ID || page === 'Offices') chooseOffice(btn.dataset.officeSwitch);
    return;
  }
  if (btn.dataset.officeOption) {
    if ($('#dialog').open) $('#dialog').close();
    return chooseOffice(btn.dataset.officeOption);
  }
  if (btn.dataset.officeProperties) {
    const target = offices.find((o) => o.ID === btn.dataset.officeProperties);
    if (target) showOfficeProperties(target);
    return;
  }
  if (btn.dataset.officeRemove) {
    const target = offices.find((o) => o.ID === btn.dataset.officeRemove);
    if (target) confirmOfficeDeletion(target);
    return;
  }
  if (
    btn.id === 'new-rule' ||
    btn.dataset.ruleEdit ||
    btn.dataset.ruleDelete ||
    btn.dataset.ruleToggle
  ) {
    handleRuleClick(btn);
    return;
  }
  if (btn.dataset.retryDecision !== undefined) {
    btn.disabled = true;
    change({ Action: 'retryDecision', ID: btn.dataset.retryDecision }).catch((error) => {
      btn.disabled = false;
      toast(error.message);
    });
    return;
  }
  if (btn.dataset.inboxMode) {
    page = 'Conversations';
    needsView = btn.dataset.inboxMode === 'needs';
    render();
    $('.question-tabs [aria-pressed="true"]').focus({ preventScroll: true });
    return;
  }
  if (btn.dataset.output || btn.dataset.fileReference || btn.dataset.download) {
    void openChatFile(btn).catch(err => toast(err.message));
    return;
  }
  if (btn.id === 'toggle-roster') {
    localStorage.setItem('captain-agent-tree/' + office.ID, expandedRoster() ? 'closed' : 'open');
    paintNavigation();
    $('#toggle-roster').focus({ preventScroll: true });
    return;
  }
  if (btn.dataset.session) {
    sessionID = btn.dataset.session;
    page = 'Session';
    revision = '';
    update(offices);
  }
  if (btn.dataset.turn !== undefined) {
    const index = Number(btn.dataset.turn);
    const key = office.ID + '/' + index;
    const expanded = !expandedTurns.has(key);
    const row = btn.closest('.session-message');
    const panel = row.querySelector('.turn-body');
    if (expanded) expandedTurns.add(key);
    else expandedTurns.delete(key);
    panel.dataset.expanded = String(expanded);
    btn.setAttribute('aria-expanded', String(expanded));
    btn.textContent = expanded ? 'Show Less' : 'Show More';
    measureTurn(panel.querySelector('[data-body]'));
    return;
  }
  if (btn.dataset.withdraw) {
    btn.disabled = true;
    change({ Action: 'withdraw', ID: btn.dataset.withdraw }).catch((err) => {
      btn.disabled = false;
      toast(err.message);
    });
  }
  if (btn.dataset.page) {
    page = btn.dataset.page;
    update(offices);
  }
  if (btn.id === 'addTask') editTask();
  if (btn.dataset.task) editTask(office.Tasks.find((t) => t.ID === btn.dataset.task));
  if (btn.id === 'addAgent') editAgent();
  if (btn.dataset.edit) editAgent(office.Agents.find((a) => a.ID === btn.dataset.edit));
  if (btn.dataset.delete) {
    const key = btn.dataset.delete;
    dialog(
      'Delete ' + nameOf(key) + '?',
      '<p>Tasks assigned to this agent will become unassigned.</p>',
      'Delete agent',
      () => change({ Action: 'delete', ID: key }),
    );
  }
});
function bindNavDivider() {
  const divider = $('#nav-divider');
  const key = 'captain-navigation-width';
  let preferred = Number(localStorage.getItem(key)) || 224;
  let width, grabOffset;
  function fit(requested) {
    const max = Math.max(200, Math.min(560, document.documentElement.clientWidth - 350));
    width = Math.round(Math.max(200, Math.min(max, requested)));
    document.body.style.setProperty('--nav-width', width + 'px');
    divider.setAttribute('aria-valuemin', '200');
    divider.setAttribute('aria-valuemax', String(max));
    divider.setAttribute('aria-valuenow', String(width));
    divider.setAttribute('aria-valuetext', width + ' pixels');
  }
  function remember() {
    preferred = width;
    localStorage.setItem(key, String(width));
  }
  divider.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    divider.focus({ preventScroll: true });
    grabOffset = e.clientX - width;
    divider.setPointerCapture(e.pointerId);
  };
  divider.onpointermove = (e) => {
    if (divider.hasPointerCapture(e.pointerId)) fit(e.clientX - grabOffset);
  };
  divider.onlostpointercapture = remember;
  divider.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const step = e.shiftKey ? 64 : 16;
    fit(
      e.key === 'Home'
        ? 200
        : e.key === 'End'
          ? Infinity
          : width + (e.key === 'ArrowLeft' ? -step : step),
    );
    remember();
  };
  window.addEventListener('resize', () => fit(preferred));
  fit(preferred);
}
document.addEventListener('DOMContentLoaded', bindNavDivider);
connect().catch((err) => {
  $('#content').textContent = err.message;
});
