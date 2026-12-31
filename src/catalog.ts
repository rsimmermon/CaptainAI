import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Engine = 'Codex' | 'Claude' | 'Antigravity';
interface Launcher {
  executable: string;
  args: string[];
}
interface Model {
  id: string;
  label: string;
}
const windows = process.platform === 'win32';

function folders() {
  return [
    ...new Set(
      [
        ...(process.env.PATH || '').split(delimiter),
        join(homedir(), '.local', 'bin'),
        join(homedir(), '.bun', 'bin'),
        // The Antigravity installer's folder on Windows. Elsewhere it uses ~/.local/bin.
        ...(windows ? [join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin')] : []),
        ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
      ]
        .map((v) => v.replace(/^"|"$/g, ''))
        .filter(isAbsolute),
    ),
  ];
}
export function localExecutable(name: string, root = process.cwd()): string | undefined {
  const paths =
    isAbsolute(name) || /[\\/]/.test(name)
      ? [resolve(root, name)]
      : folders().map((dir) => join(dir, name));
  for (const path of paths) {
    const file = windows && !extname(path) ? path + '.exe' : path;
    if (windows && !/\.(exe|com)$/i.test(file)) continue;
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      continue;
    }
  }
}
function nvmRoot() {
  return process.env.NVM_DIR && isAbsolute(process.env.NVM_DIR)
    ? resolve(process.env.NVM_DIR)
    : join(homedir(), '.nvm');
}

function nvmExecutable(name: string) {
  const root = nvmRoot();
  const versions = join(root, 'versions', 'node');
  let installed: string[];
  try {
    installed = readdirSync(versions)
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  } catch {
    return;
  }
  // Prefer a numeric default (including major or minor pins), then newest first.
  try {
    const pin = readFileSync(join(root, 'alias', 'default'), 'utf8').trim().replace(/^v/, '');
    const matches = (v: string) => (v + '.').startsWith('v' + pin + '.');
    installed.sort((a, b) => Number(matches(b)) - Number(matches(a)));
  } catch {
    // The default alias is optional.
  }
  for (const version of installed) {
    const bin = join(versions, version, 'bin');
    const cli = localExecutable(join(bin, name));
    if (cli && localExecutable(join(bin, 'node'))) return cli;
  }
}

// npm launchers use /usr/bin/env node. Keep the runtime local to this child.
export function engineEnv(executable: string) {
  const bin = dirname(executable);
  const nvmBin = !windows && dirname(dirname(bin)) === join(nvmRoot(), 'versions', 'node') ? [bin] : [];
  return { ...process.env, PATH: [...new Set([...nvmBin, ...folders()])].join(delimiter) };
}

export function launcher(engine: Engine): Launcher | undefined {
  const name = engine === 'Antigravity' ? 'agy' : engine.toLowerCase();
  const binary = localExecutable(name) ?? (windows ? undefined : nvmExecutable(name));
  if (binary) return { executable: binary, args: [] };
  // Antigravity ships as a native program, with no npm package to fall back on.
  if (windows && engine !== 'Antigravity') {
    const node = localExecutable('node');
    if (!node) return;
    const entry =
      engine === 'Claude' ? '@anthropic-ai/claude-code/cli.js' : '@openai/codex/bin/codex.js';
    for (const dir of folders()) {
      const script = join(dir, 'node_modules', entry);
      if (existsSync(script)) return { executable: node, args: [script] };
    }
  }
}
export function codexServerCommand() {
  const cli = launcher('Codex');
  if (!cli) throw Error('Codex is unavailable on this machine.');
  return { executable: cli.executable, args: [...cli.args, 'app-server'] };
}
function models(rows: unknown, idKey: string, labelKey: string): Model[] {
  if (!Array.isArray(rows)) return [];
  const result = new Map<string, Model>();
  for (const m of rows) {
    const id = m?.[idKey];
    if (
      m?.hidden ||
      (m?.visibility && m.visibility !== 'list') ||
      typeof id !== 'string' ||
      !id.trim() ||
      result.has(id)
    )
      continue;
    result.set(id, { id, label: typeof m[labelKey] === 'string' ? m[labelKey] : id });
  }
  return [...result.values()];
}
function localCatalog(engine: Engine): Model[] {
  try {
    if (engine === 'Codex') {
      const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json');
      return models(JSON.parse(readFileSync(file, 'utf8')).models, 'slug', 'display_name');
    }
    const file = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
    const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const ids = [
      config.model,
      ...[
        'ANTHROPIC_MODEL',
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      ].map((k) => process.env[k] || config.env?.[k]),
    ];
    return models(
      ids.map((id) => ({ id })),
      'id',
      'id',
    );
  } catch {
    return [];
  }
}
function antigravityModels(cmd: Launcher): Promise<Model[]> {
  return new Promise((resolveModels) => {
    execFile(cmd.executable, [...cmd.args, 'models'],
      { cwd: homedir(), env: engineEnv(cmd.executable), windowsHide: true, timeout: 10000 },
      (error, stdout) => resolveModels(error ? [] : models(
        // Each model is one line: its ID, a tab, then its name.
        stdout.split(/\r?\n/).filter((line) => line.includes('\t')).map((line) => {
          const [id, label] = line.split('\t');
          return { id: id.trim(), label: label.trim() };
        }), 'id', 'label')));
  });
}
function probe(engine: Engine, cmd: Launcher): Promise<Model[] | undefined> {
  return new Promise((resolveProbe) => {
    const codex = engine === 'Codex';
    const args = codex
      ? ['app-server']
      : [
          '-p',
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--verbose',
          '--tools',
          '',
        ];
    const child = spawn(cmd.executable, [...cmd.args, ...args], {
      cwd: homedir(),
      env: engineEnv(cmd.executable),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const lines = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(), 6000);
    let ended = false;
    const found: Model[] = [];
    function finish(result?: Model[]) {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.kill();
      resolveProbe(result);
    }
    function send(request: unknown) {
      child.stdin.write(JSON.stringify(request) + '\n');
    }
    child.on('error', () => finish());
    child.on('exit', () => finish());
    child.stdin.on('error', () => finish());
    lines.on('line', (line) => {
      if (ended) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!codex && msg.type === 'control_response' && msg.response?.request_id === 'catalog') {
        const rows = msg.response.response?.models;
        finish(Array.isArray(rows) ? models(rows, 'value', 'displayName') : undefined);
      } else if (codex && msg.id === 1 && msg.result) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'model/list', params: { includeHidden: false } });
      } else if (codex && msg.id === 2 && Array.isArray(msg.result?.data)) {
        found.push(...models(msg.result.data, 'model', 'displayName'));
        if (msg.result.nextCursor)
          send({
            id: 2,
            method: 'model/list',
            params: { cursor: msg.result.nextCursor, includeHidden: false },
          });
        else finish(found);
      } else if (msg.error) finish();
    });
    if (codex)
      send({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'captain_ai', version: '1.0' } },
      });
    else
      send({ type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } });
  });
}
export async function discoverEngines() {
  const results = await Promise.all(
    (['Codex', 'Claude', 'Antigravity'] as const).map(async (engine) => {
      const cmd = launcher(engine);
      if (!cmd) return;
      if (engine === 'Antigravity') return { engine, models: await antigravityModels(cmd) };
      const live = await probe(engine, cmd).catch(() => undefined);
      return { engine, models: live ?? localCatalog(engine) };
    }),
  );
  return results.filter((r) => r !== undefined);
}
