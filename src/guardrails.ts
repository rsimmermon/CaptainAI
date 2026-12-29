export interface Guardrails {
  version: 1;
  repository: string;
  branch: string;
  push: 'allow' | 'ask' | 'block';
  native?: 'default' | 'ask' | 'block' | 'files';
  failureLimit: number;
  dailyTokens: number;
  agentDailyTokens: number;
}

export const defaultGuardrails: Guardrails = {
  version: 1, repository: 'origin', branch: 'main', push: 'allow',
  failureLimit: 0, dailyTokens: 0, agentDailyTokens: 0,
};

export function guardrails(input: Partial<Guardrails> | undefined): Guardrails {
  if (!input || input.version !== 1 || !['allow', 'ask', 'block'].includes(input.push!))
    throw Error('Choose a protected push policy.');
  const repository = input.repository?.trim(), branch = input.branch?.trim();
  if (!repository || repository.length > 180 || /[\x00-\x1f]/.test(repository))
    throw Error('Enter a receiver name.');
  if (!branch || !/^[a-zA-Z0-9][\w./-]{0,199}$/.test(branch) ||
      branch.includes('..') || branch.split('/').some(p => !p || p.startsWith('.') || p.endsWith('.') || p.endsWith('.lock')))
    throw Error('Enter a valid protected branch.');
  for (const n of [input.failureLimit, input.dailyTokens, input.agentDailyTokens])
    if (!Number.isSafeInteger(n) || n! < 0) throw Error('Limits must be nonnegative whole numbers.');
  const native = input.native ?? 'default';
  if (!['default', 'ask', 'block', 'files'].includes(native)) throw Error('Choose a provider approval mode.');
  return { version: 1, repository, branch, push: input.push!, native, failureLimit: input.failureLimit!,
    dailyTokens: input.dailyTokens!, agentDailyTokens: input.agentDailyTokens! };
}

export interface RefUpdate { old: string; next: string; ref: string }
export function refUpdates(raw: unknown): RefUpdate[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 1024) throw Error('Invalid Git update batch.');
  return raw.map(row => {
    if (!row || typeof row.old !== 'string' || typeof row.next !== 'string' ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.old) ||
        !/^[a-f0-9]+$/.test(row.next) || row.next.length !== row.old.length ||
        typeof row.ref !== 'string' || !/^refs\/[^\s\x00-\x1f]+$/.test(row.ref))
      throw Error('Invalid Git ref update.');
    return { old: row.old, next: row.next, ref: row.ref };
  });
}
