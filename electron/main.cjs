'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const { AccountManager } = require('./account.cjs');
const { ProfileManager } = require('./profile.cjs');
const { createStore, totalRamGb, validateSettings } = require('./state.cjs');
const library = require('./library.cjs');
const nativeClients = require('./nativeClients.cjs');
const horizon = require('./horizon.cjs');
const horizonSettings = require('./horizon-settings.cjs');
const horizonContentModule = require('./horizon-content.cjs');
const { randomUUID } = require('node:crypto');
const { CoverPicker, coverResponse } = require('./cover.cjs');
const content = require('./content.cjs');
const { formatFor } = require('./content-types.cjs');
const community = require('./community.cjs');
const packs = require('./packs/index.cjs');
const runtime = require('./runtime/index.cjs');
const customVersions = require('../dist/services/customVersions.js');
const updaterModule = require('./updater.cjs');
const { removeLegacyModCopies } = require('./legacy-mod-cleanup.cjs');

app.setName('Obsidian Launcher');
app.setAppUserModelId('dev.obsidian.minecraft.launcher');
const userDir = app.getPath('userData');
const horizonContent = horizonContentModule.createHorizonContent({ userDataPath: userDir });
const runtimeDir = path.join(userDir, 'runtime');
const storagePolicy = { userDir, packaged: app.isPackaged };
protocol.registerSchemesAsPrivileged(['obsidian-shot', 'obsidian-cover'].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
})));

let mainWindow, startupReady = false;
let store, accounts, cacheDir;
let profiles, profileTask = false;
let catalog, task, game, activity;
let communityService, publication;
const coverPicker = new CoverPicker();
const catalogRequests = new Map();
const gallery = new library.ScreenshotLibrary();

function updateConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dist', 'services', 'update-config.json'), 'utf8'));
  } catch { return {}; }
}
function updatePublicKey() {
  try { return require('./update-key.cjs').publicKey || ''; }
  catch { return ''; }
}

const updaterConfig = updateConfig();
const launcherUpdater = updaterModule.createLauncherUpdater({
  manifestUrl: process.env.OBSIDIAN_UPDATE_URL || updaterConfig.url || '',
  publicKey: updatePublicKey(),
  currentVersion: app.getVersion(),
  channel: process.env.OBSIDIAN_UPDATE_CHANNEL || updaterConfig.channel || 'stable',
  packaged: app.isPackaged,
  platform: process.platform,
  userDataPath: userDir,
  app: { quit: () => app.quit() },
  isBusy: () => Boolean(task || game || profileTask),
  onEvent: state => emit('launcher-update', state),
});
const horizonTarget = () => launcherUpdater.component('horizon');

function devAddress() {
  if (app.isPackaged) return null;
  const address = process.env.VITE_DEV_SERVER_URL || process.env.ELECTRON_RENDERER_URL;
  if (!address) return null;
  const url = new URL(address);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password) throw new Error('Vite должен работать на локальном адресе.');
  return url;
}

const dev = devAddress();
const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
const indexUrl = pathToFileURL(indexPath);

function trustedDocument(address) {
  try {
    const url = new URL(address);
    if (dev) return url.origin === dev.origin && [dev.pathname, '/', '/index.html'].includes(url.pathname);
    return url.protocol === 'file:' && url.host === indexUrl.host && url.pathname === indexUrl.pathname;
  } catch { return false; }
}

function emit(name, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('obsidian:' + name, payload);
  }
}

function bind(name, handler) {
  ipcMain.handle('obsidian:' + name, (event, ...args) => {
    const frame = event.senderFrame;
    if (!mainWindow || event.sender !== mainWindow.webContents || !frame ||
        frame !== event.sender.mainFrame || !trustedDocument(frame.url)) throw new Error('Запрещённый источник команды.');
    return handler(...args);
  });
}

function settings() { return store.read().settings; }

const clientsRoot = () => library.scopedDirectory(settings().installDir, ['clients'], true);
const horizonRoot = () => library.scopedDirectory(settings().installDir, ['rust', 'horizon'], true);

