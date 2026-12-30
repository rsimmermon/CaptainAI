import { contextBridge, ipcRenderer } from 'electron';

// Allow one native bitmap lookup during an actual paste into the composer.
let paste: ClipboardEvent | undefined;
window.addEventListener(
  'paste',
  (event) => {
    paste =
      event.isTrusted &&
      event.target instanceof HTMLTextAreaElement &&
      event.target.id === 'message'
        ? event
        : undefined;
  },
  true,
);
contextBridge.exposeInMainWorld('captainClipboard', {
  imageForPaste() {
    if (!paste?.eventPhase) return null;
    paste = undefined;
    return ipcRenderer.invoke('composer:clipboard-image');
  },
});
contextBridge.exposeInMainWorld('captainFolders', {
  chooseRepository: () => ipcRenderer.invoke('office:choose-repository'),
});
contextBridge.exposeInMainWorld('captainAppearance', {
  setTheme: (choice: string) => ipcRenderer.invoke('appearance:set', choice),
});

ipcRenderer.on('office:properties', () => document.dispatchEvent(new Event('captain-office-properties')));

contextBridge.exposeInMainWorld('captainOutputs', {
  webImage: (address: string) => ipcRenderer.invoke('output:web-image', address),
  open: (officeId: string, fileId: string, message?: number, reference?: string) =>
    ipcRenderer.invoke('output:open', officeId, fileId, message, reference),
});
