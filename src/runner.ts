import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { Agent } from './office';
import type { Attachment } from './attachments';
import { launcher, localExecutable, codexServerCommand, engineEnv } from './catalog';
import { codexContext } from './context';

import { claudeTurn, claudeLaunchArgs } from './claude-session';
import { endProcess } from './processes';
import { antigravityArgs, antigravityLaunchArgs, antigravityTurn } from './antigravity';
import { toolUse, type SessionTurn, type ToolUse } from './sessions';
import { compactCodex, codexTurn, runningAgents } from './codex-server';
export { runningAgents } from './codex-server';

export type Runner = (
  agent: Agent,
  root: string,
  prompt: string,
  worker: boolean,
  usage: (value: string) => void,
  signal: AbortSignal,
  activity: (message: string, tool?: ToolUse) => void,
  files?: Attachment[],
  session?: SessionTurn,
) => Promise<string>;

type LaunchSettings = Pick<Agent, 'Engine' | 'Model' | 'Effort' | 'Command' | 'Args'>;

export function commandFor(
  a: LaunchSettings,
  root: string,
  prompt: string,
  worker: boolean,
  files: Attachment[] = [],
  sessionMode = false,
  native: SessionTurn['native'] = 'default',
) {
  if (sessionMode && a.Engine === 'Codex') return codexServerCommand();
  let executable: string, args: string[];
  if (a.Engine === 'Claude') {
    executable = 'claude';
    args = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      worker && native === 'default' ? 'auto' : worker ? 'manual' : 'dontAsk',
    ];
    if (!worker) args.push('--strict-mcp-config', '--tools', files.some((f) => !f.image) ? 'Read' : '');
    const directories = new Set(files.filter((f) => !f.image).map((f) => dirname(f.path)));
    if (worker && native === 'files' && directories.size)
      throw Error('Restricted file tools cannot extend the writable workspace for a file attachment.');
    for (const directory of directories) args.push('--add-dir', directory);
    if (files.some((f) => f.image)) args.push('--input-format', 'stream-json');
    if (a.Model) args.push('--model', a.Model);
    if (a.Effort) args.push('--effort', a.Effort);
    if (sessionMode && !args.includes('--input-format')) args.push('--input-format', 'stream-json');
    if (worker) {
      args.push('--permission-prompts', 'host', '--permission-prompt-tool', 'stdio');
      if (native !== 'default') {
        args.push('--settings', JSON.stringify({ permissions: { ask: ['Bash', 'Edit', 'Write'] } }));
        if (native === 'files') args.push('--restricted', '--strict-mcp-config', '--safe-mode',
          '--tools', 'Read,Glob,Grep,Edit,Write');
      }
    }
  } else if (a.Engine === 'Antigravity') {
    executable = 'agy';
    args = antigravityArgs(a, worker, native, files);
  } else if (a.Engine === 'Codex') {
    executable = 'codex';
    args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      worker ? 'workspace-write' : 'read-only',
    ];
    if (a.Model) args.push('--model', a.Model);
    if (a.Effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(a.Effort));
    for (const file of files) if (file.image) args.push('--image', file.path);
    args.push('-');
  } else {
    const fields: Record<string, string> = { model: a.Model, effort: a.Effort, root, prompt };
    executable = a.Command;
    args = a.Args.map((v) =>
      v.replace(/\{(model|effort|root|prompt)\}/g, (_, k: string) => fields[k]),
    );
  }
  if (a.Engine === 'Custom') executable = localExecutable(executable, root) ?? executable;
  else {
    const cmd = launcher(a.Engine);
    if (cmd) return { executable: cmd.executable, args: [...cmd.args, ...args] };
  }
  return { executable, args };
}

