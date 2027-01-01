import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { toolResult, toolUse, type SessionTurn, type ToolUse } from './sessions';
import type { Agent } from './office';
import type { Attachment } from './attachments';
import { codexServerCommand, engineEnv } from './catalog';
import { endProcess, stoppedByOperator } from './processes';

export const runningAgents = new Map<number, string>();
const servers = new Map<string, CodexServer>();

export function codexWarm(key: string) {
  return servers.has(key);
}
export function steeringServer(key: string, turn?: string) {
  const server = servers.get(key);
  return turn && server?.activeTurn === turn ? server : undefined;
}
export function idleMilliseconds() {
  const minutes = Number(process.env.CAPTAIN_AGENT_IDLE_MINUTES || 20);
  return (Number.isFinite(minutes) && minutes >= 0 ? Math.min(minutes, 1440) : 20) * 60000;
}
export function releaseSession(key: string) {
  servers.get(key)?.close();
}

class CodexServer {
  private process: ChildProcessWithoutNullStreams;
  activeTurn?: string;
  async steer(turn: string, text: string, files: Attachment[]) {
    if (this.activeTurn !== turn) throw Error('This turn has ended.');
    const result = await this.request('turn/steer', {
      threadId: this.thread,
      expectedTurnId: turn,
      input: [
        { type: 'text', text: text + files.map(f => '\nAttachment: ' + JSON.stringify(f.name) + ' at ' + JSON.stringify(f.path)).join('') },
        ...files.filter(f => f.image).map(f => ({ type: 'localImage', path: f.path })),
      ],
    });
    if (result.turnId !== turn) throw Error('Codex did not confirm steering this turn.');
  }
  private counter = 0;
  private pending = new Map<
    number,
    { resolve: (result: any) => void; reject: (error: Error) => void }
  >();
  private dead = false;
  private timer?: NodeJS.Timeout;
  private onEvent?: (method: string, params: any) => void;
  private onExit?: (error: Error) => void;
  private onApproval?: (p: any) => Promise<boolean>;
  private approvals = new AbortController();
  private thread = '';
  private ready: Promise<void>;
  readonly shutdown = () => this.close();

