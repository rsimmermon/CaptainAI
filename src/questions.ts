export interface Item {
  id: string;
  question: string;
  multiSelect: boolean;
  options: { id: string; label: string; description: string }[];
}
export interface Answer {
  id: string;
  choices: string[];
  text: string;
}
export interface Request {
  kind: 'clarification' | 'decision' | 'plan' | 'permission';
  requiresHuman: boolean;
  blocking: boolean;
  checkpoint: string;
  requestId: string;
  items: Item[];
}
export const protocol =
  'When you need input, return only JSON {"Question":{"kind":"clarification|decision|plan|permission","requiresHuman":false,"blocking":true,"checkpoint":"progress and next step","requestId":"optional provider ID","items":[{"id":"q1","question":"complete question or exact proposed action","multiSelect":false,"options":[{"id":"a","label":"Choice","description":"details"}]}]}}. Use one item per independent choice. For plans and permissions describe the precise scope; the host supplies approval choices. For informational questions set blocking=false.';
export function objectReply(text: string) {
  try {
    return JSON.parse(
      text
        .trim()
        .replace(/^\x60\x60\x60(?:json)?\s*/i, '')
        .replace(/\x60\x60\x60$/, ''),
    );
  } catch {
    return null;
  }
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing question or option text.');
  return value.trim();
}
function unique(rows: { id: string }[]) {
  if (new Set(rows.map((r) => r.id)).size !== rows.length)
    throw Error('Duplicate question or choice ID.');
}
export function parseRequest(raw: any): Request {
  if (
    !raw ||
    !['clarification', 'decision', 'plan', 'permission'].includes(raw.kind) ||
    !Array.isArray(raw.items) ||
    !raw.items.length
  )
    throw Error('Invalid question request.');
  const approval = ['plan', 'permission'].includes(raw.kind);
  const items: Item[] = raw.items.map((row: any, index: number) => {
    const options = approval
      ? [
          {
            id: 'approve',
            label: raw.kind === 'plan' ? 'Approve plan' : 'Approve this action',
            description: '',
          },
          {
            id: 'deny',
            label: raw.kind === 'plan' ? 'Request changes' : 'Deny this action',
            description: '',
          },
        ]
      : (row.options ?? []).map((o: any, i: number) => ({
          id: string(o.id ?? String(i + 1)),
          label: string(o.label),
          description: String(o.description ?? ''),
        }));
    unique(options);
    return {
      id: string(row.id ?? String(index + 1)),
      question: string(row.question),
      multiSelect: !approval && row.multiSelect === true,
      options,
    };
  });
  unique(items);
  return {
    kind: raw.kind,
    requiresHuman: raw.requiresHuman === true || raw.kind !== 'clarification',
    blocking: approval || raw.blocking !== false,
    checkpoint: String(raw.checkpoint ?? ''),
    requestId: String(raw.requestId ?? ''),
    items,
  };
}
export function validateAnswers(q: Request, raw: unknown): Answer[] {
  if (!Array.isArray(raw) || raw.length !== q.items.length) throw Error('Answer each question.');
  return q.items.map((item) => {
    const row = raw.find((r) => r?.id === item.id);
    if (!row || !Array.isArray(row.choices) || typeof row.text !== 'string')
      throw Error('Invalid answer.');
    const choices = item.options.filter((o) => row.choices.includes(o.id)).map((o) => o.id);
    const text = row.text.trim();
    if (
      choices.length !== row.choices.length ||
      (!item.multiSelect && choices.length > 1) ||
      (!choices.length && (!text || ['permission', 'plan'].includes(q.kind)))
    )
      throw Error('Choose a valid answer for ' + item.question);
    return { id: item.id, choices, text };
  });
}
