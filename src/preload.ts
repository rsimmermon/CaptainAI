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

ipcRenderer.on('office:properties', () => document.dispatchEvent(new Event('captain-office-properties')));
