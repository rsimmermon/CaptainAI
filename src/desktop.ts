import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, screen, shell } from 'electron';
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join, dirname, basename, extname } from 'node:path';
import { openProcessDetails } from './process-window';
import { imageType } from './attachments';
import { config, startHost } from './host';

const updater = join(dirname(process.execPath), '..', 'Update.exe');
const installed = process.platform === 'win32' && app.isPackaged && existsSync(updater);
const windowsAppId = installed ? 'com.squirrel.CaptainAI.CaptainAI' : app.isPackaged ? 'app.captainai.desktop' : `app.captainai.dev.${process.pid}`;
const pngIcon = join(__dirname, '..', 'web', 'icon-512.png');
const windowIcon = process.platform === 'win32' ? join(__dirname, '..', 'assets', 'icon.ico') : pngIcon;
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId);
if (process.platform === 'linux') {
  app.setDesktopName('captainai.desktop');
  app.commandLine.appendSwitch('class', 'CaptainAI');
}

let win: BrowserWindow | null = null;
const workspaces = new Set<BrowserWindow>();
const appWindows = new Set<BrowserWindow>();
let host: Awaited<ReturnType<typeof startHost>>;
let quitApproved = false;
let confirmingQuit = false;

async function confirmQuit() {
  if (confirmingQuit) return;
  confirmingQuit = true;
  try {
    while (true) {
      const activity = host.shutdownActivity();
      const busy = activity.length > 0;
      const options: Electron.MessageBoxOptions = {
        title: 'Quit CaptainAI',
        type: busy ? 'warning' : 'info',
        message: busy ? 'Quit while office work is unfinished?' : 'Quit CaptainAI?',
        detail: busy
          ? activity.join('\n') + '\n\nQuitting will exit all agents and interrupt any running work. Queued work and pending questions are saved for the next launch.'
          : 'All agents will exit. No work is currently running or waiting.',
        buttons: ['Stay in CaptainAI', busy ? 'Quit and interrupt work' : 'Quit CaptainAI'],
        defaultId: 0, cancelId: 0, noLink: true,
      };
      const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
      if (result.response !== 1) return;
      // A paired phone or scheduled rule may have started work during the idle prompt.
      if (!busy && host.shutdownActivity().length) continue;
      quitApproved = true;
      app.quit();
      return;
    }
  } finally { confirmingQuit = false; }
}
function mainWindowState(file: string) {
  let bounds: Electron.Rectangle | undefined;
  let maximized = false;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    const box = saved.bounds;
    if ([box.x, box.y, box.width, box.height].every(Number.isSafeInteger) && box.width > 0 && box.height > 0) {
      bounds = box;
      maximized = saved.maximized === true;
    }
  } catch { /* First launch or an unreadable preference file. */ }
  const area = bounds ? screen.getDisplayMatching(bounds).workArea : screen.getPrimaryDisplay().workArea;
  const minWidth = Math.min(660, area.width);
  const minHeight = Math.min(560, area.height);
  const width = Math.min(area.width, Math.max(minWidth, bounds?.width ?? 1320));
  const height = Math.min(area.height, Math.max(minHeight, bounds?.height ?? 900));
  const position = bounds ? {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  } : {};
  return { options: {width, height, minWidth, minHeight, ...position}, maximized, restore: Boolean(bounds) };
}
async function openWindow() {
  if (win) {
    win.show();
    win.focus();
    return;
  }
  const stateFile = join(app.getPath('userData'), 'main-window.json');
  const state = mainWindowState(stateFile);
  const mainWindow = new BrowserWindow({
    title: 'CaptainAI',
    icon: windowIcon,
    ...state.options,
    show: false,
    backgroundColor: '#f7f8f4',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(__dirname, 'preload.js'),
    },
  });
  registerWindow(mainWindow, false, state.maximized);
  if (state.restore) {
    // On scaled Windows displays the native frame can round up during creation.
    // Compensate using the actual outer size so it doesn't grow on every launch.
    const target = state.options;
    let width = target.width, height = target.height;
    for (let attempt = 0; attempt < 4; attempt++) {
      mainWindow.setBounds({x: target.x, y: target.y, width, height});
      const measured = mainWindow.getBounds();
      if (measured.width === target.width && measured.height === target.height) break;
      width += target.width - measured.width;
      height += target.height - measured.height;
    }
  }
  if (state.maximized) mainWindow.maximize();
  mainWindow.show();
  await mainWindow.loadURL(host.url);
}

