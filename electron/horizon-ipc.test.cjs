'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { compileFunction } = require('node:vm');

test('Horizon IPC uses scoped storage, task locking and the native game lifecycle', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-horizon-ipc-'));
  t.after(async () => {
    assert.match(path.basename(dir), /^obsidian-horizon-ipc-/);
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const channels = new Map(), events = [], opened = [];
  let window, ready, rejectStartup, onExit, releaseInstall, beginInstall, releaseContent, beginContent;
  let quitCount = 0, installed = false, immediateExit = false, statusCalls = 0, launchCalls = 0, contentFailure = false;
  let contentInstalled = false;
  const contentCalls = [];
  const settingsCalls = [];
  let settingsGate;
  const startup = new Promise((resolve, reject) => { ready = resolve; rejectStartup = reject; });
  const installStarted = new Promise(resolve => { beginInstall = resolve; });
  const installGate = new Promise(resolve => { releaseInstall = resolve; });
  const contentStarted = new Promise(resolve => { beginContent = resolve; });
  const contentGate = new Promise(resolve => { releaseContent = resolve; });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, isReady: () => true, requestSingleInstanceLock: () => true,
    getVersion: () => '1.0.0',
    setName() {}, setAppUserModelId() {}, setAppLogsPath() {},
    whenReady: () => Promise.resolve(), getPath: () => dir, quit() { quitCount++; },
  });
  class TestWindow extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, isDestroyed: () => false,
        send(name, payload) { events.push([name, payload]); },
      });
    }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; ready(); }
    isDestroyed() { return false; }
    close() { this.emit('closed'); app.emit('window-all-closed'); }
  }
  const root = path.join(dir, 'library', 'rust', 'horizon');
  const horizon = {
    async horizonStatus(value) {
      statusCalls++;
      assert.equal(value, root);
      return { version: 'nightly-2026-11-20-0a875da', installed, prepared: installed, sizeBytes: 42,
        updateAvailable: false, installedVersion: installed ? 'nightly-2026-11-20-0a875da' : null };
    },
    async installHorizon(options) {
      assert.equal(options.root, root);
      assert.equal(options.gameRoot, path.join(dir, 'library', 'shared'));
      assert.equal(options.runtimeDir, path.join(dir, 'runtime'));
      assert.equal(options.settings.installDir, path.join(dir, 'library'));
      beginInstall();
      options.report({ phase: 'prepare', percent: 42, message: 'Preparing' });
      await installGate;
      installed = true;
    },
    async launchHorizon(value, options) {
      launchCalls++;
      assert.equal(value, root);
      assert.equal(options.name, 'Obsidian');
      onExit = options.onExit;
      if (immediateExit) onExit({ code: 1, signal: null, logPath: 'early.log' });
      return { pid: 1234, logPath: 'horizon.log' };
    },
  };
  const project = { id: 'test-mod', kind: 'mod', name: 'Test Mod', available: true };
  const installResult = { id: 'test-mod', kind: 'mod', version: '1.0', file: 'test.hmod', enabled: true };
  const horizonContent = {
    async loadHorizonRegistry(options) {
      contentCalls.push(['registry', options]);
      return [project];
    },
    async horizonContentStatus(value) {
      assert.equal(value, root);
      contentCalls.push(['status', value]);
      return { installedIds: contentInstalled ? ['test-mod'] : [],
        files: { mods: contentInstalled ? ['test.hmod'] : [], resourcepacks: [], shaderpacks: [] },
        enabledMods: contentInstalled ? { 'test-mod': true } : {}, ledger: [] };
    },
    async installHorizonContent(value, request) {
      assert.equal(value, root);
      assert.deepEqual(request, { id: 'test-mod' });
      contentCalls.push(['install', value, request]);
      if (contentFailure) throw new Error('Не удалось скачать файл');
      beginContent();
      await contentGate;
      contentInstalled = true;
      return installResult;
    },
    async removeHorizonContent(value, request) {
      assert.equal(value, root);
      assert.deepEqual(request, { id: 'test-mod' });
      contentCalls.push(['remove', value, request]);
      contentInstalled = false;
      return { id: 'test-mod', removed: true };
    },
  };
  const file = path.join(__dirname, 'main.cjs'), localRequire = createRequire(file);
  const settingsState = { installed: true, ready: true, build: 'nightly-2026-11-20-0a875da', minecraft: '26.3',
    values: { lodDistance: 0, preset: 'custom' } };
  const mocks = {
    electron: {
      app, BrowserWindow: TestWindow, ipcMain: { handle: (name, handler) => channels.set(name, handler) },
      protocol: { registerSchemesAsPrivileged() {}, handle() {} },
      session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onHeadersReceived() {} } } },
      screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }) },
      dialog: { showErrorBox(_title, error) { rejectStartup(new Error(error)); } },
      shell: { async openPath(value) { opened.push(value); return ''; } },
    },
    './horizon.cjs': horizon,
    './horizon-settings.cjs': {
      async readHorizonSettings(value) {
        assert.equal(value, root);
        settingsCalls.push(['read']);
        return settingsState;
      },
      async writeHorizonSettings(value, patch) {
        assert.equal(value, root);
        settingsCalls.push(['write', patch]);
        if (Object.keys(patch).some(key => key !== 'lodDistance')) throw new Error('Неизвестное поле настроек.');
        if (settingsGate) await settingsGate;
        return { values: { ...settingsState.values, ...patch }, changed: true };
      },
    },
    './horizon-content.cjs': {
      createHorizonContent(options) {
        assert.deepEqual(options, { userDataPath: dir });
        return horizonContent;
      },
    },
    './packs/index.cjs': { ...localRequire('./packs/index.cjs'), loadCatalog: async () => [], listCustomPacks: async () => [] },
  };
  compileFunction(await fs.readFile(file, 'utf8'), ['require', '__dirname', 'process'], { filename: file })(
    name => mocks[name] || localRequire(name), __dirname,
    { ...process, env: { ...process.env, VITE_DEV_SERVER_URL: '', ELECTRON_RENDERER_URL: '' }, resourcesPath: path.join(dir, 'resources') });
  await startup;
  const invoke = async (name, ...args) => channels.get('obsidian:' + name)({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  for (const name of ['horizonStatus', 'installHorizon', 'launchHorizon', 'openHorizonFolder',
    'horizonSettings', 'saveHorizonSettings', 'openHorizonGameFolder',
    'horizonRegistry', 'horizonContentStatus', 'installHorizonContent', 'removeHorizonContent']) {
    assert.equal(typeof channels.get('obsidian:' + name), 'function');
    assert.throws(() => channels.get('obsidian:' + name)({ sender: {}, senderFrame: {} }), /Запрещённый источник/);
  }
  assert.equal((await invoke('horizonStatus')).installed, false);
  const installing = invoke('installHorizon');
  await installStarted;
  await assert.rejects(invoke('launchHorizon'), /текущей операции/);
  await assert.rejects(invoke('saveHorizonSettings', { lodDistance: 256 }), /текущей операции/);
  assert.ok(events.some(([name, payload]) => name === 'obsidian:progress' && payload.subject === 'Horizon (Rust)' && payload.percent === 42));
  releaseInstall();
  assert.equal((await installing).prepared, true);
  assert.ok(events.some(([name, payload]) => name === 'obsidian:task-end' && payload.kind === 'horizon-install' && payload.ok));
  const beforeContent = { statusCalls, launchCalls };
  const force = { force: true };
  assert.deepEqual(await invoke('horizonRegistry', force), [project]);
  assert.deepEqual(contentCalls[0], ['registry', force]);
  assert.deepEqual((await invoke('horizonContentStatus')).installedIds, []);
  const installingContent = invoke('installHorizonContent', { id: 'test-mod' });
  await contentStarted;
  await assert.rejects(invoke('launchHorizon'), /текущей операции/);
  await assert.rejects(invoke('installHorizon'), /текущей операции/);
  await assert.rejects(invoke('removeHorizonContent', { id: 'test-mod' }), /текущей операции/);
  assert.deepEqual((await invoke('horizonContentStatus')).installedIds, [], 'cheap content reads remain available during a download');
  assert.ok(events.some(([name, payload]) => name === 'obsidian:progress' && payload.phase === 'horizon-content' && payload.subject === 'Horizon (Rust)'));
  releaseContent();
  assert.deepEqual(await installingContent, installResult);
  assert.deepEqual((await invoke('horizonContentStatus')).installedIds, ['test-mod']);
  assert.ok(!(await invoke('bootstrap')).game, 'installing content must not launch Horizon');
  assert.ok(events.some(([name, payload]) => name === 'obsidian:task-end' && payload.kind === 'horizon-content' && payload.ok));
  assert.deepEqual(await invoke('removeHorizonContent', { id: 'test-mod' }), { id: 'test-mod', removed: true });
  assert.deepEqual((await invoke('horizonContentStatus')).installedIds, []);
  contentFailure = true;
  await assert.rejects(invoke('installHorizonContent', { id: 'test-mod' }), /Не удалось скачать файл/);
  assert.ok(events.some(([name, payload]) => name === 'obsidian:task-end' && payload.kind === 'horizon-content' && !payload.ok && payload.message === 'Не удалось скачать файл'));
  assert.deepEqual({ statusCalls, launchCalls }, beforeContent, 'content operations must not call the recursive Horizon status or launch the game');
  const beforeSettings = { statusCalls, launchCalls, events: events.length };
  assert.deepEqual(await invoke('horizonSettings'), settingsState);
  const settingsPatch = { lodDistance: 256 };
  assert.deepEqual(await invoke('saveHorizonSettings', settingsPatch), {
    values: { lodDistance: 256, preset: 'custom' }, changed: true,
  });
  assert.deepEqual(settingsCalls, [['read'], ['write', settingsPatch]]);
  await assert.rejects(invoke('saveHorizonSettings', { '../options.txt': 'changed' }), /Неизвестное поле/);
  let releaseSettings;
  settingsGate = new Promise(resolve => { releaseSettings = resolve; });
  const pendingSettings = invoke('saveHorizonSettings', settingsPatch);
  await assert.rejects(invoke('saveHorizonSettings', settingsPatch), /текущей операции/);
  await assert.rejects(invoke('launchHorizon'), /текущей операции/);
  releaseSettings();
  await pendingSettings;
  settingsGate = undefined;
  assert.deepEqual({ statusCalls, launchCalls, events: events.length }, beforeSettings,
    'settings operations must not call recursive status, launch the game or emit refresh task events');
  await assert.rejects(invoke('openHorizonGameFolder'), /Запусти Horizon один раз/);
  await fs.mkdir(path.join(root, 'game'));
  await invoke('openHorizonGameFolder', '../../');
  assert.deepEqual(opened, [path.join(root, 'game')], 'folder target is fixed and ignores caller paths');
  await invoke('openHorizonFolder');
  assert.deepEqual(opened, [path.join(root, 'game'), root]);
  assert.deepEqual(await invoke('launchHorizon'), { packId: 'horizon', pid: 1234, logPath: 'horizon.log' });
  assert.equal((await invoke('bootstrap')).game.packId, 'horizon');
  assert.deepEqual(await invoke('horizonSettings'), settingsState, 'cheap settings reads remain available while Horizon runs');
  await assert.rejects(invoke('saveHorizonSettings', settingsPatch), /Закрой Horizon перед сохранением/);
  await assert.rejects(invoke('installHorizon'), /Закройте запущенную игру/);
  await assert.rejects(invoke('installHorizonContent', { id: 'test-mod' }), /Закройте запущенную игру/);
  await assert.rejects(invoke('removeHorizonContent', { id: 'test-mod' }), /Закройте запущенную игру/);
  onExit({ code: 0, signal: null, logPath: 'horizon.log' });
  assert.equal((await invoke('bootstrap')).game, null);
  assert.ok(events.some(([name, payload]) => name === 'obsidian:game-exit' && payload.packId === 'horizon'));
  immediateExit = true;
  await invoke('launchHorizon');
  assert.equal((await invoke('bootstrap')).game, null, 'a child exiting before the launch result must not leave a stale running game');
  immediateExit = false;
  await invoke('launchHorizon');
  window.close();
  assert.equal(quitCount, 0);
  onExit({ code: 0, signal: null, logPath: 'horizon.log' });
  if (process.platform !== 'darwin') assert.equal(quitCount, 1);
});