  constructor(
    private key: string,
    name: string,
    cwd: string,
    private signal: AbortSignal,
  ) {
    const cli = codexServerCommand();
    this.process = spawn(cli.executable, cli.args, {
      cwd,
      env: engineEnv(cli.executable),
      windowsHide: true,
      stdio: 'pipe',
    });
    const child = this.process;
    if (child.pid) runningAgents.set(child.pid, name + ' · Codex');
    child.stderr.resume();
    child.once('error', (err) => this.close(err));
    child.once('close', () => this.close(Error('Codex app-server exited.')));
    child.stdin.on('error', (err) => this.close(err));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.dead) return;
      try {
        const msg = JSON.parse(line);
        if (msg.method && msg.id !== undefined) {
          if (msg.method === 'item/commandExecution/requestApproval') {
            const handler = this.onApproval;
            void Promise.resolve(handler?.(msg.params)).then(ok => {
              if (!this.dead) this.send({ id: msg.id, result: { decision: ok && handler === this.onApproval ? 'accept' : 'decline' } });
            }).catch(() => { if (!this.dead) this.send({ id: msg.id, result: { decision: 'decline' } }); });
            return;
          }
          this.send({
            id: msg.id,
            error: { code: -32601, message: 'Interactive requests are unavailable.' },
          });
        } else if (msg.method) this.onEvent?.(msg.method, msg.params);
        else {
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          if (msg.error) pending.reject(Error(msg.error.message));
          else pending.resolve(msg.result);
        }
      } catch (err) {
        this.close(err instanceof Error ? err : Error(String(err)));
      }
    });
    signal.addEventListener('abort', this.shutdown, { once: true });
    this.ready = this.request('initialize', {
      clientInfo: { name: 'captain_ai', version: '1.0' },
    }).then(() => this.send({ method: 'initialized', params: {} }));
  }

  private send(value: unknown) {
    this.process.stdin.write(JSON.stringify(value) + '\n');
  }
  private request(method: string, params: unknown): Promise<any> {
    if (this.dead) return Promise.reject(Error('Codex app-server is closed.'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }
  close(error = Error('Codex session closed.'), cause = this.signal) {
    if (this.dead) return;
    this.dead = true;
    this.approvals.abort();
    clearTimeout(this.timer);
    this.signal.removeEventListener('abort', this.shutdown);
    if (servers.get(this.key) === this) servers.delete(this.key);
    if (this.process.pid) runningAgents.delete(this.process.pid);
    endProcess(this.process, cause);
    this.process.stdin.end();
    for (const req of this.pending.values()) req.reject(error);
    this.pending.clear();
    this.onExit?.(error);
  }
  async compact(threadId: string, cwd: string, meter?: SessionTurn['meter']) {
    this.timer = setTimeout(() => this.close(Error('Codex compaction timed out.')), 30 * 60_000);
    await this.ready;
    const resumed = await this.request('thread/resume', { threadId, cwd, approvalPolicy: 'never', sandbox: 'read-only' });
    if (resumed.thread?.id !== threadId) throw Error('Unexpected Codex thread identity.');
    let compactTurn: string | undefined;
    const finished = new Promise<void>((resolve, reject) => {
      this.onExit = reject;
      this.onEvent = (method, p) => {
        if (p?.threadId !== threadId) return;
        if (method === 'thread/tokenUsage/updated') meter?.(p.tokenUsage?.total?.totalTokens, true);
        if ((method === 'item/completed' && p.item?.type === 'contextCompaction') ||
            method === 'thread/compacted') compactTurn = p.turnId;
        if (method === 'turn/completed') {
          if (p.turn?.status === 'completed' && compactTurn && p.turn.id === compactTurn) resolve();
          else reject(Error(p.turn?.error?.message || 'Codex did not confirm compaction.'));
        }
      };
    });
    await Promise.all([this.request('thread/compact/start', { threadId }), finished]);
  }
  async readResult(threadId: string, turnId: string) {
    this.timer = setTimeout(() => this.close(Error('Session read timed out.')), 10000);
    await this.ready;
    const result = await this.request('thread/read', { threadId, includeTurns: true });
    const turn = result.thread?.turns?.find((t: any) => t.id === turnId);
    if (turn?.status !== 'completed') return undefined;
    return turn.items?.filter((item: any) => item.type === 'agentMessage').at(-1)?.text as
      string | undefined;
  }
  async run(
    agent: Agent,
    cwd: string,
    prompt: string,
    worker: boolean,
    session: SessionTurn,
    files: Attachment[],
    activity: (s: string, tool?: ToolUse) => void,
    usage: (s: string) => void,
  ) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(Error('Codex turn timed out.')), 30 * 60_000);
    try {
      await this.ready;
      const guarded = worker && session.native && session.native !== 'default';
      const permissions = guarded ? { approvalPolicy: 'untrusted', approvalsReviewer: 'user' } :
        { approvalPolicy: 'never' };
      if (!session.id || this.thread !== session.id) {
        const params = {
          cwd,
          model: agent.Model || undefined,
          ...permissions,
          sandbox: worker ? 'workspace-write' : 'read-only',
          ...(session.id ? { threadId: session.id } : {}),
        };
        let result;
        try {
          result = await this.request(session.id ? 'thread/resume' : 'thread/start', params);
        } catch (err) {
          if (session.id && /thread.*not found|no rollout found|unknown thread/i.test(String(err)))
            session.unavailable();
          throw err;
        }
        this.thread = result.thread.id;
        if (!this.thread || (session.id && this.thread !== session.id))
          throw Error('Unexpected Codex thread identity.');
        session.record(this.thread);
      }
      let turn = '',
        reply = '';
      this.approvals = new AbortController();
      const approved = new Set<string>();
      this.onApproval = async p => {
        if (session.native !== 'ask' || !worker || !turn || p?.turnId !== turn ||
            p?.threadId !== this.thread || (p.kind && p.kind !== 'command') ||
            !p.command || !p.cwd || p.networkApprovalContext || !session.approve) return false;
        const detail = 'Allow this Codex command once?\nFolder: ' + p.cwd + '\nCommand: ' + p.command;
        const allow = detail.length <= 16000 && await session.approve(detail, this.approvals.signal);
        if (allow) approved.add(p.itemId);
        return allow;
      };
      const early: { method: string; params: any }[] = [];
      const completed = new Promise<string>((resolve, reject) => {
        this.onExit = reject;
        this.onEvent = (method, p) => {
          if (p?.threadId !== this.thread) return;
          if (!turn) {
            early.push({ method, params: p });
            return;
          }
          if (p.turnId && turn && p.turnId !== turn) return;
          if (method === 'thread/tokenUsage/updated') session.meter?.(p.tokenUsage?.total?.totalTokens, true);
          if (method === 'item/completed' && p.item?.type === 'commandExecution' && approved.delete(p.item.id))
            activity('Approved command outcome: ' + p.item.status + ' · ' + p.item.command);
          if (method === 'item/completed' && p.item?.type === 'commandExecution' &&
              typeof p.item.command === 'string' && typeof p.item.exitCode === 'number' &&
              session.toolResult?.(p.item.command, p.item.exitCode !== 0)) {
            this.close(Error('Paused after repeated command failures.'));
            return;
          }
          if (method === 'thread/tokenUsage/updated' && p.tokenUsage?.modelContextWindow) {
            const count = p.tokenUsage.last?.totalTokens;
            if (Number.isFinite(count))
              usage(
                count.toLocaleString('en-US') +
                  ' / ' +
                  p.tokenUsage.modelContextWindow.toLocaleString('en-US') +
                  ' tokens',
              );
          }
          if (method === 'item/completed' && p.item.type === 'agentMessage') {
            reply = p.item.text;
            if (worker) activity(reply);
          }
          if (method === 'item/started' && worker && p.item.type === 'commandExecution')
            activity('Running ' + p.item.command, toolUse('Shell', String(p.item.command), p.item.id));
          if (method === 'item/completed' && worker && p.item?.type === 'commandExecution')
            activity('', toolResult(p.item.id, p.item.aggregatedOutput,
              typeof p.item.exitCode === 'number' && p.item.exitCode !== 0, p.item.durationMs));
          // What the model was weighing between commands, when the provider summarizes it.
          if (method === 'item/completed' && worker && p.item?.type === 'reasoning') {
            const thought = (p.item.summary ?? []).join('\n\n').trim();
            if (thought) activity('Thinking.', toolUse('Thinking', thought));
          }
          if (method === 'item/completed' && worker && p.item?.type === 'fileChange' && p.item.changes?.length) {
            const changes = p.item.changes as { path: string; kind?: { type?: string }; diff?: string }[];
            const paths = changes.map((c) =>
              (c.kind?.type === 'add' ? 'add ' : c.kind?.type === 'delete' ? 'delete ' : '') + c.path).join('\n');
            activity('Edited ' + changes.length + (changes.length === 1 ? ' file.' : ' files.'), {
              ...toolResult(p.item.id, changes.map((c) => c.diff || '').join('\n'), p.item.status === 'failed'),
              ...toolUse('Edit', paths, p.item.id),
            });
          }
          if (method === 'item/started' && worker && p.item?.type === 'mcpToolCall')
            activity('Using ' + p.item.tool + '.', toolUse(p.item.server + '.' + p.item.tool, p.item.arguments, p.item.id));
          if (method === 'item/started' && worker && p.item?.type === 'webSearch' && typeof p.item.query === 'string')
            activity('Searching the web.', toolUse('Web search', p.item.query));
          if (method === 'turn/completed' && p.turn.id === turn) {
            if (p.turn.status === 'completed' && reply.trim()) resolve(reply);
            else
              reject(
                Error(p.turn.error?.message || 'Codex turn ended without a completed response.'),
              );
          }
        };
      });
      const started = this.request('turn/start', {
        threadId: this.thread,
        cwd,
        model: agent.Model || undefined,
        effort: agent.Effort || undefined,
        ...(worker && { summary: 'auto' }),
        ...permissions,
        input: [
          { type: 'text', text: prompt },
          ...files.filter((f) => f.image).map((f) => ({ type: 'localImage', path: f.path })),
        ],
      }).then((result) => {
        turn = result.turn.id;
        this.activeTurn = turn;
        session.record(this.thread, turn);
        for (const message of early) this.onEvent?.(message.method, message.params);
      });
      const [, answer] = await Promise.all([started, completed]);
      clearTimeout(this.timer);
      if (!session.keepWarm) {
        this.timer = setTimeout(() => this.close(), idleMilliseconds());
        this.timer.unref();
      }
      return answer;
    } catch (err) {
      this.close();
      throw err;
    } finally {
      this.activeTurn = undefined;
      this.approvals.abort();
      this.onApproval = undefined;
      this.onEvent = undefined;
      this.onExit = undefined;
    }
  }
}

