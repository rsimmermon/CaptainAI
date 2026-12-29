import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { SessionTurn } from './sessions';
import { fingerprint } from './sessions';
import { runningAgents, idleMilliseconds } from './codex-server';

interface Callbacks {
  compact?: boolean;
  usage: (s: string) => void;
  activity: (s: string) => void;
}
const clients = new Map<string, ReturnType<typeof connect>>();
export function releaseClaude(key: string) {
  clients.get(key)?.close();
}
export function claudeWarm(key: string) {
  return clients.has(key);
}

function connect(
  key: string,
  profile: string,
  name: string,
  executable: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
) {
  const child = spawn(executable, args, {
    cwd,
    stdio: 'pipe',
    windowsHide: true,
    env: { ...process.env, CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '0' },
  });
  const pid = child.pid;
  if (pid) runningAgents.set(pid, name + ' · Claude');
  let sessionId = '',
    errorText = '',
    closed = false;
  let timer: NodeJS.Timeout | undefined;
  let active:
    | (Callbacks & {
        session: SessionTurn;
        worker: boolean;
        resolve: (v: string) => void;
        reject: (e: Error) => void;
      })
    | undefined;
  let lastUsage = 0;
  let compactBoundary = false;
  function close(err = Error('Claude session closed.')) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', shutdown);
    clients.delete(key);
    if (pid) runningAgents.delete(pid);
    child.stdin.end();
    child.kill();
    active?.reject(err);
    active = undefined;
  }
  const shutdown = () => close();
  signal.addEventListener('abort', shutdown, { once: true });
  child.stderr.on('data', (v) => {
    errorText = (errorText + v).slice(-4000);
  });
  child.once('error', close);
  child.stdin.on('error', close);
  child.once('close', () => {
    if (active?.session.id && /no conversation found|session (?:was )?not found/i.test(errorText))
      active.session.unavailable();
    close(Error(errorText.trim() || 'Claude exited before returning a result.'));
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!active) return;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) {
      if (
        (active.session.id && active.session.id !== ev.session_id) ||
        (sessionId && sessionId !== ev.session_id)
      ) {
        close(Error('Claude returned an unexpected session.'));
        return;
      }
      sessionId = ev.session_id;
      active.session.record(sessionId);
    }
    if (ev.type === 'system' && ev.subtype === 'compact_boundary' && ev.session_id === sessionId)
      compactBoundary = true;
    if (ev.type === 'assistant') {
      const u = ev.message?.usage;
      if (u) {
        lastUsage =
          (u.input_tokens || 0) +
          (u.cache_creation_input_tokens || 0) +
          (u.cache_read_input_tokens || 0) +
          (u.output_tokens || 0);
        active.usage(lastUsage.toLocaleString('en-US') + ' tokens');
      }
      if (active.worker)
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'text') active.activity(part.text);
          if (part.type === 'tool_use') active.activity('Using ' + part.name + '.');
        }
    }
    if (ev.type === 'result') {
      if (ev.is_error || (active.compact ? !compactBoundary : !ev.result?.trim())) {
        if (
          active.session.id &&
          /no conversation found|session (?:was )?not found/i.test(ev.result ?? '')
        )
          active.session.unavailable();
        close(Error(active.compact ? 'Claude did not confirm compaction.' : ev.result || 'Claude returned no final response.'));
        return;
      }
      if (!sessionId || (ev.session_id && ev.session_id !== sessionId)) {
        close(Error('Claude did not confirm the expected session.'));
        return;
      }
      const limit = (Object.values(ev.modelUsage ?? {}) as { contextWindow?: number }[])[0]
        ?.contextWindow;
      if (limit && lastUsage)
        active.usage(
          lastUsage.toLocaleString('en-US') + ' / ' + limit.toLocaleString('en-US') + ' tokens',
        );
      clearTimeout(timer);
      if (!active.session.keepWarm) {
        timer = setTimeout(shutdown, idleMilliseconds());
        timer.unref();
      }
      active.resolve(ev.result || '');
      active = undefined;
    }
  });
  return {
    profile,
    close,
    run(input: string, session: SessionTurn, worker: boolean, callbacks: Callbacks) {
      if (closed || active) return Promise.reject(Error('Claude session unavailable.'));
      clearTimeout(timer);
      timer = setTimeout(() => close(Error('Claude turn timed out.')), 30 * 60_000);
      return new Promise<string>((resolve, reject) => {
        compactBoundary = false;
        active = { ...callbacks, resolve, reject, session, worker };
        if (sessionId) session.record(sessionId);
        child.stdin.write(input);
      });
    },
  };
}

export function claudeLaunchArgs(args: string[], id?: string) {
  return id ? [...args, '--resume', id] : args;
}

export function claudeTurn(
  name: string,
  executable: string,
  args: string[],
  cwd: string,
  session: SessionTurn,
  input: string,
  worker: boolean,
  signal: AbortSignal,
  callbacks: Callbacks,
) {
  signal.throwIfAborted();
  const profile = fingerprint([executable, args, cwd]);
  let client = clients.get(session.key);
  if (client && client.profile !== profile) {
    client.close();
    client = undefined;
  }
  if (!client) {
    client = connect(
      session.key,
      profile,
      name,
      executable,
      claudeLaunchArgs(args, session.id),
      cwd,
      signal,
    );
    clients.set(session.key, client);
  }
  return client.run(input, session, worker, callbacks);
}