function registerWindow(mainWindow: BrowserWindow, manager: boolean, initiallyMaximized = false) {
  appWindows.add(mainWindow);
  if (!manager) {
    workspaces.add(mainWindow);
    win = mainWindow;
    mainWindow.on('focus', () => { win = mainWindow; });
    const stateFile = join(app.getPath('userData'), 'main-window.json');
    let maximized = initiallyMaximized;
    mainWindow.on('maximize', () => { maximized = true; });
    mainWindow.on('unmaximize', () => { maximized = false; });
    mainWindow.on('close', (event) => {
      if (!quitApproved && workspaces.size === 1) {
        event.preventDefault();
        void confirmQuit();
        return;
      }
      try {
        const bounds = mainWindow.getNormalBounds();
        writeFileSync(stateFile + '.tmp', JSON.stringify({bounds, maximized}), {mode: 0o600});
        renameSync(stateFile + '.tmp', stateFile);
      } catch (error) { console.warn('Could not save main window position.', error); }
    });
  }
  if (process.platform === 'win32') mainWindow.setAppDetails({
    appId: windowsAppId, appIconPath: installed ? join(dirname(updater), 'CaptainAI.exe') : windowIcon,
    appIconIndex: 0, relaunchDisplayName: 'CaptainAI',
    relaunchCommand: installed ? `"${updater}" --processStart CaptainAI.exe` : app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
  });
  // Keep the macOS Command shortcuts and accept a PC keyboard's Control keys.
  if (process.platform === 'darwin') {
    const contents = mainWindow.webContents;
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
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const target = new URL(url);
    const sameHost = target.origin === new URL(host.url).origin;
    const id = target.searchParams.get('office');
    const childManager = target.searchParams.get('view') === 'manage';
    if (sameHost && target.pathname === '/' && id !== null &&
        (id === '' || /^[a-f0-9-]{36}$/i.test(id)) &&
        (manager ? !childManager && !!id : childManager)) {
      return {
        action: 'allow', outlivesOpener: !childManager,
        overrideBrowserWindowOptions: {
          ...(childManager ? { parent: mainWindow, modal: true, width: 740, height: 720 } : mainWindowState(join(app.getPath('userData'), 'main-window.json')).options),
          icon: windowIcon, autoHideMenuBar: childManager,
          webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true, preload: join(__dirname, 'preload.js') },
        },
      };
    }
    if (!sameHost && /^https?:$/.test(target.protocol)) void shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-create-window', (child, details) => {
    registerWindow(child, new URL(details.url).searchParams.get('view') === 'manage');
    child.focus();
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== new URL(host.url).origin) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    workspaces.delete(mainWindow);
    appWindows.delete(mainWindow);
    if (win === mainWindow) win = [...workspaces].at(-1) ?? null;
  });
}
function trustedWindow(event: Electron.IpcMainInvokeEvent) {
  const owner = BrowserWindow.fromWebContents(event.sender);
  return owner && appWindows.has(owner) && event.senderFrame === event.sender.mainFrame &&
    new URL(event.senderFrame.url).origin === new URL(host.url).origin ? owner : null;
}
function handleInstallerEvent() {
  if (!installed) return false;
  const event = process.argv[1];
  if (event === '--squirrel-firstrun') {
    void app.whenReady().then(async () => {
      const completion = new BrowserWindow({
        title: 'CaptainAI Setup', icon: windowIcon, width: 540, height: 366, useContentSize: true,
        minWidth: 420, minHeight: 320, show: false, backgroundColor: '#f7f8f4',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      completion.setMenu(null);
      completion.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      completion.webContents.on('will-navigate', event => event.preventDefault());
      completion.once('closed', () => app.quit());
      await completion.loadFile(join(__dirname, '..', 'web', 'install-complete.html'), {
        query: { version: app.getVersion(), folder: dirname(process.execPath) },
      });
      completion.show();
      completion.focus();
    }).catch(error => { console.error('Could not display installation details.', error); app.exit(1); });
  } else if (['--squirrel-install', '--squirrel-updated', '--squirrel-uninstall'].includes(event)) {
    const action = event === '--squirrel-uninstall' ? '--removeShortcut' : '--createShortcut';
    execFile(updater, [action, basename(process.execPath)], {windowsHide:true}, err => app.exit(err ? 1 : 0));
  } else if (event === '--squirrel-obsolete') app.quit();
  else return false;
  return true;
}
if (handleInstallerEvent()) { /* Setup callbacks finish without starting the office host. */ }
else if (!app.requestSingleInstanceLock()) app.quit();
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
      host = await startHost(options);
      ipcMain.handle('appearance:set', (event, choice: string) => {
        if (!trustedWindow(event) || !['system', 'light', 'dark'].includes(choice)) return;
        nativeTheme.themeSource = choice as 'system' | 'light' | 'dark';
      });
      ipcMain.handle('office:choose-repository', async (event) => {
        const owner = trustedWindow(event);
        if (!owner) return null;
        const picked = await dialog.showOpenDialog(owner, {
          title: 'Choose a repository folder',
          properties: ['openDirectory'],
        });
        return picked.canceled ? null : picked.filePaths[0];
      });
      ipcMain.handle('output:web-image', async (event, address: string) => {
        if (!trustedWindow(event)) throw Error('Unknown office window.');
        const url = new URL(address);
        if (!['https:', 'http:'].includes(url.protocol)) throw Error('Choose an HTTP image link.');
        const response = await net.fetch(url.href, { credentials: 'omit', referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(30000) });
        if (!response.ok || !response.body) throw Error('Could not download the image.');
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 24 * 1024 * 1024) {
            await reader.cancel();
            throw Error('Web image exceeds the 24 MiB viewer limit.');
          }
          chunks.push(value);
        }
        const bytes = Buffer.concat(chunks);
        const type = imageType(bytes);
        // Only launch verified raster bytes, with an extension chosen by the host.
        if (!type) throw Error('The image viewer supports web images in PNG, JPEG, GIF, and WebP format.');
        const dir = mkdtempSync(join(app.getPath('temp'), 'captain-image-'));
        const file = join(dir, 'image.' + type.split('/')[1]);
        writeFileSync(file, bytes, {flag: 'wx', mode: 0o600});
        const error = await shell.openPath(file);
        if (error) throw Error(error);
      });
      ipcMain.handle('output:open', async (event, officeId, fileId, message, reference) => {
        if (!trustedWindow(event)) throw Error('Unknown office window.');
        const file = host.findOutput(officeId, fileId, message, reference);
        if (!['.pdf','.xlsx','.docx','.pptx','.csv','.txt','.png','.jpg','.jpeg','.gif','.webp','.bmp','.tif','.tiff','.ico','.avif','.heic','.heif','.svg'].includes(extname(file).toLowerCase()))
          throw Error('Download this file to open it.');
        const error = await shell.openPath(file);
        if (error) throw Error(error);
      });
      ipcMain.handle('composer:clipboard-image', async (event) => {
        if (!trustedWindow(event)) return null;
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
          ...(process.platform === 'darwin' ? [] : [{label:'File', submenu:[{role:'quit' as const}]}]),
          { role: 'editMenu' },
          { label: 'View', submenu: [
            { label: 'Office Properties…', click: () => {
              if (win) { win.focus(); win.webContents.send('office:properties'); }
            } },
            { label: 'Process Details…', click: () => { if (win) void openProcessDetails(win, windowIcon); } },
            { type: 'separator' }, { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
            { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
            { type: 'separator' }, { role: 'togglefullscreen' },
          ] },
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
  app.on('before-quit', (event) => {
    if (host && !quitApproved) {
      event.preventDefault();
      void confirmQuit();
      return;
    }
    host?.close();
  });
}
