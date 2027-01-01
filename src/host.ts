import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTLS } from 'node:https';
import { createReadStream, readFileSync, statSync, mkdirSync, writeFileSync, unlinkSync, renameSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { discoverEngines } from './catalog';
import { outputPath } from './outputs';
import { Offices } from './office';
import { launchPreview, type Runner } from './runner';
import { fingerprint } from './sessions';
import { pullRequests } from './pull-requests';
import { Usage } from './usage';

const web = resolve(__dirname, '../web');
const files: Record<string, string> = {
  'agent-portraits.png': 'image/png',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'index.html': 'text/html',
  'style.css': 'text/css',
  'theme.js': 'text/javascript',
  'question-card.js': 'text/javascript',
  'automations.js': 'text/javascript',
  'pager.js': 'text/javascript',
  'usage.js': 'text/javascript',
  'app.js': 'text/javascript',
  'markdown.js': 'text/javascript',
  'katex.min.js': 'text/javascript',
  'chat.css': 'text/css',
  'dark.css': 'text/css',
  'favicon-32.png': 'image/png',
  'manifest.webmanifest': 'application/manifest+json',
};
const secret = () => randomBytes(32).toString('hex');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
async function body(req: IncomingMessage, limit = 1_048_576) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error('Request too large.');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
export interface HostOptions {
  dir: string;
  root: string;
  address?: string;
  port?: number;
  cert?: string;
  key?: string;
}
export async function startHost(options: HostOptions, runner?: Runner) {
  const address = options.address || '127.0.0.1',
    tls = Boolean(options.cert && options.key);
  if (!tls && !['127.0.0.1', '::1', 'localhost'].includes(address))
    throw Error('Set CAPTAIN_CERT and CAPTAIN_KEY for remote HTTPS access.');
  const admin = secret(),
    devices = new Set<string>(),
    keys = new Map<string, number>();
  // Paired devices outlive the host process. Only token hashes reach the disk.
  const deviceFile = join(options.dir, 'devices.json');
  function saveDevices() {
    writeFileSync(deviceFile + '.tmp', JSON.stringify([...devices]), { mode: 0o600 });
    renameSync(deviceFile + '.tmp', deviceFile);
  }
  let offices: Offices;
  let catalog: ReturnType<typeof discoverEngines> | undefined;
  let refreshed = 0;
  const usage = new Usage(join(options.dir, 'usage'));
  function getCatalog() {
    if (!catalog || Date.now() - refreshed > 30000) {
      refreshed = Date.now();
      catalog = discoverEngines();
    }
    return catalog;
  }
  function findOutput(officeId: string, fileId: string, message?: number, reference?: string) {
    const office = offices.list.find(o => o.ID === officeId);
    if (!office) throw Error('Unknown office.');
    if (reference !== undefined) {
      const entry = office.Inbox[message!];
      if (!entry || typeof reference !== 'string' || !reference || !entry.Text.includes(reference))
        throw Error('Unknown file reference.');
      let path = reference;
      if (/^file:/i.test(path)) {
        const url = new URL(path);
        if (url.hostname) throw Error('Only local files can be opened.');
        path = fileURLToPath(url);
      } else if (/%[0-9a-f]{2}/i.test(path)) {
        try { path = decodeURIComponent(path); } catch { /* Literal percent in a filename. */ }
      }
      const sender = office.Agents.find(a => a.Name === entry.From && entry.AgentIDs?.includes(a.ID));
      const assignee = office.Agents.find(a => a.ID === office.Tasks.find(t => t.ID === entry.TaskID)?.Assignee);
      const roots = [sender, assignee].filter(a => a?.Workspace === 'worktree' && a.WorkPath).map(a => a!.WorkPath!);
      for (const root of new Set([...roots, office.Root])) {
        try { return outputPath(root, path); } catch { /* Try the other workspace for this task. */ }
      }
      throw Error('File unavailable in this office or its assigned worktree.');
    }
    for (const entry of office.Inbox) {
      const file = entry.Outputs?.find(f => f.id === fileId);
      if (file) return outputPath(file.root, file.relativePath);
      const upload = entry.Attachments?.find(f => f.id === fileId);
      if (upload) return upload.path;
    }
    throw Error('Unknown output file.');
  }
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url?.split('?')[0] || '/';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    try {
      if (path.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        if (path === '/api/redeem' && req.method === 'POST') {
          const { code } = await body(req),
            expiry = keys.get(code);
          keys.delete(code);
          if (!expiry || expiry < Date.now()) {
            res.writeHead(401).end('Pairing link has expired. Create a new link from the desktop.');
            return;
          }
          const token = secret();
          devices.add(digest(token));
          saveDevices();
          res.end(JSON.stringify({ token }));
          return;
        }
        const token = req.headers.authorization?.replace(/^Bearer /, '') || '';
        if (path === '/api/git-receiver' && req.method === 'POST') {
          const abort = new AbortController();
          res.once('close', () => abort.abort());
          const v = await body(req);
          const allow = await offices.receive(token, v.phase, v.updates, abort.signal);
          if (!res.destroyed) res.end(JSON.stringify({ allow }));
          return;
        }
        if (token !== admin && !devices.has(digest(token))) {
          res.writeHead(401).end('Open the pairing link from your desktop.');
          return;
        }
        if (path === '/api/pair-receiver' && req.method === 'POST' && token === admin) {
          const v = await body(req);
          res.end(JSON.stringify({ token: offices.pairReceiver(v.OfficeID) }));
          return;
        }
        if (path === '/api/launch-preview' && req.method === 'POST') {
          const v = await body(req);
          const office = offices.list.find(o => o.ID === v.OfficeID);
          if (!office || !['Codex', 'Claude', 'Antigravity', 'Custom'].includes(v.Engine)) throw Error('Choose an office and engine.');
          const saved = office.Agents.find(a => a.ID === v.ID);
          const agent = { ...saved, Engine:v.Engine, Workspace:v.Workspace, Model:String(v.Model || ''),
            Effort:String(v.Effort || ''), Command:v.Engine === 'Custom' ? String(v.Command || '') : '',
            Args:Array.isArray(v.Args) ? v.Args.map(String) : [] };
          const cwd = agent.Workspace === 'worktree' ? saved?.WorkPath || '{worktree}' : office.Root;
          const worker = saved?.ID !== office.Lead;
          const previous = saved && office.Sessions?.[saved.ID + (worker ? '/work' : '/office')];
          const scope = fingerprint([agent.Engine,cwd,agent.Model,agent.Command,agent.Args,agent.Workspace]);
          const id = previous?.scope === scope ? previous.id : undefined;
          res.end(JSON.stringify({ command: launchPreview(agent, cwd, worker, id, office.Guardrails?.native) }));
          return;
        }
        if (path === '/api/engines' && req.method === 'GET') {
          res.end(JSON.stringify(await getCatalog()));
          return;
        }
        if (path === '/api/usage' && (req.method === 'GET' || req.method === 'POST')) {
          // A post is the operator's Refresh. Neither waits for the services to answer.
          if (req.method === 'POST') await body(req);
          res.end(JSON.stringify(usage.view(req.method === 'POST')));
          return;
        }
        if (path === '/api/pull-requests' && req.method === 'GET') {
          const params = new URLSearchParams(req.url?.split('?')[1]);
          const office = offices.list.find(o => o.ID === params.get('office'));
          if (!office) throw Error('Unknown office.');
          const page = params.has('page') ? Number(params.get('page')) : 1;
          const perPage = params.has('perPage') ? Number(params.get('perPage')) : 25;
          const author = params.get('author') || (params.get('mine') === '1' ? '@me' : '');
          res.end(JSON.stringify(await pullRequests(office.Root, params.get('state') || 'open',
            author, params.get('draft') || 'all', page, perPage)));
          return;
        }
        if (path.startsWith('/api/output/') && req.method === 'GET') {
          const [, , , officeId, fileId] = path.split('/');
          let file;
          const params = new URLSearchParams(req.url?.split('?')[1]);
          try { file = findOutput(officeId, fileId, Number(params.get('message')), params.get('path') ?? undefined); }
          catch { res.writeHead(404).end('This output file is no longer available in its workspace.'); return; }
          const size = statSync(file).size;
          if (params.has('thumbnail') && size > 2 * 1024 * 1024) { res.writeHead(413).end(); return; }
          res.setHeader('Content-Length', size);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Content-Disposition', 'attachment');
          const stream = createReadStream(file);
          res.once('close', () => stream.destroy());
          stream.on('error', () => res.destroy());
          stream.pipe(res);
          return;
        }
        if (path.startsWith('/api/attachment/') && req.method === 'GET') {
          const id = path.slice('/api/attachment/'.length);
          const file = offices.list
            .flatMap((o) => o.Inbox)
            .flatMap((m) => m.Attachments ?? [])
            .find((f) => f.id === id);
          if (!file) {
            res.writeHead(404).end();
            return;
          }
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('Content-Disposition', 'attachment');
          res.end(readFileSync(file.path));
          return;
        }
        if (path === '/api/pair' && req.method === 'POST' && token === admin) {
          for (const [code, expiry] of keys) if (expiry < Date.now()) keys.delete(code);
          const code = secret();
          keys.set(code, Date.now() + 300_000);
          res.end(JSON.stringify({ code, origin: process.env.CAPTAIN_PUBLIC_URL || '', devices: devices.size }));
          return;
        }
        if (path === '/api/unpair' && req.method === 'POST' && token === admin) {
          devices.clear();
          saveDevices();
          res.end(JSON.stringify({ devices: 0 }));
          return;
        }
        if (path === '/api/automation-preview' && req.method === 'POST') {
          const v = await body(req);
          res.end(
            JSON.stringify(offices.preview(v.OfficeID, v.Rule, v.TaskID, v.AgentID, v.Files)),
          );
          return;
        }
        if (path === '/api/change' && req.method === 'POST') {
          const action = await body(req, 34 * 1024 * 1024);
          const configuredAgent = action.Action === 'office' ? action.Lead :
            action.Action === 'agent' ? action.Agent : undefined;
          if (configuredAgent && configuredAgent.Engine !== 'Custom') {
            const engine = (await getCatalog()).find((e) => e.engine === configuredAgent.Engine);
            if (
              !engine ||
              (configuredAgent.Model && !engine.models.some((m) => m.id === configuredAgent.Model))
            )
              throw Error('Choose an engine and model available on the office host.');
          }
          await offices.change(action);
        } else if (path !== '/api/state' || req.method !== 'GET') {
          res.writeHead(404).end();
          return;
        }
        const since = new URLSearchParams(req.url?.split('?')[1]).get('since');
        res.end(JSON.stringify(since === null ? offices.view() : offices.delta(since)));
        return;
      }
      const name = path === '/' ? 'index.html' : path.slice(1);
      if (req.method !== 'GET' || !Object.hasOwn(files, name)) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('Content-Type', files[name] + '; charset=utf-8');
      res.end(
        readFileSync(
          join(['markdown.js', 'question-card.js'].includes(name) ? __dirname : web, name),
        ),
      );
    } catch (error) {
      res.writeHead(400).end(error instanceof Error ? error.message : 'Invalid request.');
    }
  };
  const server = tls
    ? createTLS({ cert: readFileSync(options.cert!), key: readFileSync(options.key!) }, handler)
    : createServer(handler);
  mkdirSync(options.dir, { recursive: true, mode: 0o700 });
  const lock = join(options.dir, 'host.lock');
  function lockState() {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(lock, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid host lock: ' + lock);
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
          unlinkSync(lock);
          writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
          return;
        }
      }
      throw Error('Another host is using this office data folder.');
    }
  }
  lockState();
  if (existsSync(deviceFile)) {
    const saved: unknown = JSON.parse(readFileSync(deviceFile, 'utf8'));
    if (!Array.isArray(saved)) throw Error('Invalid paired device list: ' + deviceFile);
    for (const hash of saved) if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) devices.add(hash);
  }
  const unlock = () => {
    process.off('exit', unlock);
    try {
      if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock);
    } catch {}
  };
  process.once('exit', unlock);
  try {
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(options.port ?? 7411, address, ok);
    });
    offices = new Offices(options.dir, options.root, runner);
  } catch (e) {
    server.close();
    unlock();
    throw e;
  }
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw Error('Host did not start.');
  const local = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '::1' : address;
  const origin =
    (tls ? 'https' : 'http') +
    '://' +
    (local.includes(':') ? '[' + local + ']' : local) +
    ':' +
    bound.port;
  return {
    findOutput,
    url: origin + '/#desktop=' + admin,
    shutdownActivity: () => offices.list.flatMap(office => {
      const counts: [number, string][] = [
        [office.Running ? 1 : 0, 'running'],
        [office.Queue.length, 'queued'],
        [office.Questions.filter(q => ['open','review'].includes(q.State) ||
          ['waiting','queued','running','unconfirmed'].includes(q.Delivery ?? '')).length, 'pending questions or answers'],
        [office.Tasks.filter(t => ['In-Progress','Blocked','Needs-Input'].includes(t.Status)).length, 'unfinished active tasks'],
      ];
      const items = counts.filter(([count]) => count).map(([count,label]) => count + ' ' + label);
      return items.length ? [office.Name + ' — ' + items.join(', ')] : [];
    }),
    close: () => {
      offices.stop();
      usage.close();
      server.close();
      server.closeAllConnections();
      unlock();
    },
  };
}
export function config(dir: string, root: string): HostOptions {
  return {
    dir: process.env.CAPTAIN_DATA || dir,
    root,
    address: process.env.CAPTAIN_LISTEN,
    port: Number(process.env.CAPTAIN_PORT || 7411),
    cert: process.env.CAPTAIN_CERT,
    key: process.env.CAPTAIN_KEY,
  };
}
if (require.main === module)
  startHost(config(join(homedir(), '.captainai'), process.cwd()))
    .then((h) => console.log('Open the private desktop link:\n' + h.url))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