export function launchPreview(agent: LaunchSettings, cwd: string, worker: boolean, sessionID?: string, native?: SessionTurn['native']) {
  const cmd = commandFor(agent, cwd, '{prompt}', worker, [], true, native);
  const args = agent.Engine === 'Claude' ? claudeLaunchArgs(cmd.args, sessionID)
    : agent.Engine === 'Antigravity' ? antigravityLaunchArgs(cmd.args, sessionID) : cmd.args;
  const windows = process.platform === 'win32';
  function quote(value: string) {
    if (/^[a-zA-Z0-9_./:\\=-]+$/.test(value)) return value;
    return "'" + value.replaceAll("'", windows ? "''" : "'\\''") + "'";
  }
  const executable = quote(cmd.executable);
  return (windows && executable.startsWith("'") ? '& ' : '') + [executable, ...args.map(quote)].join(' ');
}

// Claude's own advice is to run /login, which only works inside its terminal app.
export function signInError(error: unknown, cli = launcher('Claude'), platform = process.platform) {
  if (!(error instanceof Error) || !/not logged in\b|please run \/login/i.test(error.message)) return error;
  const words = cli ? [cli.executable, ...cli.args] : ['claude'];
  const command = (platform === 'win32' ? '& ' : '') + words.map((word) => '"' + word + '"').join(' ');
  return Error('Claude Code is not signed in on the office host. In a terminal on that computer, run ' +
    command + ' auth login and then send your message again. Typing /login here does not sign in.');
}

export const runAgent: Runner = (agent, ...rest) =>
  runTurn(agent, ...rest).catch((error) => {
    throw agent.Engine === 'Claude' ? signInError(error) : error;
  });

