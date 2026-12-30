import { createHash } from 'node:crypto';

export interface Cursor {
  inbox: number;
  agents: Record<string, string>;
  board: Record<string, string>;
  questions: Record<string, string>;
}
export interface StoredSession {
  scope: string;
  id: string;
  cursor?: Cursor;
  usage?: string;
  compacted?: boolean;
  started?: number;
  task?: string;
  handoff?: string;
  meteredTotal?: number;
}
export interface SessionTurn {
  key: string;
  id?: string;
  keepWarm: boolean;
  native?: import('./guardrails').Guardrails['native'];
  approve?: (description: string, signal: AbortSignal) => Promise<boolean>;
  meter?: (tokens: number, cumulative?: boolean) => void;
  toolResult?: (operation: string, failed: boolean) => boolean;
  record: (id: string, turnId?: string) => void;
  unavailable: () => void;
}

export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function changedRows<T extends { ID: string }>(
  rows: T[],
  previous?: Record<string, string>,
) {
  const current = Object.fromEntries(rows.map((row) => [row.ID, fingerprint(row)]));
  return {
    current,
    changed: previous ? rows.filter((row) => current[row.ID] !== previous[row.ID]) : rows,
    removed: Object.keys(previous ?? {}).filter((id) => !(id in current)),
  };
}

/** A tool call as a person would read it: the tool and its command, path or query. */
export interface ToolUse { name: string; detail: string }
export function toolUse(name: unknown, input: unknown): ToolUse {
  const args = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const pick = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt']
    .map((key) => args[key]).find((value) => typeof value === 'string' && value.trim());
  const detail = typeof input === 'string' ? input
    : typeof pick === 'string' ? pick
    : Object.keys(args).length ? JSON.stringify(args, null, 2) : '';
  return { name: String(name || 'Tool'), detail: detail.length > 4000 ? detail.slice(0, 4000) + '\n…' : detail };
}
