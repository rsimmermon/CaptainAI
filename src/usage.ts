import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { engineEnv, launcher } from './catalog';
import { endProcess, stoppedByOperator } from './processes';

// Plan usage for the title bar. Each service's own program reports it, so CaptainAI never handles
// credentials. Provider output is read field by field and never returned, logged or saved.

type Service = 'Claude' | 'Codex' | 'Antigravity';
export interface Limit {
  kind: 'session' | 'weekly' | 'other';
  label: string;
  short: string;
  /** Names a limit that covers only part of the service, such as one model. */
  scope: string;
  /** Percent used, or null when there is no figure. */
  used: number | null;
  resetsAt: number | null;
  /** The limit is unused and its window starts with the next use. */
  idle: boolean;
}
export interface Reading {
  groups: { name: string; limits: Limit[] }[];
  blocked: boolean;
}
interface Command {
  executable: string;
  args: string[];
}
/** Resolves to undefined when the service answers without limits, and rejects when the check fails. */
type Reader = (cwd: string, signal: AbortSignal) => Promise<Reading | undefined>;

const minute = 60_000;
const week = 7 * 24 * 60;
const names: [Service, string][] = [['Claude', 'Cl'], ['Codex', 'Cx'], ['Antigravity', 'Ag']];
const unavailable: Record<Service, string> = {
  Claude: 'No plan limits reported. Claude may be signed out, use a sign-in without plan limits, or need an update.',
  Codex: 'No limits reported. Codex may be signed out or using an API key.',
  Antigravity: 'No limits reported for this sign-in.',
};

function percent(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  // Only a limit that is really used up may read 100.
  return value >= 100 ? 100 : Math.min(99, Math.max(0, Math.round(value)));
}
function date(value: unknown) {
  const time = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value * 1000 : NaN;
  return Number.isFinite(time) && Number.isFinite(new Date(time).getTime()) ? time : null;
}
function clean(value: unknown) {
  if (typeof value !== 'string' || value.includes('@')) return '';
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40);
}
function length(minutes: number): [string, string] {
  for (const [size, name, short] of [[1440, 'day', 'd'], [60, 'hour', 'h']] as const)
    if (minutes % size === 0) return [minutes / size + '-' + name, minutes / size + short];
  return [minutes + '-minute', minutes + 'm'];
}
function limit(kind: Limit['kind'], name: [string, string], raw: unknown, resetsAt: number | null,
  minutes: number | undefined, now: number, scope = ''): Limit {
  const [label, short] = name;
  return { kind, label: scope ? label + ' · ' + scope : label, short, scope, used: percent(raw), resetsAt,
    idle: raw === 0 && resetsAt !== null && minutes !== undefined &&
      Math.abs(resetsAt - now - minutes * minute) <= 5 * minute };
}
const weekly: [string, string] = ['Weekly', 'wk'];
const fiveHour: [string, string] = ['Session · 5-hour', '5h'];

export function parseClaude(message: any, now = Date.now()): Reading | undefined {
  const rows = message?.usage_report?.rate_limits?.limits;
  if (rows === undefined || rows === null) return;
  if (!Array.isArray(rows)) throw Error('Unexpected reply.');
  const limits = rows.filter((row) => row && typeof row === 'object').map((row) => {
    const scope = clean(row.scope?.model?.display_name) || clean(row.scope?.surface?.display_name);
    const reset = date(row.resets_at);
    if (row.kind === 'session') return limit('session', fiveHour, row.percent, reset, 300, now);
    if (row.kind === 'weekly_all') return limit('weekly', weekly, row.percent, reset, week, now);
    if (row.kind === 'weekly_scoped')
      return limit('weekly', weekly, row.percent, reset, week, now, scope || 'One model');
    return limit('other', ['Other limit', ''], row.percent, reset, undefined, now, scope);
  });
  return limits.length ? { groups: [{ name: '', limits }], blocked: false } : undefined;
}

export function parseCodex(result: any, now = Date.now()): Reading | undefined {
  const all = result?.rateLimitsByLimitId;
  const main = all?.codex ?? result?.rateLimits;
  const limits: Limit[] = [];
  function add(entry: any, scope: string) {
    // The position says nothing about the kind: a weekly limit can arrive as the primary one.
    for (const row of [entry?.primary, entry?.secondary]) {
      if (!row || typeof row !== 'object') continue;
      const minutes = Number.isSafeInteger(row.windowDurationMins) && row.windowDurationMins > 0
        ? row.windowDurationMins as number : undefined;
      const kind = minutes === undefined ? 'other' : minutes < 1440 ? 'session' : minutes === week ? 'weekly' : 'other';
      const [long, short] = minutes === undefined ? ['Other limit', ''] : length(minutes);
      limits.push(limit(kind, kind === 'weekly' ? weekly : [kind === 'session' ? 'Session · ' + long : long, short],
        row.usedPercent, date(row.resetsAt), minutes, now, scope));
    }
  }
  add(main, '');
  if (all && typeof all === 'object')
    for (const [id, entry] of Object.entries<any>(all))
      if (id !== 'codex' && entry !== main) add(entry, clean(entry?.limitName) || 'Separate limit');
  if (!limits.length) return;
  return { groups: [{ name: '', limits }], blocked: result.ordinaryUsageAllowed === false ||
    (main?.rateLimitReachedType ?? null) !== null || main?.spendControlReached === true };
}

