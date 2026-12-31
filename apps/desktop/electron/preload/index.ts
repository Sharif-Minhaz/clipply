import { contextBridge, ipcRenderer } from 'electron';

import { CH, type DesktopApi } from '../shared/api';

const on = (channel: string) => (cb: () => void): (() => void) => {
  const listener = (): void => cb();
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
};

/** The renderer's only door to the main process: fixed channels, no raw ipcRenderer. */
const api: DesktopApi = {
  list: (f) => ipcRenderer.invoke(CH.list, f),
  readThumb: (id) => ipcRenderer.invoke(CH.thumb, id),
  readBody: (id) => ipcRenderer.invoke(CH.body, id),
  copy: (id) => ipcRenderer.invoke(CH.copy, id),
  copyText: (text) => ipcRenderer.invoke(CH.copyText, text),
  pasteInOrder: (ids) => ipcRenderer.invoke(CH.pasteInOrder, ids),
  shareClip: (id) => ipcRenderer.invoke(CH.share, id),
  copyImage: (png) => ipcRenderer.invoke(CH.copyImage, png),
  recognizeText: (id, languages) => ipcRenderer.invoke(CH.recognize, id, languages ? [...languages] : undefined),
  recognizeImage: (png, languages) => ipcRenderer.invoke(CH.recognizeImage, png, languages ? [...languages] : undefined),
  imageText: (id) => ipcRenderer.invoke(CH.imageText, id),
  similarTexts: () => ipcRenderer.invoke(CH.similarTexts),
  saveFile: (id) => ipcRenderer.invoke(CH.saveFile, id),
  saveBytes: (name, data) => ipcRenderer.invoke(CH.saveBytes, name, data),
  openUrl: (id) => ipcRenderer.invoke(CH.openUrl, id),
  openLink: (link) => ipcRenderer.invoke(CH.openLink, link),
  linkPreview: (id) => ipcRenderer.invoke(CH.linkPreview, id),
  setFlags: (id, flags) => ipcRenderer.invoke(CH.flags, id, flags),
  editText: (id, text) => ipcRenderer.invoke(CH.edit, id, text),
  add: (input) => ipcRenderer.invoke(CH.add, input),
  remove: (ids) => ipcRenderer.invoke(CH.remove, [...ids]),
  clear: (kinds) => ipcRenderer.invoke(CH.clear, kinds ? [...kinds] : undefined),
  restore: (ids) => ipcRenderer.invoke(CH.restore, [...ids]),
  removeForGood: (ids) => ipcRenderer.invoke(CH.removeForGood, [...ids]),
  emptyTrash: () => ipcRenderer.invoke(CH.emptyTrash),
  storage: () => ipcRenderer.invoke(CH.storage),
  exportBackup: (passphrase) => ipcRenderer.invoke(CH.exportBackup, passphrase),
  importBackup: (passphrase) => ipcRenderer.invoke(CH.importBackup, passphrase),
  onChanged: on(CH.changed),
  getStatus: () => ipcRenderer.invoke(CH.status),
  onStatus: on(CH.statusChanged),
  getSettings: () => ipcRenderer.invoke(CH.settings),
  updateSettings: (patch) => ipcRenderer.invoke(CH.updateSettings, patch),
  installGnomeShortcut: () => ipcRenderer.invoke(CH.installShortcut),
  hideWindow: () => ipcRenderer.invoke(CH.hideWindow),
  resetVault: () => ipcRenderer.invoke(CH.resetVault),
  lock: {
    unlock: (passcode) => ipcRenderer.invoke(CH.unlock, passcode),
    turnOn: (passcode) => ipcRenderer.invoke(CH.lockOn, passcode),
    turnOff: (passcode) => ipcRenderer.invoke(CH.lockOff, passcode),
    now: () => ipcRenderer.invoke(CH.lockNow),
    erase: () => ipcRenderer.invoke(CH.lockErase),
  },
  updates: {
    state: () => ipcRenderer.invoke(CH.updateState),
    check: () => ipcRenderer.invoke(CH.updateCheck),
    openReleasePage: () => ipcRenderer.invoke(CH.updateOpen),
    install: async (onProgress) => {
      const listener = (_e: unknown, percent: number): void => onProgress?.(percent);
      ipcRenderer.on(CH.updateProgress, listener);
      try {
        await ipcRenderer.invoke(CH.updateInstall);
      } finally {
        ipcRenderer.removeListener(CH.updateProgress, listener);
      }
    },
    onChange: on(CH.updateChanged),
  },
  account: {
    status: () => ipcRenderer.invoke(CH.accountStatus),
    onStatus: on(CH.accountChanged),
    signIn: (how) => ipcRenderer.invoke(CH.signIn, how),
    joinCode: () => ipcRenderer.invoke(CH.joinCode),
    signOut: () => ipcRenderer.invoke(CH.signOut),
    renameAccount: (name) => ipcRenderer.invoke(CH.renameAccount, name),
    syncNow: () => ipcRenderer.invoke(CH.syncNow),
    enrollment: () => ipcRenderer.invoke(CH.enrollment),
    acceptEnrollment: () => ipcRenderer.invoke(CH.acceptEnrollment),
    recover: (key) => ipcRenderer.invoke(CH.recover, key),
    devices: () => ipcRenderer.invoke(CH.devices),
    deviceNames: () => ipcRenderer.invoke(CH.deviceNames),
    startApproval: (id) => ipcRenderer.invoke(CH.startApproval, id),
    approvalCode: (id) => ipcRenderer.invoke(CH.approvalCode, id),
    pairingQr: () => ipcRenderer.invoke(CH.pairingQr),
    checkPairing: () => ipcRenderer.invoke(CH.checkPairing),
    signInByQr: () => ipcRenderer.invoke(CH.signInByQr),
    confirmApproval: (id) => ipcRenderer.invoke(CH.confirmApproval, id),
    revoke: (id) => ipcRenderer.invoke(CH.revoke, id),
    rename: (id, name) => ipcRenderer.invoke(CH.rename, id, name),
    replaceRecoveryKey: () => ipcRenderer.invoke(CH.replaceRecoveryKey),
    setSyncPaused: (paused) => ipcRenderer.invoke(CH.setSyncPaused, paused),
    setServerUrl: (url, discardAccountData) => ipcRenderer.invoke(CH.setServerUrl, url, discardAccountData === true),
  },
};

contextBridge.exposeInMainWorld('clipply', api);
