const automationTriggers = {
  interval: 'At a regular interval',
  weekly: 'On weekdays and time',
  prompt: 'Operator submits a prompt',
  turn: 'Agent finishes a turn',
  report: 'Worker reports a result',
  failure: 'Agent turn fails',
  done: 'Task moves to Done',
  blocked: 'Task stays blocked',
};
function automationTime(value) {
  return value ? new Date(value).toLocaleString() : '—';
}
function ruleSchedule(r) {
  if (r.When === 'interval') return 'Every ' + r.Minutes + ' minutes';
  if (r.When === 'weekly')
    return (
      r.Days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ') +
      ' at ' +
      r.Time +
      ' · ' +
      r.Zone
    );
  if (r.When === 'blocked') return 'Blocked for ' + r.Minutes + ' minutes';
  return automationTriggers[r.When];
}
function automationPage() {
  const rules = office.Automations || [];
  const expanded = new Set(
    Array.from(
      document.querySelectorAll('details[data-history][open]'),
      (el) => el.dataset.history,
    ),
  );
  return (
    title(
      'Automations',
      'Office schedules and event rules',
      '<button id="new-rule" class="primary">+ New automation</button>',
    ) +
    (rules.length
      ? rules
          .map((r) => {
            const history = r.History.map(
              (h) =>
                '<li><strong>' +
                esc(h.Outcome) +
                '</strong> · ' +
                esc(automationTime(h.At)) +
                '<p>' +
                esc(h.Detail) +
                '</p>' +
                (h.Due ? '<small>Scheduled for ' + esc(automationTime(h.Due)) + '</small>' : '') +
                (h.TaskID && office.Tasks.some((t) => t.ID === h.TaskID)
                  ? ' <button data-task="' + esc(h.TaskID) + '">View task</button>'
                  : '') +
                '</li>',
            ).join('');
            return (
              '<article class="automation-card"><div><h2>' +
              esc(r.Name) +
              '</h2><strong>' +
              (r.Enabled ? 'Enabled' : 'Paused') +
              '</strong></div>' +
              '<p>' +
              esc(ruleSchedule(r)) +
              ' → ' +
              (r.Action === 'notify' ? 'Post to Conversations' : 'Orchestrator review') +
              '</p><p>' +
              esc(r.Message) +
              '</p>' +
              (r.Next ? '<p>Next run · ' + esc(automationTime(r.Next)) + '</p>' : '') +
              (r.History[0]
                ? '<p>Last result · ' +
                  esc(r.History[0].Outcome) +
                  ' · ' +
                  esc(automationTime(r.History[0].At)) +
                  '</p>'
                : '') +
              '<button class="outline" data-rule-edit="' +
              esc(r.ID) +
              '">Edit</button> <button class="outline" data-rule-toggle="' +
              esc(r.ID) +
              '">' +
              (r.Enabled ? 'Pause' : 'Enable') +
              '</button> <button data-rule-delete="' +
              esc(r.ID) +
              '">Delete</button>' +
              '<details data-history="' +
              esc(r.ID) +
              '"' +
              (expanded.has(r.ID) ? ' open' : '') +
              '><summary>Run history (' +
              r.History.length +
              ')</summary>' +
              (history ? '<ol>' + history + '</ol>' : '<p>No runs yet.</p>') +
              '</details></article>'
            );
          })
          .join('')
      : '<p>No automations in this office yet. Create a schedule or choose an office event to trigger a rule.</p>')
  );
}
function ruleEditor(r = {}) {
  const oid = office.ID;
  const members = office.Agents.map((a) => [a.ID, a.Name]);
  const check = (key, label, on) =>
    '<label class="rule-check"><input type="checkbox" name="' +
    key +
    '" ' +
    (on ? 'checked' : '') +
    '> ' +
    label +
    '</label>';
  const fields =
    field('Name', 'Name', r.Name, true) +
    check('Enabled', 'Enabled', r.Enabled) +
    select('When', 'When', Object.entries(automationTriggers), r.When || 'interval') +
    '<div id="rule-duration">' +
    field('Minutes', 'Duration in minutes', r.Minutes ?? 60) +
    '</div>' +
    '<div id="rule-week"><fieldset><legend>Days</legend>' +
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      .map((d, i) => check('Day' + i, d, (r.Days ?? [1, 2, 3, 4, 5]).includes(i)))
      .join('') +
    '</fieldset>' +
    '<label>Local time<input type="time" name="Time" value="' +
    esc(r.Time || '09:00') +
    '"></label>' +
    field('Zone', 'Time zone', r.Zone || Intl.DateTimeFormat().resolvedOptions().timeZone) +
    '</div>' +
    '<fieldset><legend>Only if</legend><div id="rule-event">' +
    select('Agent', 'Triggering agent', [['', 'Any agent'], ...members], r.Agent) +
    select(
      'Status',
      'Linked task status',
      [['', 'Any status'], ...stages.map((s) => [s, s])],
      r.Status,
    ) +
    '</div>' +
    check(
      'NoQuestion',
      'No pending question for this task (office-wide without a task)',
      r.NoQuestion,
    ) +
    field('NoOpenTitle', 'No open task with a title containing', r.NoOpenTitle) +
    '<div id="rule-files">' +
    check('ChangedFiles', 'Worker reports changed files', r.ChangedFiles) +
    '</div></fieldset>' +
    select(
      'Action',
      'Then',
      [
        ['review', 'Send instruction to orchestrator'],
        ['notify', 'Post to Conversations and flag linked task'],
      ],
      r.Action,
    ) +
    '<div id="rule-specialist">' +
    select(
      'Preferred',
      'Preferred specialist',
      [['', 'Orchestrator decides'], ...members],
      r.Preferred,
    ) +
    '</div>' +
    area('Message', 'Action message', r.Message) +
    '<details><summary>Test rule preview</summary><p>Simulate the selected trigger using current office data.</p><div id="rule-sample">' +
    select(
      'SampleTask',
      'Sample task',
      [['', 'No linked task'], ...office.Tasks.map((t) => [t.ID, t.Title])],
      '',
    ) +
    select('SampleAgent', 'Sample agent', [['', 'Use task assignee'], ...members], '') +
    '</div><div id="rule-sample-files">' +
    check('SampleFiles', 'Simulate reported file changes', false) +
    '</div>' +
    '<button type="button" id="preview-rule" class="outline">Test rule</button><p id="preview-result" role="status"></p></details>';
  function values(v) {
    const scheduled = ['weekly', 'interval'].includes(v.When);
    return {
      Name: v.Name,
      Enabled: !!v.Enabled,
      When: v.When,
      Minutes: Number(v.Minutes),
      Days: [0, 1, 2, 3, 4, 5, 6].filter((d) => v['Day' + d]),
      Time: v.Time,
      Zone: v.Zone,
      Agent: scheduled ? '' : v.Agent,
      Status: scheduled ? '' : v.Status,
      NoQuestion: !!v.NoQuestion,
      NoOpenTitle: v.NoOpenTitle,
      ChangedFiles: v.When === 'report' && !!v.ChangedFiles,
      Action: v.Action,
      Preferred: v.Action === 'review' ? v.Preferred : '',
      Message: v.Message,
    };
  }
  const initial = JSON.stringify(r);
  dialog(r.ID ? 'Edit automation' : 'New automation', fields, 'Save automation', (v) => {
    const stored = office.Automations?.find((item) => item.ID === r.ID);
    if (
      r.ID &&
      (!stored ||
        JSON.stringify({ ...stored, Next: r.Next, Seen: r.Seen, History: r.History }) !== initial)
    )
      throw Error('This rule changed. Reopen it before saving.');
    return change({ Action: 'saveRule', OfficeID: oid, ID: r.ID, Rule: values(v) });
  });
  function show() {
    const kind = $('[name=When]').value,
      scheduled = ['weekly', 'interval'].includes(kind);
    $('#rule-duration').hidden = !['interval', 'blocked'].includes(kind);
    $('#rule-week').hidden = kind !== 'weekly';
    $('#rule-event').hidden = $('#rule-sample').hidden = scheduled;
    $('#rule-files').hidden = $('#rule-sample-files').hidden = kind !== 'report';
    $('#rule-specialist').hidden = $('[name=Action]').value !== 'review';
    $('#preview-result').textContent = '';
  }
  $('[name=When]').onchange = $('[name=Action]').onchange = show;
  show();
  $('#preview-rule').onclick = async () => {
    const result = $('#preview-result');
    const v = Object.fromEntries(new FormData($('#form')));
    try {
      const test = await api(
        {
          OfficeID: oid,
          Rule: values(v),
          TaskID: v.SampleTask,
          AgentID: v.SampleAgent,
          Files: v.SampleFiles ? ['sample'] : [],
        },
        '/api/automation-preview',
      );
      result.textContent =
        test.message + (test.next ? ' · Next occurrence ' + automationTime(test.next) : '');
    } catch (err) {
      result.textContent = err.message;
    }
  };
}
function handleRuleClick(btn) {
  if (btn.id === 'new-rule') return ruleEditor();
  const id = btn.dataset.ruleEdit || btn.dataset.ruleToggle || btn.dataset.ruleDelete;
  if (!id) return;
  const r = office.Automations.find((r) => r.ID === id);
  if (!r) return;
  if (btn.dataset.ruleEdit) ruleEditor(r);
  if (btn.dataset.ruleToggle)
    change({ Action: 'saveRule', ID: id, Rule: { ...r, Enabled: !r.Enabled } }).catch((e) =>
      toast(e.message),
    );
  if (btn.dataset.ruleDelete)
    dialog(
      'Delete ' + r.Name + '?',
      '<p>This removes the rule and its run history.</p>',
      'Delete automation',
      () => change({ Action: 'deleteRule', ID: id }),
    );
}