async function getCatalog(url, refresh = false) {
  if (!refresh && catalog?.url === url) return catalog;
  let request = catalogRequests.get(url);
  if (!request) {
    const warnings = [];
    request = packs.loadCatalog(url, cacheDir, message => warnings.push(message)).then(items => {
      catalog = { url, packs: items, warnings };
      return catalog;
    }).finally(() => catalogRequests.delete(url));
    catalogRequests.set(url, request);
  }
  return request;
}

async function catalogDetails(preferences, refresh = false) {
  const warnings = [];
  const [authors, custom] = await Promise.allSettled([
    getCatalog(preferences.catalogUrl, refresh),
    packs.listCustomPacks(preferences.installDir, message => warnings.push(message)),
  ]);
  const items = [];
  if (authors.status === 'fulfilled') {
    items.push(...authors.value.packs);
    warnings.push(...authors.value.warnings);
  } else warnings.push(authors.reason.message);
  if (custom.status === 'fulfilled') items.push(...custom.value);
  else warnings.push(custom.reason.message);
  const statuses = await Promise.all(items.map(async pack => {
    if (pack.custom) return [pack.id, 'installed'];
    try {
      const dir = await library.scopedDirectory(preferences.installDir, ['instances', pack.id], true);
      await packs.ensureInstanceFolders(dir);
      return [pack.id, await packs.packStatus(pack, dir)];
    } catch (error) {
      warnings.push(pack.name + ' — ' + error.message);
      return [pack.id, 'update'];
    }
  }));
  return { packs: items, statuses: Object.fromEntries(statuses), warnings };
}

async function getPack(id, preferences, refresh = false) {
  if (!library.validId(id)) throw new Error('Некорректный идентификатор сборки.');
  if (packs.isCustomId(id)) return packs.getCustomPack(preferences.installDir, id);
  const pack = (await getCatalog(preferences.catalogUrl, refresh)).packs.find(item => item.id === id);
  if (!pack) throw new Error('Сборка отсутствует в текущем каталоге.');
  return pack;
}

async function withTask(kind, packId, action) {
  if (profileTask) throw new Error('Дождитесь завершения изменения профиля.');
  if (task) throw new Error('Дождитесь завершения текущей операции.');
  if (game) throw new Error('Закройте запущенную игру, чтобы изменить её файлы.');
  task = { kind, packId };
  let lastSent = 0, lastPhase = '';
  const report = update => {
    const phase = String(update.phase || kind);
    const percent = Math.max(0, Math.min(100, Number(update.percent) || 0));
    activity = { phase, message: String(update.message || ''), percent, speedMbps: Math.max(0, Number(update.speedMbps) || 0), packId,
      ...(kind.startsWith('horizon') ? { subject: 'Horizon (Rust)' } : kind.startsWith('native') ? { subject: 'Rust-клиент' } : kind.startsWith('community') ? { subject: 'Сборки игроков' } :
        kind.startsWith('client') ? { subject: 'Автономные клиенты' } : {}) };
    if (Date.now() - lastSent >= 90 || phase !== lastPhase || percent === 100) {
      emit('progress', activity);
      lastSent = Date.now();
      lastPhase = phase;
    }
  };
  let failure;
  try { return await action(report); }
  catch (error) {
    failure = typeof error?.message === 'string' && error.message ? error.message.slice(0, 1200) : 'Операция не завершена.';
    throw error;
  } finally {
    task = null;
    activity = null;
    emit('task-end', { kind, packId, ok: failure === undefined, ...(failure && { message: failure }) });
    quitIfIdle();
  }
}

function quitIfIdle() {
  if (!mainWindow && !task && !game && !profileTask && process.platform !== 'darwin') app.quit();
}

