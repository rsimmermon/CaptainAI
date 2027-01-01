namespace OfficeQuestionCards {
  type Question = import('./office').Office['Questions'][number];
  type Answer = import('./questions').Answer;
  // What the operator has entered and been told, kept while the page redraws the card.
  interface Draft {
    values: Answer[];
    checked: boolean;
    sending: boolean;
    error: string;
    paint: () => void;
  }
  const drafts = new Map<string, Draft>();
  const list = (numbers: number[]) =>
    numbers.length < 2 ? String(numbers[0]) : numbers.slice(0, -1).join(', ') + ' and ' + numbers.at(-1);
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
    const draft: Draft = drafts.get(q.ID) ?? {
      values: q.items.map((i) => ({ id: i.id, choices: [] as string[], text: '' })),
      checked: false,
      sending: false,
      error: '',
      paint() {},
    };
    drafts.set(q.ID, draft);
    const values = draft.values;
    const submit = document.createElement('button');
    const written = q.kind !== 'plan' && q.kind !== 'permission';
    const groups: HTMLFieldSetElement[] = [];
    const flags: HTMLElement[] = [];
    const error = document.createElement('p');
    const needed = document.createElement('p');
    const unanswered = () =>
      values.flatMap((v, i) => (v.choices.length || (written && v.text.trim()) ? [] : [i]));
    // The button stays clickable so that a click can say what is missing. The message
    // appears after that click and follows the answers until none is missing.
    const paint = (draft.paint = () => {
      const open = unanswered();
      if (!open.length) draft.checked = false;
      const shown = draft.checked ? open : [];
      groups.forEach((group, i) => {
        group.classList.toggle('missing', shown.includes(i));
        flags[i].hidden = !shown.includes(i);
      });
      const one = q.items[0];
      needed.textContent = !shown.length ? '' : 'Still needs an answer: ' + (
        q.items.length > 1
          ? (shown.length > 1 ? 'questions ' : 'question ') + list(shown.map((i) => i + 1)) + ' of ' + q.items.length
          : !written ? 'choose an option'
            : one.options.length ? 'choose an option or write a response' : 'write an answer');
      error.textContent = draft.error;
      submit.disabled = draft.sending;
    });
    q.items.forEach((item, i) => {
      const group = add(form, 'fieldset');
      groups.push(group);
      const legend = add(group, 'legend');
      if (q.Gate) {
        legend.textContent = item.question;
        legend.className = 'permission-detail';
      } else Transcript.appendMessageText(legend, item.question, true);
      const flag = add(group, 'small', 'Needs an answer');
      flag.className = 'question-flag';
      flags.push(flag);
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
          paint();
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
        paint();
      };
    });
    error.setAttribute('role', 'alert');
    needed.className = 'question-needed';
    needed.setAttribute('role', 'status');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = 'Send answer';
    form.append(error, needed, submit);
    paint();
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (draft.sending) return;
      const first = groups[unanswered()[0]];
      if (first) {
        draft.checked = true;
        paint();
        first.scrollIntoView({ block: 'nearest' });
        first.querySelector<HTMLElement>('input, textarea')?.focus({ preventScroll: true });
        return;
      }
      draft.sending = true;
      draft.error = '';
      paint();
      try {
        await send(values);
        drafts.delete(q.ID);
      } catch (err) {
        draft.sending = false;
        draft.error = err instanceof Error ? err.message : String(err);
        // The page may have redrawn the card while the answer was on its way.
        draft.paint();
      }
    };
    parent.append(form);
  }
}
