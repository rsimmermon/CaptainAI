const automationTriggers = {
  interval: 'At a regular interval',
  weekly: 'On weekdays and time',
  heartbeat: 'Office heartbeat',
  context: 'Compact at turn end',
  pressure: 'Clear at a usage threshold',
  switch: 'Clear on a worker task switch',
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
  if (r.When === 'heartbeat') return 'Every ' + r.Minutes + ' min after ' + r.QuietMinutes + ' min of quiet';
  if (r.When === 'switch') return 'New task after ' + r.Minutes + ' min in the worker session';
  if (r.When === 'pressure') return 'Check every ' + r.Minutes + ' min at ' + r.SmallPercent + '% · ' + r.LargePercent + '% for large windows';
  if (r.When === 'context') return r.SmallPercent + '% of smaller windows · ' + r.LargePercent + '% of large windows · ' + r.Minutes + ' min fallback';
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
    toolbar(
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
              '<article class="automation-card"><div class="automation-heading"><h2>' +
              esc(r.Name) +
              '</h2><strong>' +
              (r.Enabled ? 'Enabled' : 'Paused') +
              '</strong></div>' +
              '<p>' +
              esc(ruleSchedule(r)) +
              ' → ' +
              (r.Action === 'clear' ? 'Start fresh session' : r.Action === 'compact' ? 'Compact session' : r.Action === 'notify' ? 'Post to Conversations' : 'Orchestrator review') +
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
              '<div class="card-actions">' +
              cardAction('rule-edit', r.ID, 'Edit') +
              cardAction('rule-toggle', r.ID, r.Enabled ? 'Pause' : 'Enable') +
              cardAction('rule-delete', r.ID, 'Delete') +
              '</div>' +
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
  const number = (name, label, value, max, min = 1) =>
    '<label><span>' + label + '</span><input type="number" step="1" min="' + min +
    '" max="' + max + '" name="' + name + '" value="' + esc(value) + '"></label>';
  const fields =
    '<div class="rule-editor"><div class="rule-identity">' +
    field('Name', 'Automation name', r.Name, true) +
    check('Enabled', 'Enabled', r.Enabled) + '</div>' +
    select('When', 'Trigger', Object.entries(automationTriggers), r.When || 'interval') +
    '<section class="rule-settings"><p id="rule-description"></p><div id="rule-duration">' +
    number('Minutes', 'Interval in minutes', r.Minutes ?? 60, 525600) + '</div>' +
    '<div id="rule-quiet">' + number('QuietMinutes', 'Quiet period in minutes', r.QuietMinutes ?? 5, 525600) + '</div>' +
    '<div id="rule-context"><div class="rule-pair">' +
    number('SmallPercent', 'Smaller windows (%)', r.SmallPercent ?? 50, 100, 0) +
    number('LargePercent', 'Large windows (%)', r.LargePercent ?? 30, 100, 0) +
    '</div><small id="rule-tokens"></small></div>' +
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
    '<div id="rule-extra-compact">' + check('CompactOnFire', 'Also compact sessions above an enabled compaction threshold', r.CompactOnFire) + '</div></section>' +
    '<details class="rule-conditions"' + (r.Agent || r.Status || r.NoQuestion || r.NoOpenTitle || r.ChangedFiles ? ' open' : '') +
    '><summary>Conditions</summary><div id="rule-event">' +
    select('Agent', 'Triggering agent', [['', 'Any agent'], ...members], r.Agent) +
    '<div id="rule-status">' + select(
      'Status',
      'Linked task status',
      [['', 'Any status'], ...stages.map((s) => [s, s])],
      r.Status,
    ) + '</div>' +
    '</div>' +
    check(
      'NoQuestion',
      'No pending question for this task (office-wide without a task)',
      r.NoQuestion,
    ) +
    field('NoOpenTitle', 'No open task with a title containing', r.NoOpenTitle) +
    '<div id="rule-files">' +
    check('ChangedFiles', 'Worker reports changed files', r.ChangedFiles) +
    '</div></details>' +
    select(
      'Action',
      'Then',
      [
        ['clear', 'Start a fresh provider session'],
        ['compact', 'Compact agent session'],
        ['review', 'Send instruction to orchestrator'],
        ['notify', 'Post to Conversations and flag linked task'],
      ],
      r.Action || 'review',
    ) +
    '<div id="rule-specialist">' +
    select(
      'Preferred',
      'Preferred specialist',
      [['', 'Orchestrator decides'], ...members],
      r.Preferred,
    ) +
    '</div>' +
    ('<div id="rule-message">' + area('Message', '<span>Action message</span>', r.Message) + '</div>') +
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
    '<button type="button" id="preview-rule" class="outline">Test rule</button><p id="preview-result" role="status"></p></details></div>';
  function values(v) {
    const scheduled = ['weekly', 'interval', 'heartbeat'].includes(v.When);
    return {
      Name: v.Name,
      Enabled: !!v.Enabled,
      When: v.When,
      Minutes: Number(v.Minutes ?? 60),
      QuietMinutes: Number(v.QuietMinutes),
      CompactOnFire: ['weekly', 'interval'].includes(v.When) && !!v.CompactOnFire,
      Days: [0, 1, 2, 3, 4, 5, 6].filter((d) => v['Day' + d]),
      Time: v.Time,
      Zone: v.Zone,
      Agent: scheduled ? '' : v.Agent,
      SmallPercent: Number(v.SmallPercent),
      LargePercent: Number(v.LargePercent),
      Status: scheduled || ['context','pressure'].includes(v.When) ? '' : v.Status,
      NoQuestion: !!v.NoQuestion,
      NoOpenTitle: v.NoOpenTitle,
      ChangedFiles: v.When === 'report' && !!v.ChangedFiles,
      Action: v.Action,
      Preferred: v.Action === 'review' && v.When !== 'heartbeat' ? v.Preferred : '',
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
  const hints = {
    heartbeat: 'Ask the orchestrator to review outstanding work once the office is quiet.',
    pressure: 'At each idle check, start fresh for measured sessions above either threshold. Office records remain available.',
    switch: 'Before a worker starts a different task, save its previous report as a handoff and start a fresh session.',
    context: 'Check Codex and Claude at turn end. Use the fallback interval for unknown usage or a zero threshold.',
  };
  function tokenHint() {
    const small = Number($('[name=SmallPercent]').value) * 2000;
    const large = Number($('[name=LargePercent]').value) * 10000;
    $('#rule-tokens').textContent = small.toLocaleString() + ' tokens on a 200k window · ' +
      large.toLocaleString() + ' on a 1M window. Large windows start at 500k.';
  }
  function show() {
    const kind = $('[name=When]').value;
    const scheduled = ['weekly','interval'].includes(kind);
    const thresholds = ['context','pressure'].includes(kind);
    const fixedAction = { context: 'compact', pressure: 'clear', switch: 'clear', heartbeat: 'review' }[kind];
    const action = $('[name=Action]');
    for (const option of action.options)
      option.disabled = fixedAction ? option.value !== fixedAction : ['compact','clear'].includes(option.value);
    if (fixedAction) action.value = fixedAction;
    else if (action.selectedOptions[0]?.disabled) action.value = 'review';
    action.closest('label').hidden = !!fixedAction;
    $('#rule-description').textContent = hints[kind] || '';
    $('#rule-description').hidden = !hints[kind];
    $('#rule-quiet').hidden = kind !== 'heartbeat';
    $('#rule-context').hidden = !thresholds;
    $('#rule-extra-compact').hidden = !scheduled;
    $('#rule-status').hidden = thresholds;
    $('#rule-duration span').textContent = { switch: 'Minimum session age in minutes', context: 'Fallback interval in minutes',
      blocked: 'Time blocked in minutes' }[kind] || 'Check interval in minutes';
    $('#rule-duration').hidden = !['interval','blocked','context','pressure','switch','heartbeat'].includes(kind);
    $('#rule-week').hidden = kind !== 'weekly';
    $('#rule-event').hidden = $('#rule-sample').hidden = scheduled || kind === 'heartbeat';
    $('#rule-files').hidden = $('#rule-sample-files').hidden = kind !== 'report';
    $('#rule-specialist').hidden = action.value !== 'review' || kind === 'heartbeat';
    $('#rule-message span').textContent = action.value === 'clear' ? 'Instruction for the next session (optional)' :
      action.value === 'compact' ? 'Claude compaction focus' : 'Action message';
    $('#preview-result').textContent = '';
    $('.rule-settings').hidden = !scheduled && !hints[kind] && kind !== 'blocked';
    for (const input of document.querySelectorAll('.rule-settings input[type=number]')) input.disabled = !!input.closest('[hidden]');
    for (const name of ['SmallPercent', 'LargePercent']) $('[name=' + name + ']').min = kind === 'pressure' ? '1' : '0';
    tokenHint();
  }
  $('[name=When]').onchange = () => {
    const kind = $('[name=When]').value;
    $('[name=Minutes]').value = kind === r.When ? r.Minutes :
      ({ context: 40, pressure: 120, switch: 60, heartbeat: 2 }[kind] ?? 60);
    if (['pressure','context'].includes(kind)) {
      $('[name=SmallPercent]').value = kind === r.When ? r.SmallPercent : kind === 'pressure' ? 90 : 50;
      $('[name=LargePercent]').value = kind === r.When ? r.LargePercent : kind === 'pressure' ? 80 : 30;
    }
    show();
  };
  $('[name=Action]').onchange = show;
  $('[name=SmallPercent]').oninput = $('[name=LargePercent]').oninput = tokenHint;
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
