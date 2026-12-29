import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';

export interface ProcessRow { pid: number; parent: number; name: string }
export interface ProcessNode { pid: number; name: string; owner?: string; children: ProcessNode[] }

export function processTree(root: number, rows: ProcessRow[], labels: Map<number, string>,
  agents: Map<number, string>, collector?: number): ProcessNode {
  const children = new Map<number, ProcessRow[]>();
  const known = new Set(rows.map(row => row.pid));
  const rootRow = { pid: root, parent: 0, name: 'CaptainAI' };
  for (const [pid, name] of [...labels, ...agents]) {
    if (!known.has(pid) && pid !== root) {
      rows = [...rows, { pid, parent: root, name }];
      known.add(pid);
    }
  }
  for (const row of rows) {
    if (row.pid === root || row.pid === collector) continue;
    const parent = !known.has(row.parent) && (labels.has(row.pid) || agents.has(row.pid)) ? root : row.parent;
    const siblings = children.get(parent) ?? [];
    siblings.push(row);
    children.set(parent, siblings);
  }
  const seen = new Set<number>();
  function visit(row: ProcessRow): ProcessNode {
    seen.add(row.pid);
    const node: ProcessNode = { pid: row.pid, name: labels.get(row.pid) ?? row.name,
      owner: agents.get(row.pid), children: [] };
    for (const child of (children.get(row.pid) ?? []).sort((a,b) =>
      Number(agents.has(b.pid)) - Number(agents.has(a.pid)) || a.pid - b.pid)) {
      if (!seen.has(child.pid)) node.children.push(visit(child));
    }
    return node;
  }
  return visit(rootRow);
}

export function listProcesses(): Promise<{rows: ProcessRow[]; collector?: number}> {
  const windows = process.platform === 'win32';
  const command = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/ps';
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,Name FROM Win32_Process' | ForEach-Object { [string]$_.ProcessId + ' ' + $_.ParentProcessId + ' ' + $_.Name }"]
    : ['-A', '-o', 'pid=,ppid=,comm='];
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        const rows: ProcessRow[] = [];
        for (const line of stdout.split(/\r?\n/)) {
          const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
          if (match) rows.push({ pid: Number(match[1]), parent: Number(match[2]), name: basename(match[3]) });
        }
        if (!rows.some(row => row.pid === process.pid)) return reject(Error('Process list incomplete'));
        resolve({ rows, collector: child.pid });
      });
  });
}
