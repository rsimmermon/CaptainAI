import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { config, startHost } from './host';

const windowsAppId = app.isPackaged ? 'app.captainai.desktop' : `app.captainai.dev.${process.pid}`;
const pngIcon = join(__dirname, '..', 'web', 'icon-512.png');
const windowIcon = process.platform === 'win32' ? join(__dirname, '..', 'assets', 'icon.ico') : pngIcon;
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId);
if (process.platform === 'linux') {
  app.setDesktopName('captainai.desktop');
  app.commandLine.appendSwitch('class', 'CaptainAI');
}

let win: BrowserWindow | null = null;
let host: Awaited<ReturnType<typeof startHost>>;
async function openWindow() {
  if (win) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    title: 'CaptainAI',
    icon: windowIcon,
    width: 1320,
    height: 900,
    minWidth: 660,
    minHeight: 560,
    backgroundColor: '#f7f8f4',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.js'),
    },
  });
  if (process.platform === 'win32') {
    win.setAppDetails({
      appId: windowsAppId,
      appIconPath: windowIcon,
      appIconIndex: 0,
      relaunchDisplayName: 'CaptainAI',
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
    });
  }
  // Keep the macOS Command shortcuts and accept a PC keyboard's Control keys.
  if (process.platform === 'darwin') {
    const contents = win.webContents;
    contents.on('before-input-event', (event, key) => {
      if (
        key.type !== 'keyDown' ||
        !key.control ||
        key.meta ||
        key.shift ||
        key.alt ||
        key.isComposing
      )
        return;
      const letter = key.key.toLowerCase();
      if (letter !== 'c' && letter !== 'v') return;
      event.preventDefault();
      if (letter === 'c') contents.copy();
      else contents.paste();
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== new URL(host.url).origin) event.preventDefault();
  });
  win.on('closed', () => {
    win = null;
  });
  await win.loadURL(host.url);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    win?.show();
    win?.focus();
  });
  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(pngIcon);
      const options = config(app.getPath('userData'), process.cwd());
      if (!existsSync(join(options.dir, 'offices.json')) && app.isPackaged) {
        const picked = await dialog.showOpenDialog({
          title: 'Choose the repo for your first office',
          properties: ['openDirectory'],
        });
        if (picked.canceled) {
          app.quit();
          return;
        }
        options.root = picked.filePaths[0];
      }
      host = await startHost(options);
      ipcMain.handle('composer:clipboard-image', async (event) => {
        if (
          !win ||
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          new URL(event.senderFrame.url).origin !== new URL(host.url).origin
        )
          return null;
        for (const item of await clipboard.read()) {
          const type = item.types.find((type) => /^image\/(png|jpeg|webp|gif)$/i.test(type));
          if (!type) continue;
          const blob = await item.getType(type);
          if (!('arrayBuffer' in blob)) continue;
          if (blob.size > 7 * 1024 * 1024) return { error: 'Images must be 7 MiB or smaller.' };
          return { type, bytes: new Uint8Array(await blob.arrayBuffer()) };
        }
        return null;
      });
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ]),
      );
      await openWindow();
      app.on('activate', () => {
        void openWindow();
      });
    })
    .catch((e) => {
      dialog.showErrorBox('CaptainAI could not start', e.message);
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => host?.close());
}
