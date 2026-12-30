export interface Guardrails {
  version: 1;
  repository: string;
  branch: string;
  push: 'allow' | 'ask' | 'block';
  native?: 'default' | 'ask' | 'block' | 'files';
  failureLimit: number;
  dailyTokens: number;
  agentDailyTokens: number;
  // Run by the host in the worker's folder after each completed work turn.
  verifyCommand?: string;
  verifyArgs?: string[];
  // Operator's own estimate, in US dollars per million reported tokens.
  tokenPrice?: number;
  // What the host does with a turn cut off by a restart: ask the operator, or
  // send the agent back to it in the same session.
  interrupted?: 'ask' | 'resume';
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
  const verifyCommand = typeof input.verifyCommand === 'string' ? input.verifyCommand.trim() : '';
  const verifyArgs = input.verifyArgs ?? [];
  if (verifyCommand.length > 500 || /[\x00-\x1f]/.test(verifyCommand) || !Array.isArray(verifyArgs) ||
      verifyArgs.length > 64 || verifyArgs.some(a => typeof a !== 'string' || a.length > 2000 || a.includes('\0')))
    throw Error('Enter a verification command with one argument per line.');
  if (!verifyCommand && verifyArgs.length) throw Error('Enter the verification command before its arguments.');
  const tokenPrice = input.tokenPrice ?? 0;
  if (typeof tokenPrice !== 'number' || !Number.isFinite(tokenPrice) || tokenPrice < 0 || tokenPrice > 100000)
    throw Error('Enter a token price of zero or more.');
  const interrupted = input.interrupted ?? 'ask';
  if (interrupted !== 'ask' && interrupted !== 'resume') throw Error('Choose what happens after an interrupted run.');
  return { version: 1, repository, branch, push: input.push!, native, failureLimit: input.failureLimit!,
    dailyTokens: input.dailyTokens!, agentDailyTokens: input.agentDailyTokens!,
    ...(verifyCommand && { verifyCommand, verifyArgs }), ...(tokenPrice && { tokenPrice }),
    ...(interrupted === 'resume' && { interrupted }) };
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
