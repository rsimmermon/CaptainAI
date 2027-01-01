import { spawnSync, type ChildProcess } from 'node:child_process';

// Abort reason for a turn the operator stops, as opposed to the host shutting down.
export const stoppedByOperator = Error('Stopped by the operator.');

// Kill descendants while their parent is still alive to name them.
function killDescendants(pid: number) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 10_000 });
    return;
  }
  const rows = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 10_000 }).stdout || '';
  const pairs = rows.trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
  const found = [pid];
  for (let i = 0; i < found.length; i++)
    for (const [child, parent] of pairs) if (parent === found[i]) found.push(child);
  for (const child of found.slice(1)) {
    try {
      process.kill(child, 'SIGKILL');
    } catch {
      /* It already exited. */
    }
  }
}

// A stopped turn takes the commands it is running with it. Other shutdowns end only the CLI.
export function endProcess(child: ChildProcess, signal?: AbortSignal) {
  if (signal?.reason !== stoppedByOperator) return void child.kill();
  const running = child.exitCode === null && child.signalCode === null;
  if (running && child.pid) killDescendants(child.pid);
  child.kill('SIGKILL');
  // A program left in the background can hold the CLI's output open, and the turn ends only once
  // that output closes.
  const release = () => setTimeout(() => {
    child.stdout?.destroy();
    child.stderr?.destroy();
  }, 1000);
  if (running) child.once('exit', release);
  else release();
}
