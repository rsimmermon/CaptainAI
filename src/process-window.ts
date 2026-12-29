import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { listProcesses, processTree } from './process-tree';
import { runningAgents } from './runner';

let details: BrowserWindow | null = null;

export async function openProcessDetails(parent: BrowserWindow, icon: string) {
  if (details) {
    if (details.isMinimized()) details.restore();
    details.show();
    details.focus();
    return;
  }
  const window = new BrowserWindow({ parent, icon, title: 'Process Details · CaptainAI',
    width: 700, height: 540, minWidth: 390, minHeight: 280, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: join(__dirname, 'process-preload.js') } });
  details = window;
  let timer: NodeJS.Timeout | undefined;
  window.on('closed', () => { clearTimeout(timer); details = null; });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadFile(join(__dirname, '..', 'web', 'processes.html'));
  async function refresh() {
    const snapshot = await listProcesses().catch(() => undefined);
    if (window.isDestroyed()) return;
    const labels = new Map(app.getAppMetrics().map(metric => [metric.pid, metric.name || metric.type]));
    labels.set(process.pid, 'CaptainAI');
    labels.set(window.webContents.getOSProcessId(), 'Process Details renderer');
    if (!parent.isDestroyed()) labels.set(parent.webContents.getOSProcessId(), 'Office renderer');
    const tree = processTree(process.pid, snapshot?.rows ?? [], labels, runningAgents, snapshot?.collector);
    window.webContents.send('processes:snapshot', tree, !!snapshot);
    timer = setTimeout(refresh, 3000);
  }
  await refresh();
}
