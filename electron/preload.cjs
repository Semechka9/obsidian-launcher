'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function command(name) {
  return (...args) => ipcRenderer.invoke('obsidian:' + name, ...args).catch(error => {
    const message = String(error.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    throw new Error(message);
  });
}

function subscription(name) {
  return callback => {
    if (typeof callback !== 'function') throw new TypeError('Ожидается функция события.');
    const channel = 'obsidian:' + name;
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('obsidian', {
  bootstrap: command('bootstrap'),
  saveSettings: command('saveSettings'),
  chooseDirectory: command('chooseDirectory'),
  chooseJava: command('chooseJava'),
  findJava: command('findJava'),
  installJava: command('installJava'),
  setOffline: command('setOffline'),
  chooseAvatar: command('chooseAvatar'),
  resetAvatar: command('resetAvatar'),
  chooseSkin: command('chooseSkin'),
  resetSkin: command('resetSkin'),
  setSkinModel: command('setSkinModel'),
  refreshCatalog: command('refreshCatalog'),
  chooseCover: command('chooseCover'),
  createInstance: command('createInstance'),
  editInstance: command('editInstance'),
  deleteInstance: command('deleteInstance'),
  launch: command('launch'),
  install: command('install'),
  listMods: command('listMods'),
  importMods: command('importMods'),
  toggleMod: command('toggleMod'),
  removeMod: command('removeMod'),
  searchModrinth: command('searchModrinth'),
  installModrinth: command('installModrinth'),
  openModsFolder: command('openModsFolder'),
  listNativeClients: command('listNativeClients'),
  importNativeClient: command('importNativeClient'),
  launchNativeClient: command('launchNativeClient'),
  removeNativeClient: command('removeNativeClient'),
  openNativeClientFolder: command('openNativeClientFolder'),
  horizonStatus: command('horizonStatus'),
  horizonSettings: command('horizonSettings'),
  saveHorizonSettings: command('saveHorizonSettings'),
  openHorizonGameFolder: command('openHorizonGameFolder'),
  installHorizon: command('installHorizon'),
  launchHorizon: command('launchHorizon'),
  openHorizonFolder: command('openHorizonFolder'),
  horizonRegistry: command('horizonRegistry'),
  horizonContentStatus: command('horizonContentStatus'),
  installHorizonContent: command('installHorizonContent'),
  removeHorizonContent: command('removeHorizonContent'),
  listCustomVersions: command('listCustomVersions'),
  importCustomVersion: command('importCustomVersion'),
  launchCustomVersion: command('launchCustomVersion'),
  listContent: command('listContent'),
  importContent: command('importContent'),
  removeContent: command('removeContent'),
  searchContent: command('searchContent'),
  installContent: command('installContent'),
  openContentFolder: command('openContentFolder'),
  listCommunity: command('listCommunity'),
  previewPublication: command('previewPublication'),
  publishCommunity: command('publishCommunity'),
  installCommunity: command('installCommunity'),
  listScreenshots: command('listScreenshots'),
  openScreenshotsFolder: command('openScreenshotsFolder'),
  openScreenshot: command('openScreenshot'),
  removeScreenshot: command('removeScreenshot'),
  listVersions: command('listVersions'),
  listLoaderVersions: command('listLoaderVersions'),
  launcherUpdate: command('launcherUpdate'),
  checkLauncherUpdate: command('checkLauncherUpdate'),
  downloadLauncherUpdate: command('downloadLauncherUpdate'),
  installLauncherUpdate: command('installLauncherUpdate'),
  dismissLauncherUpdate: command('dismissLauncherUpdate'),
  windowControl: command('windowControl'),
  onProgress: subscription('progress'),
  onGameExit: subscription('game-exit'),
  onTaskEnd: subscription('task-end'),
  onLauncherUpdate: subscription('launcher-update'),
});