const runTurn: Runner = (
  agent,
  root,
  prompt,
  worker,
  onUsage,
  signal,
  activity,
  files = [],
  session,
) =>
  new Promise((resolve, reject) => {
    if (files.length)
      prompt +=
        '\n\nAttachments:\n' +
        files.map((f) => JSON.stringify(f.name) + ' at ' + JSON.stringify(f.path)).join('\n');
    if (agent.Engine === 'Codex' && session) {
      resolve(codexTurn(agent, root, prompt, worker, session, files, signal, activity, onUsage));
      return;
    }
    const { executable, args } = commandFor(agent, root, prompt, worker, files, Boolean(session), session?.native);

    if (agent.Engine === 'Antigravity') {
      resolve(
        antigravityTurn(agent.Name, executable, args, root, prompt, worker, session, signal, {
          usage: onUsage,
          activity,
        }),
      );
      return;
    }

    const images = files.filter((f) => f.image);
    const input =
      agent.Engine === 'Claude' && (images.length || session)
        ? JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                ...images.map((f) => ({
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: f.image,
                    data: readFileSync(f.path).toString('base64'),
                  },
                })),
              ],
            },
          }) + '\n'
        : prompt;
    if (agent.Engine === 'Claude' && session) {
      resolve(
        claudeTurn(agent.Name, executable, args, root, session, input, worker, signal, {
          usage: onUsage,
          activity,
        }),
      );
      return;
    }
    signal.throwIfAborted();
    const child = spawn(executable, args, {
      cwd: root,
      env: agent.Engine === 'Custom' ? process.env : engineEnv(executable),
      windowsHide: true,
      stdio: 'pipe',
      shell: false,
    });
    let failure = '';
    const abort = () => {
      failure ||= 'The turn was stopped.';
      endProcess(child, signal);
    };
    signal.addEventListener('abort', abort, { once: true });
    const pid = child.pid;
    if (pid !== undefined) {
      runningAgents.set(pid, agent.Name + ' · ' + agent.Engine);
      child.once('exit', () => runningAgents.delete(pid));
    }
    const timeout = setTimeout(() => child.kill(), 30 * 60_000);
    let thread = '';
    const started = new Date();
    const sample = () => {
      if (thread) {
        const value = codexContext(thread, started);
        if (value) onUsage(value);
      }
    };
    const monitor = agent.Engine === 'Codex' ? setInterval(sample, 2000) : undefined;
    let reply = '',
      raw = '',
      stderr = '',
      tokens = 0,
      model = '';
    const lines = createInterface({ input: child.stdout });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      signal.removeEventListener('abort', abort);
      clearInterval(monitor);
      clearTimeout(timeout);
      reject(err);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    lines.on('line', (line) => {
      if (agent.Engine === 'Custom') {
        raw += line + '\n';
        if (raw.length > 8_000_000) {
          failure = 'CLI response exceeded 8 MB.';
          child.kill();
        }
        return;
      }
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (agent.Engine === 'Claude') {
        const msg = ev.message;
        if (worker && ev.type === 'assistant' && Array.isArray(msg?.content)) {
          for (const part of msg.content) {
            if (part.type === 'text' && part.text) activity(String(part.text));
            if (part.type === 'tool_use') activity('Using ' + String(part.name) + '.', toolUse(part.name, part.input));
          }
        }
        if (ev.type === 'assistant' && msg?.usage) {
          const u = msg.usage;
          tokens =
            (u.input_tokens || 0) +
            (u.cache_creation_input_tokens || 0) +
            (u.cache_read_input_tokens || 0) +
            (u.output_tokens || 0);
          model = msg.model;
          onUsage(tokens.toLocaleString('en-US') + ' tokens');
        }
        if (ev.type === 'result') {
          reply = String(ev.result || '');
          if (ev.is_error) failure = reply || 'Claude reported an error.';
          const limit = ev.modelUsage?.[model]?.contextWindow;
          if (limit && tokens)
            onUsage(
              tokens.toLocaleString('en-US') +
                ' / ' +
                Number(limit).toLocaleString('en-US') +
                ' tokens',
            );
        }
      } else {
        if (ev.type === 'thread.started') thread = String(ev.thread_id || '');
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
          reply = String(ev.item.text || '');
          if (worker && reply) activity(reply);
        }
        if (worker && ev.type === 'item.started' && ev.item?.type === 'command_execution')
          activity('Running ' + String(ev.item.command), toolUse('Shell', String(ev.item.command)));
        if (ev.type === 'error' || ev.type === 'turn.failed')
          failure = String(ev.error?.message || ev.message || 'Codex reported an error.');
        const info = ev.info || ev.payload?.info;
        if (info?.last_token_usage && info.model_context_window)
          onUsage(
            info.last_token_usage.total_tokens + ' / ' + info.model_context_window + ' tokens',
          );
      }
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      clearInterval(monitor);
      sample();
      if (code !== 0 || failure) {
        reject(Error(failure || stderr.trim() || 'CLI exited with code ' + code));
        return;
      }
      if (agent.Engine === 'Custom') {
        reply = raw.trim();
        try {
          const envelope = JSON.parse(raw);
          if (typeof envelope.output === 'string') {
            reply = envelope.output;
            if (typeof envelope.context === 'string') onUsage(envelope.context);
          }
        } catch {
          /* Text output is supported. */
        }
      }
      if (reply.trim()) resolve(reply);
      else reject(Error('CLI returned no final message.'));
    });
  });

export async function compactSession(agent: Agent, cwd: string, key: string, id: string, focus: string, signal: AbortSignal, meter?: SessionTurn['meter']) {
  if (agent.Engine === 'Codex') return compactCodex(key, agent.Name, cwd, id, signal, meter);
  if (agent.Engine !== 'Claude') throw Error('This adapter has no persistent session to compact.');
  const { executable, args } = commandFor(agent, cwd, '', false, [], true);
  const input = JSON.stringify({ type: 'user', message: { role: 'user', content: '/compact ' + focus } }) + '\n';
  await claudeTurn(agent.Name, executable, args, cwd, {
    key, id, keepWarm: false, meter, record() {}, unavailable() {},
  }, input, false, signal, { compact: true, usage() {}, activity() {} });
}