export function parseAntigravity(reply: any, now = Date.now()): Reading | undefined {
  const rows = reply?.command?.data?.groups;
  if (rows === undefined || rows === null) return;
  if (!Array.isArray(rows)) throw Error('Unexpected reply.');
  const groups = rows.map((group) => ({
    name: clean(group?.name),
    limits: (Array.isArray(group?.buckets) ? group.buckets : [])
      .filter((row: any) => row && typeof row === 'object' && row.disabled !== true)
      .map((row: any) => {
        const window = String(row.window ?? ''), id = String(row.id ?? '');
        const matches = (pattern: RegExp) => pattern.test(window) || pattern.test(id);
        const left = row.remaining_fraction;
        const used = typeof left === 'number' ? (1 - left) * 100 : undefined;
        const reset = date(row.reset_time);
        if (window === 'weekly' || id.endsWith('-weekly')) return limit('weekly', weekly, used, reset, week, now);
        // The name of a shorter window has not been seen yet, so claim five hours only when it says so.
        if (matches(/(^|[^0-9])5[ _-]?h|five/i)) return limit('session', fiveHour, used, reset, 300, now);
        if (matches(/hour|session/i)) return limit('session', ['Session', 'ses'], used, reset, undefined, now);
        return limit('other', [clean(row.window) || 'Other limit', ''], used, reset, undefined, now);
      }) as Limit[],
  })).filter((group) => group.limits.length);
  return groups.length ? { groups, blocked: false } : undefined;
}

interface Talk {
  cwd: string;
  signal: AbortSignal;
  timeout: number;
  first?: unknown;
  /** Return a result to finish, or null to keep waiting. */
  line?: (message: any, send: (value: unknown) => void) => { reading?: Reading } | null;
  /** Read everything the program printed, once it exits normally. */
  exit?: (output: string) => { reading?: Reading };
}
const withDescendants = AbortSignal.abort(stoppedByOperator);

function ask(command: Command, args: string[], talk: Talk): Promise<Reading | undefined> {
  return new Promise((resolve, reject) => {
    if (talk.signal.aborted) return reject(Error('The host is closing.'));
    const child = spawn(command.executable, [...command.args, ...args], {
      cwd: talk.cwd, env: engineEnv(command.executable), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '', pending = '', size = 0, settled = false;
    const end = () => endProcess(child, withDescendants);
    const limitTimer = setTimeout(() => fail(Error('The check took too long.')), talk.timeout);
    let grace: NodeJS.Timeout | undefined;
    function settle() {
      settled = true;
      clearTimeout(limitTimer);
    }
    function fail(error: Error) {
      if (settled) return;
      settle();
      end();
      reject(error);
    }
    function done(reading?: Reading) {
      if (settled) return;
      settle();
      // Closing its input lets the program finish by itself. One that stays is ended.
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) grace = setTimeout(end, 2000);
      resolve(reading);
    }
    function closing() {
      clearTimeout(grace);
      if (settled) end();
      else fail(Error('The host is closing.'));
    }
    const send = (value: unknown) => child.stdin.write(JSON.stringify(value) + '\n');
    talk.signal.addEventListener('abort', closing, { once: true });
    const released = () => {
      clearTimeout(grace);
      talk.signal.removeEventListener('abort', closing);
    };
    child.once('exit', released);
    child.once('error', (error) => { released(); fail(error); });
    child.stdin.on('error', fail);
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (settled) return;
      size += text.length;
      if (size > 1_048_576) return fail(Error('The reply was too long.'));
      if (!talk.line) { output += text; return; }
      const lines = (pending + text).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (settled) return;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        try {
          const result = talk.line(message, send);
          if (result) done(result.reading);
        } catch (error) { fail(error as Error); }
      }
    });
    child.once('close', (code) => {
      if (settled) return;
      try {
        if (code !== 0 || !talk.exit) throw Error('The program ended without a reply.');
        done(talk.exit(output).reading);
      } catch (error) { fail(error as Error); }
    });
    if (talk.first) send(talk.first);
    else child.stdin.end();
  });
}

export const readClaude = (command: Command, cwd: string, signal: AbortSignal, timeout = 20_000) =>
  // The last two arguments keep this check from running the operator's hooks or saving a transcript.
  ask(command, ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--tools', '', '--input-format', 'stream-json', '--safe-mode', '--no-session-persistence'], {
    cwd, signal, timeout,
    first: { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '/usage' }] } },
    line(message) {
      if (message?.type === 'result') return {};
      if (message?.type !== 'assistant') return null;
      // Claude Code answers /usage itself. Anything else is a model spending the operator's allowance.
      if (message.message?.model !== '<synthetic>') throw Error('A model answered the usage check.');
      return message.usage_report ? { reading: parseClaude(message) } : null;
    },
  });

