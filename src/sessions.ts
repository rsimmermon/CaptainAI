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
