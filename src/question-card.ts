namespace OfficeQuestionCards {
  type Question = import('./office').Office['Questions'][number];
  type Answer = import('./questions').Answer;
  const drafts = new Map<string, Answer[]>();
  export function mount(
    parent: HTMLElement,
    q: Question,
    agent: string,
    task: string,
    link: boolean,
    send: (values: Answer[]) => Promise<void>,
  ) {
    const form = document.createElement('form');
    form.className = 'question-card';
    function add<K extends keyof HTMLElementTagNameMap>(target: HTMLElement, tag: K, text = '') {
      const el = document.createElement(tag);
      el.textContent = text;
      target.append(el);
      return el;
    }
    const head = add(form, 'header');
    add(head, 'strong', agent + ' · ' + q.kind);
    if (link) {
      const open = add(head, 'button', 'Open session');
      open.type = 'button';
      open.dataset.session = q.AgentID;
    }
    add(
      form,
      'small',
      [task, q.blocking ? 'Waiting for an answer' : 'Informational'].filter(Boolean).join(' · '),
    );
    const values =
      drafts.get(q.ID) ?? q.items.map((i) => ({ id: i.id, choices: [] as string[], text: '' }));
    drafts.set(q.ID, values);
    const submit = document.createElement('button');
    const written = q.kind !== 'plan' && q.kind !== 'permission';
    const ready = () => {
      submit.disabled = !values.every((v) => v.choices.length || (written && v.text.trim()));
      // Say what is missing, since a disabled button cannot explain itself.
      submit.title = !submit.disabled ? '' :
        !written ? 'Choose an option' + (q.items.length > 1 ? ' for every item' : '') + ' to send' :
        q.items.some((i) => i.options.length)
          ? 'Choose an option or write a response' + (q.items.length > 1 ? ' for every item' : '') + ' to send'
          : 'Write an answer to send';
    };
    q.items.forEach((item, i) => {
      const group = add(form, 'fieldset');
      const legend = add(group, 'legend');
      if (q.Gate) {
        legend.textContent = item.question;
        legend.className = 'permission-detail';
      } else Transcript.appendMessageText(legend, item.question, true);
      const value = values[i];
      item.options.forEach((o, k) => {
        const label = add(group, 'label');
        const input = add(label, 'input');
        input.type = item.multiSelect ? 'checkbox' : 'radio';
        input.name = q.ID + '-' + i;
        input.id = q.ID + '-' + i + '-' + k;
        input.checked = value.choices.includes(o.id);
        input.onchange = () => {
          value.choices = item.multiSelect
            ? [...value.choices.filter((id) => id !== o.id), ...(input.checked ? [o.id] : [])]
            : [o.id];
          ready();
        };
        const option = add(label, 'span', o.label);
        if (o.description) add(option, 'small', o.description);
      });
      const note = add(group, 'textarea');
      note.id = q.ID + '-note-' + i;
      note.placeholder = item.options.length ? 'Add a written response' : 'Your answer';
      note.setAttribute('aria-label', 'Written answer for ' + item.question);
      note.value = value.text;
      note.oninput = () => {
        value.text = note.value;
        ready();
      };
    });
    const error = add(form, 'p');
    error.setAttribute('role', 'alert');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = 'Send answer';
    form.append(submit);
    ready();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await send(values);
        drafts.delete(q.ID);
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : String(err);
        ready();
      }
    };
    parent.append(form);
  }
}