export const readCodex = (command: Command, cwd: string, signal: AbortSignal, timeout = 15_000) =>
  ask(command, ['app-server'], {
    cwd, signal, timeout,
    first: { id: 1, method: 'initialize', params: { clientInfo: { name: 'captain_ai', version: '1.0' } } },
    line(message, send) {
      if (message?.id === 1 && !message.method) {
        if (message.error) throw Error('Codex did not start.');
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/rateLimits/read', params: { excludeResetCreditDetails: true } });
      } else if (message?.id === 2 && !message.method)
        return { reading: message.error ? undefined : parseCodex(message.result) };
      return null;
    },
  });

export const readAntigravity = (command: Command, cwd: string, signal: AbortSignal, timeout = 20_000) =>
  ask(command, ['usage', '--json'], {
    cwd, signal, timeout, exit: (output) => ({ reading: parseAntigravity(JSON.parse(output)) }),
  });

function reader(engine: Service, read: typeof readClaude): Reader {
  return async (cwd, signal) => {
    const command = launcher(engine);
    if (!command) throw Error(engine + ' is not installed.');
    return read(command, cwd, signal);
  };
}
// Tests replace these, so that they never reach a real service.
export const providers = {
  installed: (engine: Service) => Boolean(launcher(engine)),
  readers: {
    Claude: reader('Claude', readClaude),
    Codex: reader('Codex', readCodex),
    Antigravity: reader('Antigravity', readAntigravity),
  } as Record<Service, Reader>,
};

interface Entry {
  state: 'checking' | 'ok' | 'unavailable' | 'failed';
  running: boolean;
  finished?: number;
  checkedAt: number | null;
  reading?: Reading;
  installed?: boolean;
  lookedAt?: number;
}

/** One shared result per service. Nothing runs unless a page asks, so there is no timer here. */
export class Usage {
  private entries = new Map<Service, Entry>(
    names.map(([engine]) => [engine, { state: 'checking', running: false, checkedAt: null }]));
  private abort = new AbortController();

  constructor(private cwd: string, private now = Date.now) {}

  /** Returns what is known now, after starting any check that is due. */
  view(refresh = false) {
    const now = this.now();
    const installed = names.filter(([engine]) => this.installed(engine, now));
    for (const [engine] of installed) {
      const entry = this.entries.get(engine)!;
      const wait = refresh ? 1 : entry.state === 'ok' ? 10 : 30;
      if (!entry.running && (entry.finished === undefined || now < entry.finished || now - entry.finished >= wait * minute))
        void this.check(engine, entry);
    }
    return {
      now,
      checking: installed.some(([engine]) => this.entries.get(engine)!.running),
      services: installed.map(([engine, short]) => this.service(engine, short, now)),
    };
  }
  close() {
    this.abort.abort();
  }

  private installed(engine: Service, now: number) {
    const entry = this.entries.get(engine)!;
    if (entry.lookedAt === undefined || now - entry.lookedAt >= minute) {
      entry.lookedAt = now;
      entry.installed = providers.installed(engine);
    }
    return entry.installed;
  }
  private async check(engine: Service, entry: Entry) {
    entry.running = true;
    try {
      mkdirSync(this.cwd, { recursive: true });
      entry.reading = await providers.readers[engine](this.cwd, this.abort.signal);
      entry.state = entry.reading ? 'ok' : 'unavailable';
      entry.checkedAt = entry.reading ? this.now() : null;
    } catch {
      // The reason could hold provider text, so only the outcome is kept.
      entry.state = 'failed';
    }
    entry.finished = this.now();
    entry.running = false;
  }
  private service(engine: Service, short: string, now: number) {
    const { state, checkedAt, reading } = this.entries.get(engine)!;
    const stale = checkedAt !== null && now - checkedAt > 25 * minute;
    const passed = (row: Limit) => row.resetsAt !== null && row.resetsAt <= now;
    const groups = !reading || (state === 'failed' && stale) ? [] : reading.groups;
    return {
      id: engine.toLowerCase(), name: engine, short, state, checkedAt, stale,
      blocked: Boolean(reading?.blocked) && !groups.some((group) => group.limits.some(passed)),
      message: state === 'failed' ? "The last check didn't finish." : state === 'unavailable' ? unavailable[engine] : '',
      groups: groups.map((group) => ({
        name: group.name,
        limits: group.limits.map((row) => ({
          kind: row.kind, label: row.label, short: row.short, scope: row.scope,
          // After a reset the old figure is wrong, and the new one is not known yet.
          used: passed(row) ? null : row.used, resetsAt: row.resetsAt, idle: row.idle,
        })),
      })),
    };
  }
}