async function installOrPlay(id, play) {
  return withTask(play ? 'launch' : 'install', id, async report => {
    const preferences = settings();
    report({ phase: 'catalog', message: 'Проверяем каталог сборок', percent: 0 });
    const pack = await getPack(id, preferences, true);
    const instanceDir = await library.scopedDirectory(preferences.installDir, ['instances', pack.id], !pack.custom);
    if (!instanceDir) throw new Error('Пользовательская сборка больше недоступна.');
    if (play && !pack.custom && await packs.packStatus(pack, instanceDir) === 'update') {
      return { status: 'update', packId: id };
    }
    await packs.installPack(pack, instanceDir, cacheDir, report);
    if (!play) return { packId: id, status: 'installed' };
    report({ phase: 'profile', message: 'Подготавливаем игровой профиль', percent: 0 });
    return startGame(pack, instanceDir, preferences, report);
  });
}

async function startGame(pack, instanceDir, preferences, report) {
  const account = await accounts.forLaunch();
  try { await profiles.syncOffline(account); }
  catch (error) {
    if (error?.code) throw new Error('Не удалось применить скин. Проверьте доступ к папке лаунчера и экземпляров.');
    throw error;
  }
  const gameRoot = await library.scopedDirectory(preferences.installDir, ['shared'], true);
  const session = { packId: pack.id };
  let exited = false;
  const result = await runtime.launchGame({
    pack, instanceDir, gameRoot, runtimeDir, settings: preferences, account, onProgress: report,
    onExit(exit) {
      exited = true;
      if (game === session) game = null;
      emit('game-exit', { ...exit, packId: pack.id });
      quitIfIdle();
    },
  });
  if (!exited) {
    game = Object.assign(session, result);
    report({ phase: 'running', message: 'Minecraft запущен', percent: 100 });
  }
  return result;
}

function javaMajor(major) {
  if (major !== 17 && major !== 21) throw new Error('Выберите Java 17 или Java 21.');
  return major;
}

async function showPath(target) {
  const failure = await shell.openPath(target);
  if (failure) throw new Error('Операционная система не смогла открыть файл или папку.');
}

async function saveInstance(id, draft) {
  if (!draft || typeof draft !== 'object' || !['vanilla', 'fabric', 'forge'].includes(draft.loader)) {
    throw new Error('Проверьте параметры сборки.');
  }
  const { installDir } = settings();
  const previous = id === null ? null : await packs.getCustomPack(installDir, id);
  const gameRoot = await library.scopedDirectory(installDir, ['shared'], true);
  if (previous?.mcVersion !== draft.mcVersion) {
    const versions = await runtime.listVersions(gameRoot);
    if (!versions.some(row => row.id === draft.mcVersion)) throw new Error('Выберите версию Minecraft из манифеста Mojang.');
  }
  if (draft.loader !== 'vanilla' && (draft.mcVersion !== previous?.mcVersion || draft.loader !== previous?.loader ||
      draft.loaderVersion !== previous?.loaderVersion)) {
    const loaders = await runtime.listLoaderVersions(draft.loader, draft.mcVersion, gameRoot);
    if (!loaders.includes(draft.loaderVersion)) throw new Error('Выберите совместимую версию загрузчика.');
  }
  draft = { ...draft, cover: coverPicker.resolve(draft.cover) };
  return previous ? packs.updateCustomPack(installDir, id, draft) : packs.createCustomPack(installDir, draft);
}

function playerCatalog() {
  if (!communityService) {
    const { openCommunityService } = require('../dist/services/communityService.js');
    const { validateCommunityManifest } = require('./community-manifest.mjs');
    communityService = openCommunityService(app.getPath('userData'), path.resolve(__dirname, '..'), validateCommunityManifest)
      .catch(error => { communityService = null; throw error; });
  }
  return communityService;
}

