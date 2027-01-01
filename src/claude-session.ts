import { engineEnv } from './catalog';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { SessionTurn } from './sessions';
import { fingerprint, toolResult, toolUse, type ToolUse } from './sessions';
import { runningAgents, idleMilliseconds } from './codex-server';
import { endProcess, stoppedByOperator } from './processes';

interface Callbacks {
  compact?: boolean;
  usage: (s: string) => void;
  activity: (s: string, tool?: ToolUse) => void;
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
    env: { ...engineEnv(executable), CLAUDE_CODE_RESUME_INTERRUPTED_TURN: '0' },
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
  const modelWindows = new Map<string, number>();
  let usageModel = '';
  let lastUsage: number | undefined;
  function reportUsage(limit?: number) {
    if (lastUsage === undefined) return;
    const capacity = limit ? ' / ' + limit.toLocaleString('en-US') : '';
    active?.usage(lastUsage.toLocaleString('en-US') + capacity + ' tokens');
  }
  let compactBoundary = false;
  let approvals = new AbortController();
  const requests = new Map<string, AbortController>();
  const toolsUsed = new Map<string, string>();
  const approved = new Set<string>();
  function close(err = Error('Claude session closed.'), cause = signal) {
    if (closed) return;
    closed = true;
    approvals.abort();
    clearTimeout(timer);
    signal.removeEventListener('abort', shutdown);
    clients.delete(key);
    if (pid) runningAgents.delete(pid);
    endProcess(child, cause);
    child.stdin.end();
    active?.reject(err);
    active = undefined;
  }
  const shutdown = () => close();
  signal.addEventListener('abort', shutdown, { once: true });
  child.stderr.on('data', (v) => {
    errorText = (errorText + v).slice(-4000);
  });
  child.once('error', (error) => close(error));
  child.stdin.on('error', (error) => close(error));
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
    if (ev.type === 'control_cancel_request') {
      requests.get(ev.request_id)?.abort();
      return;
    }
    if (ev.type === 'control_request') {
      const pending = active;
      const req = ev.request, id = ev.request_id;
      if (typeof id !== 'string' || requests.has(id)) { close(Error('Invalid Claude approval request.')); return; }
      const request = new AbortController();
      requests.set(id, request);
      const signal = AbortSignal.any([approvals.signal, request.signal]);
      const detail = 'Allow Claude ' + req?.tool_name + ' once in ' + cwd + '?\n' + JSON.stringify(req?.input);
      const ask = pending.worker && pending.session.native !== 'block' &&
        req?.subtype === 'can_use_tool' && typeof req.tool_name === 'string' &&
        req.tool_name.length > 0 && req.input !== undefined && detail.length <= 16000 &&
        (pending.session.native !== 'files' || ['Read', 'Glob', 'Grep', 'Edit', 'Write'].includes(req.tool_name));
      void Promise.resolve(ask ? pending.session.approve?.(detail, signal) : false).then(allow => {
        if (allow && !signal.aborted && active === pending) approved.add(req.tool_use_id);
        if (!closed && active === pending && !signal.aborted) child.stdin.write(JSON.stringify({
          type: 'control_response', response: { subtype: 'success', request_id: id, response: allow ?
            { behavior: 'allow', updatedInput: req.input } : { behavior: 'deny', message: 'Permission declined.' } },
        }) + '\n');
      }).catch(() => close(Error('Claude permission request failed.'))).finally(() => requests.delete(id));
      return;
    }
    if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
      for (const part of ev.message.content) {
        const op = toolsUsed.get(part.tool_use_id);
        if (part.type !== 'tool_result' || !op) continue;
        toolsUsed.delete(part.tool_use_id);
        active.activity('', toolResult(part.tool_use_id, part.content, part.is_error === true));
        if (approved.delete(part.tool_use_id)) active.activity('Approved tool ' +
          (part.is_error ? 'failed' : 'completed') + ': ' + op.slice(0, 400));
        if (active.session.toolResult?.(op, part.is_error === true)) {
          close(Error('Paused after repeated tool failures.'));
          return;
        }
      }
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
        usageModel = ev.message?.model || '';
        reportUsage(modelWindows.get(usageModel));
      }
      if (active.worker)
        for (const part of ev.message?.content ?? []) {
          if (part.type === 'text') active.activity(part.text);
          if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking.trim())
            active.activity('Thinking.', toolUse('Thinking', part.thinking.trim()));
          if (part.type === 'tool_use') {
            toolsUsed.set(part.id, part.name + ' ' + JSON.stringify(part.input));
            active.activity('Using ' + part.name + '.', toolUse(part.name, part.input, part.id));
          }
        }
    }
    if (ev.type === 'result') {
      approvals.abort();
      const u = ev.usage;
      if (u) active.session.meter?.((u.input_tokens || 0) + (u.output_tokens || 0) +
        (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0));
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
      const models = Object.entries(ev.modelUsage ?? {}) as [string, { contextWindow?: number }][];
      for (const [model, info] of models) {
        const window = info?.contextWindow;
        if (typeof window === 'number' && Number.isSafeInteger(window) && window > 0)
          modelWindows.set(model, window);
      }
      const model = usageModel || (models.length === 1 ? models[0][0] : '');
      const limit = modelWindows.get(model);
      if (limit) reportUsage(limit);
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
        usageModel = '';
        lastUsage = undefined;
        approvals = new AbortController();
        toolsUsed.clear();
        approved.clear();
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
  // A warm client was connected under an earlier turn, so this turn's stop needs its own listener.
  const running = client;
  const stop = () => running.close(stoppedByOperator, signal);
  signal.addEventListener('abort', stop, { once: true });
  return running.run(input, session, worker, callbacks).finally(() => signal.removeEventListener('abort', stop));
}