export function codexTurn(
  agent: Agent,
  cwd: string,
  prompt: string,
  worker: boolean,
  session: SessionTurn,
  files: Attachment[],
  signal: AbortSignal,
  activity: (s: string, tool?: ToolUse) => void,
  usage: (s: string) => void,
) {
  signal.throwIfAborted();
  let server = servers.get(session.key);
  if (!server) {
    server = new CodexServer(session.key, agent.Name, cwd, signal);
    servers.set(session.key, server);
  }
  const running = server;
  const stop = () => running.close(stoppedByOperator, signal);
  signal.addEventListener('abort', stop, { once: true });
  return running.run(agent, cwd, prompt, worker, session, files, activity, usage)
    .finally(() => signal.removeEventListener('abort', stop));
}

export async function readCodexResult(
  cwd: string,
  thread: string,
  turn: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const server = new CodexServer('recovery/' + turn, 'Recovery', cwd, signal);
  try {
    return await server.readResult(thread, turn);
  } finally {
    server.close();
  }
}

export async function compactCodex(key: string, name: string, cwd: string, thread: string, signal: AbortSignal, meter?: SessionTurn['meter']) {
  releaseSession(key);
  signal.throwIfAborted();
  const server = new CodexServer(key, name, cwd, signal);
  try {
    await server.compact(thread, cwd, meter);
  } finally {
    server.close();
  }
}