async function listContent(id, kind) {
  const preferences = settings();
  await getPack(id, preferences);
  return content.listContent(preferences.installDir, id, kind, packs.managedPaths);
}
function importContent(id, kind) {
  return withTask('content', id, async () => {
    const preferences = settings();
    await getPack(id, preferences);
    const format = formatFor(kind);
    const titles = { mod: 'Импорт модов', resourcepack: 'Импорт ресурспаков', shader: 'Импорт шейдеров' };
    const result = await dialog.showOpenDialog(mainWindow, {
      title: titles[kind], filters: [{ name: kind === 'mod' ? 'Моды Minecraft' : 'ZIP', extensions: [format.extension.slice(1)] }],
      properties: ['openFile', 'multiSelections'],
    });
    return result.canceled ? content.listContent(preferences.installDir, id, kind, packs.managedPaths) :
      content.importContent(preferences.installDir, id, kind, result.filePaths, packs.managedPaths);
  });
}
function installContent(id, kind, projectId) {
  return withTask('content', id, async report => {
    const preferences = settings();
    return content.installContent(preferences.installDir, await getPack(id, preferences), kind, projectId, cacheDir, packs.managedPaths, report);
  });
}
function removeContent(id, kind, fileId) {
  return withTask('content', id, async () => {
    const preferences = settings();
    await getPack(id, preferences);
    return content.removeContent(preferences.installDir, id, kind, fileId, packs.managedPaths);
  });
}
async function openContentFolder(id, kind) {
  const preferences = settings();
  await getPack(id, preferences);
  return showPath(await library.scopedDirectory(preferences.installDir, ['instances', id, formatFor(kind).folder], true));
}

