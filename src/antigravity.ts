import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { engineEnv } from './catalog';
import { runningAgents } from './codex-server';
import { endProcess } from './processes';
import { toolResult, toolUse, type SessionTurn, type ToolUse } from './sessions';
import type { Attachment } from './attachments';

interface Callbacks {
  usage: (value: string) => void;
  activity: (message: string, tool?: ToolUse) => void;
}

// Headless Antigravity writes files without asking, including in plan mode.
// Deny rules are what keep a read-only or declining turn from changing anything.
const denyChanges = JSON.stringify({
  permissions: { deny: ['write_file(*)', 'command(*)', 'mcp(*)'] },
});

export function antigravityArgs(
  settings: { Model: string; Effort: string },
  worker: boolean,
  native: SessionTurn['native'] = 'default',
  files: Attachment[] = [],
) {
  if (worker && (native === 'ask' || native === 'files'))
    throw Error('Antigravity cannot send approval requests to Needs You. Use provider defaults or decline requests.');
  const args = ['--input-format=stream-json', '--output-format=stream-json', '--no-server'];
  args.push(worker && native === 'default' ? '--mode=accept-edits' : '--settings=' + denyChanges);
  for (const directory of new Set(files.map((f) => dirname(f.path)))) args.push('--add-dir=' + directory);
  if (settings.Model) args.push('--model=' + settings.Model);
  // A listed model either names its effort or takes none (the Orchestrator models),
  // and Antigravity rejects --effort for both. It applies to the CLI's default model.
  else if (settings.Effort) args.push('--effort=' + settings.Effort);
  return args;
}

export function antigravityLaunchArgs(args: string[], id?: string) {
  return id ? [...args, '--conversation=' + id] : args;
}

// A refused command can end the turn with no reply, so say so up front.
function guidance(worker: boolean, native: SessionTurn['native']) {
  return worker && native === 'default'
    ? 'Shell commands are refused unless the operator has allowed them in Antigravity settings, and a refused command can end your turn without a report. Read, search and edit with your file tools, and report any command you could not run.'
    : 'This turn is read-only. Do not run commands or change files.';
}

export function antigravityTurn(
  name: string,
  executable: string,
  args: string[],
  cwd: string,
  prompt: string,
  worker: boolean,
  session: SessionTurn | undefined,
  signal: AbortSignal,
  callbacks: Callbacks,
) {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, antigravityLaunchArgs(args, session?.id), {
      cwd,
      env: engineEnv(executable),
      windowsHide: true,
      stdio: 'pipe',
      shell: false,
    });
    const pid = child.pid;
    if (pid !== undefined) runningAgents.set(pid, name + ' · Antigravity');
    let conversation = '',
      stderr = '',
      failure = '',
      result: { status?: string; response?: string; error?: string; denied_actions?: { display_name?: string; action?: string }[] } | undefined;
    const replies = new Map<number, string>();
    const tools = new Map<number, string>();
    const timeout = setTimeout(() => stop('Antigravity turn timed out.'), 30 * 60_000);
    function stop(reason: string) {
      failure ||= reason;
      child.kill();
    }
    const abort = () => {
      failure ||= 'Antigravity turn was stopped.';
      endProcess(child, signal);
    };
    signal.addEventListener('abort', abort, { once: true });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', (error) => {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      reject(error);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (failure) return;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (!ev || typeof ev !== 'object') {
        stop('Antigravity sent malformed output.');
        return;
      }
      if (ev.event === 'init') {
        conversation = String(ev.conversation_id || '');
        if (session?.id && session.id !== conversation) stop('Antigravity returned an unexpected conversation.');
        else if (conversation) session?.record(conversation);
      } else if (ev.event === 'step_update') {
        const step = ev.step_update ?? {};
        const done = step.state === 'DONE' || step.state === 'ERROR';
        const usage = step.usage;
        if (usage)
          callbacks.usage(((usage.total_tokens || 0) + (usage.cache_read_tokens || 0)).toLocaleString('en-US') + ' tokens');
        if (step.step_type === 'agent_response') {
          const text = (replies.get(step.step_index) ?? '') + (step.text_delta ?? '');
          replies.set(step.step_index, text);
          if (done && worker && text.trim()) callbacks.activity(text.trim());
        } else if (step.step_type === 'tool') {
          const id = conversation + ':' + step.step_index;
          const info = step.tool_info ?? {};
          const tool = String(step.tool_name || info.name || 'tool');
          if (!tools.has(step.step_index)) {
            const input = info.parameters ?? {};
            tools.set(step.step_index, tool + ' ' + JSON.stringify(input));
            if (worker)
              callbacks.activity('Using ' + tool + '.',
                toolUse(tool, { ...input, command: input.CommandLine, path: input.Path }, id));
          }
          if (done) {
            const failed = step.state === 'ERROR';
            if (worker)
              callbacks.activity('', toolResult(id, failed ? info.error?.message : info.output, failed,
                typeof step.duration_seconds === 'number' ? Math.round(step.duration_seconds * 1000) : undefined));
            if (session?.toolResult?.(tools.get(step.step_index)!, failed)) stop('Paused after repeated tool failures.');
          }
        }
      } else if (ev.event === 'result') {
        result = ev.result;
        // The result totals the whole conversation, so the host records the increase.
        const usage = ev.result?.usage;
        if (usage?.total_tokens) session?.meter?.(usage.total_tokens + (usage.cache_read_tokens || 0), true);
      }
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      if (pid !== undefined) runningAgents.delete(pid);
      const error = failure || result?.error || '';
      if (session?.id && /conversation .* not found/i.test(error + stderr)) session.unavailable();
      const reply = String(result?.response ?? '').trim();
      const actions = Array.isArray(result?.denied_actions) ? result.denied_actions : [];
      const denied = [...new Set(actions.map((d) => d?.display_name || d?.action))].join(', ');
      if (error || code !== 0 || (result && result.status !== 'SUCCESS'))
        reject(Error(error || stderr.trim() || 'Antigravity exited with code ' + code));
      else if (!result) reject(Error(stderr.trim() || 'Antigravity exited before returning a result.'));
      else if (!reply && denied)
        reject(Error('Antigravity was refused permission (' + denied + ') and returned no reply. To allow a command, add a rule such as command(git) to permissions.allow in ~/.gemini/antigravity-cli/settings.json on the host.'));
      else if (!reply) reject(Error('Antigravity returned no final response.'));
      else resolve(reply);
    });
    child.stdin.on('error', () => {});
    // Sent on stdin: an office snapshot can exceed the Windows command-line limit.
    child.stdin.end(JSON.stringify({
      event: 'user',
      message: { role: 'user', content: guidance(worker, session?.native ?? 'default') + '\n\n' + prompt },
    }) + '\n');
  });
}
