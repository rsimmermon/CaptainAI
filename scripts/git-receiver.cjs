// Invoke from pre-receive with "before" and post-receive with "after".
// The server administrator owns this script, both hooks, and their configuration.
const fs = require('node:fs');

async function main() {
  const phase = process.argv[2];
  if (!['before', 'after'].includes(phase)) throw Error('Expected before or after.');
  const config = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
  const url = new URL('/api/git-receiver', config.origin);
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw Error('Use HTTPS to reach a remote CaptainAI host.');
  const updates = fs.readFileSync(0, 'utf8').trim().split('\n').map(line => {
    const [old, next, ref] = line.trim().split(' ');
    return { old, next, ref };
  });
  const response = await fetch(url, { method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ phase, updates }), signal: AbortSignal.timeout(125000) });
  if (!response.ok || (await response.json()).allow !== true)
    throw Error('CaptainAI declined or could not verify this ref update.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