function registerCommands() {
  bind('bootstrap', async () => {
    const preferences = settings();
    const [packResult, shotResult] = await Promise.allSettled([catalogDetails(preferences), gallery.list(preferences.installDir)]);
    const warnings = [...store.warnings];
    let details;
    if (packResult.status === 'fulfilled') {
      details = packResult.value;
      warnings.push(...details.warnings);
    }
    else {
      warnings.push(packResult.reason.message);
      details = { packs: [], statuses: {} };
    }
    if (shotResult.status === 'rejected') warnings.push(shotResult.reason.message);
    return { ...details, settings: preferences, account: accounts.public(), system: { totalRamGb },
      screenshots: shotResult.status === 'fulfilled' ? shotResult.value : [], activity, game, warnings, launcherVersion: app.getVersion() };
  });

  bind('refreshCatalog', (refresh = true) => catalogDetails(settings(), refresh !== false));
  bind('saveSettings', async patch => {
    const valid = validateSettings(patch, storagePolicy);
    const before = settings();
    const storageChange = ['catalogUrl', 'installDir'].some(key => key in valid && valid[key] !== before[key]);
    const save = async () => {
      if ('catalogUrl' in valid && valid.catalogUrl !== before.catalogUrl) await getCatalog(valid.catalogUrl, true);
      return (await store.update(current => ({ ...current, settings: { ...current.settings, ...valid } }))).settings;
    };
    return storageChange ? withTask('settings', null, save) : save();
  });
  bind('chooseDirectory', async () => {
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: 'Папка библиотеки Minecraft', defaultPath: settings().installDir, properties: ['openDirectory', 'createDirectory'],
    });
    return selection.canceled ? null : validateSettings({ installDir: selection.filePaths[0] }, storagePolicy).installDir;
  });
  bind('chooseJava', async () => {
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: 'Исполняемый файл Java', properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: 'Java', extensions: ['exe'] }] } : {}),
    });
    return selection.canceled ? null : selection.filePaths[0];
  });
  bind('findJava', async major => {
    javaMajor(major);
    const preferences = settings();
    const root = await library.scopedDirectory(preferences.installDir, ['shared']);
    return runtime.findJava(major, preferences.javaPath || undefined, root || undefined, runtimeDir);
  });
  bind('installJava', major => withTask('java', null, async report => {
    javaMajor(major);
    const root = await library.scopedDirectory(settings().installDir, ['shared'], true);
    return runtime.installJava(major, root, report, runtimeDir);
  }));

  const changeProfile = async action => {
    if (profileTask || task) throw new Error('Дождитесь завершения текущей операции.');
    profileTask = true;
    try { return await action(); }
    catch (error) {
      // Native filesystem failures must not expose user paths in IPC errors or Electron logs.
      if (error?.code) throw new Error('Не удалось сохранить данные профиля. Проверьте доступ к папке лаунчера и экземпляров.');
      throw error;
    } finally { profileTask = false; quitIfIdle(); }
  };
  bind('setOffline', name => changeProfile(() => accounts.setOffline(name)));
  bind('chooseAvatar', () => changeProfile(() => profiles.chooseAvatar(dialog, mainWindow)));
  bind('resetAvatar', () => changeProfile(() => profiles.resetAvatar()));
  bind('chooseSkin', () => changeProfile(() => profiles.chooseSkin(dialog, mainWindow)));
  bind('resetSkin', () => changeProfile(() => profiles.resetSkin()));
  bind('setSkinModel', model => changeProfile(() => profiles.setSkinModel(model)));

  bind('install', id => installOrPlay(id, false));
  bind('launch', id => installOrPlay(id, true));
  bind('chooseCover', () => coverPicker.choose(dialog, mainWindow));
  bind('createInstance', draft => withTask('instance', null, () => saveInstance(null, draft)));
  bind('editInstance', (id, draft) => withTask('instance', id, () => {
    if (!packs.isCustomId(id)) throw new Error('Выберите пользовательскую сборку.');
    return saveInstance(id, draft);
  }));
  bind('deleteInstance', id => withTask('instance', id, () =>
    packs.deleteCustomPack(settings().installDir, id, dir => shell.trashItem(dir))));
  bind('listVersions', async () => runtime.listVersions(await library.scopedDirectory(settings().installDir, ['shared'], true)));
  bind('listLoaderVersions', async (loader, version) =>
    runtime.listLoaderVersions(loader, version, await library.scopedDirectory(settings().installDir, ['shared'], true)));

  const searchContent = async (id, kind, query, offset) => content.searchContent(await getPack(id, settings()), kind, query, offset);
  bind('searchContent', searchContent);
  bind('installContent', installContent);
  bind('listContent', listContent);
  bind('importContent', importContent);
  bind('removeContent', removeContent);
  bind('openContentFolder', openContentFolder);
  bind('searchModrinth', (id, query, offset) => searchContent(id, 'mod', query, offset));
  bind('installModrinth', (id, projectId) => installContent(id, 'mod', projectId));
  bind('listMods', id => listContent(id, 'mod'));
  bind('importMods', id => importContent(id, 'mod'));
  bind('toggleMod', (id, modId, enabled) => withTask('mods', id, async () => {
    const preferences = settings();
    await getPack(id, preferences);
    return library.toggleMod(preferences.installDir, id, modId, enabled, packs.managedPaths);
  }));
  bind('removeMod', (id, modId) => removeContent(id, 'mod', modId));
  bind('openModsFolder', id => openContentFolder(id, 'mod'));
  bind('listNativeClients', async () => nativeClients.listNativeClients(await clientsRoot()));
  bind('importNativeClient', kind => withTask('native-import', null, async report => {
    if (!['exe', 'zip', 'folder'].includes(kind)) throw new Error('Выберите .exe, .zip или папку клиента.');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Импортировать нативный клиент', properties: [kind === 'folder' ? 'openDirectory' : 'openFile'],
      ...(kind !== 'folder' && { filters: [{ name: kind.toUpperCase(), extensions: [kind] }] }),
    });
    if (result.canceled) return null;
    report({ phase: 'extract', message: 'Импортируем клиент', percent: 0 });
    return nativeClients.importNativeClient(await clientsRoot(), result.filePaths[0]);
  }));
  bind('launchNativeClient', id => {
    if (!nativeClients.validClientId(id)) throw new Error('?Импортируем клиент?Клиент запущен.');
    return withTask('native-launch', 'native.' + id, async report => {
      const session = { packId: 'native.' + id };
      let exited = false;
      const result = await nativeClients.launchNativeClient(await clientsRoot(), id, {
        onExit(exit) {
          exited = true;
          if (game === session) game = null;
          emit('game-exit', { ...exit, packId: session.packId });
          quitIfIdle();
        },
      });
      if (!exited) {
        game = Object.assign(session, result);
        report({ phase: 'running', message: 'Клиент запущен', percent: 100 });
      }
      return { ...result, packId: session.packId };
    });
  });
  bind('removeNativeClient', id => withTask('native-remove', null, async () => {
    const root = await clientsRoot();
    await shell.trashItem(await nativeClients.nativeClientDirectory(root, id));
    return nativeClients.listNativeClients(root);
  }));
  bind('openNativeClientFolder', async id => showPath(await nativeClients.nativeClientDirectory(await clientsRoot(), id)));
  bind('horizonStatus', async () => horizon.horizonStatus(await horizonRoot(), horizonTarget()));
  bind('horizonSettings', async () => horizonSettings.readHorizonSettings(await horizonRoot()));
  bind('saveHorizonSettings', async patch => {
    if (profileTask) throw new Error('Дождитесь завершения изменения профиля.');
    if (task) throw new Error('Дождитесь завершения текущей операции.');
    if (game) throw new Error('Закрой Horizon перед сохранением, иначе игра перезапишет файлы при выходе.');
    task = { kind: 'horizon-settings', packId: 'horizon' };
    try { return await horizonSettings.writeHorizonSettings(await horizonRoot(), patch); }
    finally { task = null; quitIfIdle(); }
  });
  bind('openHorizonGameFolder', async () => {
    const directory = await library.scopedDirectory(settings().installDir, ['rust', 'horizon', 'game']);
    if (!directory) throw new Error('Папка game ещё не создана. Запусти Horizon один раз.');
    await showPath(directory);
  });
  bind('installHorizon', () => withTask('horizon-install', null, async report => {
    const preferences = settings();
    const root = await library.scopedDirectory(preferences.installDir, ['rust', 'horizon'], true);
    const gameRoot = await library.scopedDirectory(preferences.installDir, ['shared'], true);
    const target = horizonTarget();
    await horizon.installHorizon({ root, gameRoot, runtimeDir, settings: preferences, report, target });
    return horizon.horizonStatus(root, target);
  }));
  bind('launchHorizon', () => withTask('horizon-launch', 'horizon', async report => {
    const session = { packId: 'horizon' };
    let exited = false;
    const result = await horizon.launchHorizon(await horizonRoot(), {
      settings: settings(), name: accounts.public().name, target: horizonTarget(),
      onExit(exit) {
        exited = true;
        if (game === session) game = null;
        emit('game-exit', { ...exit, packId: session.packId });
        quitIfIdle();
      },
    });
    if (!exited) {
      game = Object.assign(session, result);
      report({ phase: 'running', message: 'Horizon запущен', percent: 100 });
    }
    return { ...result, packId: session.packId };
  }));
  bind('openHorizonFolder', async () => showPath(await horizonRoot()));
  bind('horizonRegistry', options => horizonContent.loadHorizonRegistry(options));
  bind('horizonContentStatus', async () => horizonContent.horizonContentStatus(await horizonRoot()));
  bind('installHorizonContent', request => withTask('horizon-content', null, async report => {
    report({ phase: 'horizon-content', message: 'Скачиваем контент Horizon', percent: 0 });
    const result = await horizonContent.installHorizonContent(await horizonRoot(), request, { requiredBuild: horizonTarget()?.build });
    report({ phase: 'horizon-content', message: 'Контент Horizon установлен', percent: 100 });
    return result;
  }));
  bind('removeHorizonContent', request => withTask('horizon-content', null, async report => {
    report({ phase: 'horizon-content', message: 'Удаляем контент Horizon', percent: 0 });
    const result = await horizonContent.removeHorizonContent(await horizonRoot(), request);
    report({ phase: 'horizon-content', message: 'Контент Horizon удалён', percent: 100 });
    return result;
  }));
  bind('listCustomVersions', async () => {
    const root = await library.scopedDirectory(settings().installDir, ['shared'], true);
    return customVersions.listCustomVersions(root);
  });
  bind('importCustomVersion', kind => withTask('client-import', null, async report => {
    if (kind !== 'zip' && kind !== 'folder') throw new Error('Выберите ZIP или папку клиента.');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: kind === 'zip' ? 'Импортировать ZIP клиента' : 'Выбрать папку клиента',
      properties: [kind === 'zip' ? 'openFile' : 'openDirectory'],
      ...(kind === 'zip' && { filters: [{ name: 'ZIP клиента', extensions: ['zip'] }] }),
    });
    if (result.canceled) return null;
    report({ phase: 'extract', message: 'Проверяем и импортируем клиент', percent: 0 });
    const root = await library.scopedDirectory(settings().installDir, ['shared'], true);
    const client = await customVersions.importCustomVersion(root, result.filePaths[0]);
    report({ phase: 'ready', message: 'Клиент импортирован', percent: 100 });
    return client;
  }));
  bind('launchCustomVersion', id => withTask('client-launch', null, async report => {
    const preferences = settings();
    const root = await library.scopedDirectory(preferences.installDir, ['shared'], true);
    const client = await customVersions.getCustomVersion(root, id);
    const pack = customVersions.customVersionPack(client);
    const instanceDir = await library.scopedDirectory(preferences.installDir, ['instances', pack.id], true);
    const result = await startGame(pack, instanceDir, preferences, report);
    return { ...result, packId: pack.id };
  }));
  bind('listCommunity', async offset => (await playerCatalog()).fetchApprovedPacks(offset));
  bind('previewPublication', id => withTask('community-export', id, async report => {
    const { installDir } = settings();
    const author = accounts.public().name;
    const service = await playerCatalog();
    const { manifest, unrecognized } = await community.previewCommunityManifest({ installDir, id, author, description: '', report });
    const token = randomUUID();
    publication = { token, installDir, manifest, unrecognized };
    const counts = { mod: 0, resourcepack: 0, shader: 0 };
    for (const file of manifest.files) counts[file.type]++;
    return { token, counts, unrecognized, author, mode: service.mode };
  }));
  bind('publishCommunity', (token, description, omitUnrecognized) => withTask('community-publish', null, async () => {
    let account = null;
    try {
      const { name, type } = accounts.public();
      // Local profile images and metadata never cross the publication boundary.
      account = { name, type };
    } catch { /* Optional publication telemetry must not block sending. */ }
    if (!publication || publication.token !== token || publication.installDir !== settings().installDir ||
        (account && publication.manifest.author !== account.name)) throw Error('Откройте окно публикации заново.');
    if (typeof description !== 'string' || !description.trim()) throw Error('Введите описание сборки.');
    if (publication.unrecognized.length && omitUnrecognized !== true) throw Error('Подтвердите исключение файлов без версии Modrinth.');
    const service = await playerCatalog();
    await service.submitPackForReview({ ...publication.manifest, description: description.trim() }, account);
    publication = null;
  }));
  bind('installCommunity', id => withTask('community-install', null, async report => {
    report({ phase: 'community', percent: 0, message: 'Получаем манифест сборки игрока' });
    const entry = await (await playerCatalog()).get(id);
    return community.installCommunityPack({ manifest: entry.manifest, settings: settings(), cacheDir, runtimeDir, report });
  }));
  bind('listScreenshots', () => gallery.list(settings().installDir));
  bind('openScreenshotsFolder', async id => {
    const preferences = settings();
    const packId = id ?? (await catalogDetails(preferences)).packs[0]?.id;
    if (packId) await getPack(packId, preferences);
    const parts = packId ? ['instances', packId, 'screenshots'] : ['instances'];
    return showPath(await library.scopedDirectory(preferences.installDir, parts, true));
  });
  bind('openScreenshot', async id => showPath((await gallery.lookup(id, settings().installDir)).file));
  bind('removeScreenshot', async id => {
    const dir = settings().installDir;
    await shell.trashItem((await gallery.lookup(id, dir)).file);
    return gallery.list(dir);
  });
  bind('launcherUpdate', () => launcherUpdater.state());
  bind('checkLauncherUpdate', () => launcherUpdater.check());
  bind('downloadLauncherUpdate', () => withTask('launcher-update', null, () => launcherUpdater.download()));
  bind('installLauncherUpdate', () => launcherUpdater.install());
  bind('dismissLauncherUpdate', version => launcherUpdater.dismiss(version));
  bind('windowControl', action => {
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    else if (action === 'close') mainWindow.close();
    else throw new Error('Неизвестная команда окна.');
  });
}