test('preload exposes Horizon content and settings commands through the existing IPC bridge', async () => {
  let exposed;
  const invocations = [];
  const file = path.join(__dirname, 'preload.cjs');
  compileFunction(await fs.readFile(file, 'utf8'), ['require'], { filename: file })(name => {
    assert.equal(name, 'electron');
    return {
      contextBridge: { exposeInMainWorld(key, value) { assert.equal(key, 'obsidian'); exposed = value; } },
      ipcRenderer: {
        invoke: async (...args) => { invocations.push(args); return { ok: true }; },
        on() {}, removeListener() {},
      },
    };
  });
  for (const name of ['horizonRegistry', 'horizonContentStatus', 'installHorizonContent', 'removeHorizonContent',
    'horizonSettings', 'saveHorizonSettings', 'openHorizonGameFolder']) {
    assert.equal(typeof exposed[name], 'function');
  }
  await exposed.horizonRegistry({ force: true });
  await exposed.horizonContentStatus();
  await exposed.installHorizonContent({ id: 'test-mod' });
  await exposed.removeHorizonContent({ id: 'test-mod' });
  await exposed.horizonSettings();
  await exposed.saveHorizonSettings({ lodDistance: 256 });
  await exposed.openHorizonGameFolder();
  assert.deepEqual(invocations, [
    ['obsidian:horizonRegistry', { force: true }], ['obsidian:horizonContentStatus'],
    ['obsidian:installHorizonContent', { id: 'test-mod' }], ['obsidian:removeHorizonContent', { id: 'test-mod' }],
    ['obsidian:horizonSettings'], ['obsidian:saveHorizonSettings', { lodDistance: 256 }], ['obsidian:openHorizonGameFolder'],
  ]);
});