function configureSession() {
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const connect = dev ? `'self' ${dev.origin} ${dev.protocol === 'https:' ? 'wss:' : 'ws:'}//${dev.host}` : "'self'";
  const csp = [
    "default-src 'self'", `script-src 'self'${dev ? " 'unsafe-inline'" : ''}`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:* obsidian-shot: obsidian-cover:", "font-src 'self' data:",
    `connect-src ${connect}`, "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, done) => {
    if (details.resourceType !== 'mainFrame' || !trustedDocument(details.url)) return done({});
    done({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
  protocol.handle('obsidian-cover', request => coverResponse(request, settings().installDir, coverPicker));
  protocol.handle('obsidian-shot', async request => {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.hostname !== 'image' || !/^\/[0-9a-f]{64}$/.test(url.pathname)) return new Response(null, { status: 404 });
    try {
      const shot = await gallery.lookup(url.pathname.slice(1), settings().installDir);
      const stream = fs.createReadStream(shot.file);
      request.signal?.addEventListener('abort', () => stream.destroy(), { once: true });
      return new Response(Readable.toWeb(stream), { headers: { 'Content-Type': shot.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
    } catch { return new Response(null, { status: 404 }); }
  });
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const icon = app.isPackaged
    ? path.join(process.resourcesPath, 'art', process.platform === 'win32' ? 'obsidian.ico' : 'obsidian.png')
    : path.join(__dirname, '..', dev ? 'public' : 'dist', 'art', 'obsidian.png');
  const win = new BrowserWindow({
    title: 'Obsidian Launcher', frame: false, show: false, autoHideMenuBar: true,
    width: Math.min(1440, area.width), height: Math.min(900, area.height), minWidth: 780, minHeight: 560,
    ...(fs.existsSync(icon) ? { icon } : {}),
    backgroundColor: '#0b0b10', webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
    },
  });
  mainWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guard = (event, target) => {
    const url = typeof target === 'string' ? target : (event.url ?? target?.url);
    if (!trustedDocument(url)) event.preventDefault();
  };
  win.webContents.on('will-navigate', guard);
  win.webContents.on('will-redirect', guard);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  return dev ? win.loadURL(dev.href) : win.loadFile(indexPath);
}

function startupError(error) {
  dialog.showErrorBox('Не удалось открыть Obsidian Launcher', String(error.message || error));
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow && app.isReady() && startupReady) {
      createWindow().catch(startupError);
      return;
    }
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
  });
  app.whenReady().then(async () => {
    store = await createStore(userDir, storagePolicy);
    await removeLegacyModCopies(settings().installDir);
    app.setAppLogsPath(path.join(userDir, 'logs'));
    cacheDir = path.join(userDir, 'cache');
    accounts = new AccountManager(store);
    if (store.read().account?.vault) await accounts.commit(accounts.offlineName, accounts.revision);
    profiles = new ProfileManager({ userDir, store, accounts, nativeImage,
      getInstallDir: () => settings().installDir });
    accounts.profiles = profiles;
    await profiles.initialize();
    configureSession();
    registerCommands();
    startupReady = true;
    await createWindow();
    launcherUpdater.start();
    app.on('activate', () => { if (!mainWindow) createWindow().catch(startupError); });
  }).catch(startupError);
  app.on('window-all-closed', quitIfIdle);
}
