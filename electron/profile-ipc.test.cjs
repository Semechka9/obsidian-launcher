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
const { encodePng, decodePng } = require('./profile-images.cjs');

function png(width, height) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 120;
    pixels[i + 1] = 80;
    pixels[i + 2] = 160;
    pixels[i + 3] = 255;
  }
  return encodePng(width, height, pixels);
}

async function launcherFixture(t, account) {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'obsidian-profile-ipc-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), parent);
    assert.match(path.basename(dir), /^obsidian-profile-ipc-/);
    await fs.rm(dir, { recursive: true, force: true });
  });
  if (account) await fs.writeFile(path.join(dir, 'launcher-state.json'), JSON.stringify({ version: 1, settings: {}, account }));
  const channels = new Map();
  const selections = [];
  const processed = [];
  let window, quitCount = 0, dialogCount = 0, ready, failed;
  const started = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, isReady: () => true,
    getVersion: () => '1.0.0',
    setName() {}, setAppUserModelId() {}, setAppLogsPath() {}, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getPath: () => dir, quit() { quitCount++; },
  });
  class TestWindow extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, isDestroyed: () => false, send() {},
      });
    }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; ready(); }
    isDestroyed() { return false; }
    close() { this.emit('closed'); app.emit('window-all-closed'); }
  }
  const avatar = png(128, 128);
  const image = {
    isEmpty: () => false, getSize: () => ({ width: 64, height: 64 }),
    crop(rect) { processed.push(['crop', rect]); return image; },
    resize(size) { processed.push(['resize', size]); return image; },
    toPNG: () => avatar,
  };
  const electron = {
    app, BrowserWindow: TestWindow,
    ipcMain: { handle: (name, handler) => channels.set(name, handler) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    nativeImage: { createFromBuffer(bytes) { processed.push(['decode', bytes]); return image; } },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onHeadersReceived() {} } } },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }) },
    dialog: {
      showErrorBox(_title, message) { failed(new Error(message)); },
      async showOpenDialog(owner, options) {
        assert.equal(owner, window);
        assert.deepEqual(options.properties, ['openFile']);
        dialogCount++;
        assert.ok(selections.length, 'A test must supply a native dialog result');
        const selection = selections.shift();
        return typeof selection === 'function' ? selection(options) : selection;
      },
    },
  };
  const file = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(file);
  // AccountManager, ProfileManager and createStore are real. Only the OS boundary
  // and unrelated catalog lookup are substituted; all commands use the real bind().
  const mocks = { electron, './packs/index.cjs': {
    ...localRequire('./packs/index.cjs'), loadCatalog: async () => [], listCustomPacks: async () => [],
  } };
  compileFunction(await fs.readFile(file, 'utf8'), ['require', '__dirname', 'process'], { filename: file })(
    name => mocks[name] || localRequire(name), __dirname,
    { ...process, env: { ...process.env, VITE_DEV_SERVER_URL: '', ELECTRON_RENDERER_URL: '' }, resourcesPath: path.join(dir, 'resources') });
  await started;
  const invoke = async (name, ...args) => channels.get('obsidian:' + name)(
    { sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  return { dir, channels, selections, processed, avatar, invoke, window,
    dialogCount: () => dialogCount, quitCount: () => quitCount };
}

test('startup clears an old account vault while retaining the offline name and profile metadata', async t => {
  const { offlineProfile } = require('./account.cjs');
  const offline = offlineProfile('Player42');
  const profiles = { [offline.uuid]: { avatar: 'avatar.png' } };
  const f = await launcherFixture(t, { offlineName: offline.name, vault: 'old-encrypted-session', profiles });
  const current = (await f.invoke('bootstrap')).account;
  assert.equal(current.type, 'offline');
  assert.equal(current.name, offline.name);
  assert.equal(current.uuid, offline.uuid);
  const saved = JSON.parse(await fs.readFile(path.join(f.dir, 'launcher-state.json'), 'utf8'));
  assert.deepEqual(saved.account, { offlineName: offline.name, vault: null, profiles });
});

test('profile IPC enforces the trusted window and returns persisted accounts for all five media commands', async t => {
  const f = await launcherFixture(t);
  for (const name of ['chooseAvatar', 'resetAvatar', 'chooseSkin', 'resetSkin', 'setSkinModel']) {
    const handler = f.channels.get('obsidian:' + name);
    assert.equal(typeof handler, 'function');
    assert.throws(() => handler({ sender: {}, senderFrame: f.window.webContents.mainFrame }, 'slim'), /Запрещённый источник/);
    assert.throws(() => handler({ sender: f.window.webContents, senderFrame: { url: 'https://example.invalid' } }, 'slim'), /Запрещённый источник/);
    const frame = f.window.webContents.mainFrame;
    const trustedUrl = frame.url;
    frame.url = 'https://example.invalid';
    try { assert.throws(() => handler({ sender: f.window.webContents, senderFrame: frame }, 'slim'), /Запрещённый источник/); }
    finally { frame.url = trustedUrl; }
  }
  assert.equal(f.dialogCount(), 0);
  const initial = await f.invoke('setOffline', 'Player42');
  const stateFile = path.join(f.dir, 'launcher-state.json');
  const before = await fs.readFile(stateFile, 'utf8');
  f.selections.push({ canceled: true, filePaths: [] });
  assert.deepEqual(await f.invoke('chooseAvatar'), initial);
  assert.equal(await fs.readFile(stateFile, 'utf8'), before);
  assert.equal(f.processed.length, 0);

  const source = path.join(f.dir, 'chosen.png');
  const original = png(64, 32);
  await fs.writeFile(source, original);
  f.selections.push({ canceled: false, filePaths: [source] });
  const withAvatar = await f.invoke('chooseAvatar');
  assert.equal(withAvatar.customAvatar, true);
  assert.equal(withAvatar.avatarUrl, 'data:image/png;base64,' + f.avatar.toString('base64'));
  assert.ok(Buffer.byteLength(withAvatar.avatarUrl) <= 64 * 1024);
  assert.deepEqual(await fs.readFile(path.join(f.dir, 'profiles', initial.uuid, 'avatar.png')), f.avatar);
  assert.deepEqual(f.processed.map(([operation]) => operation), ['decode', 'crop', 'resize']);
  assert.deepEqual((await f.invoke('bootstrap')).account, withAvatar);

  f.selections.push({ canceled: false, filePaths: [source] });
  const withSkin = await f.invoke('chooseSkin');
  assert.equal(withSkin.customSkin, true);
  assert.equal(withSkin.skinModel, 'classic');
  assert.equal(withSkin.avatarUrl, withAvatar.avatarUrl);
  const skinPreview = decodePng(Buffer.from(withSkin.skinUrl.slice(22), 'base64'));
  assert.deepEqual([skinPreview.width, skinPreview.height], [64, 64]);
  assert.deepEqual(await fs.readFile(path.join(f.dir, 'profiles', initial.uuid, 'skin.png')), original);
  const slim = await f.invoke('setSkinModel', 'slim');
  assert.equal(slim.skinModel, 'slim');
  assert.equal((await f.invoke('bootstrap')).account.skinModel, 'slim');
  const metadata = JSON.parse(await fs.readFile(stateFile, 'utf8')).account.profiles[initial.uuid];
  assert.equal(metadata.avatar, 'avatar.png');
  assert.equal(metadata.skin.model, 'slim');

  const noAvatar = await f.invoke('resetAvatar');
  assert.equal(noAvatar.customAvatar, undefined);
  assert.equal(noAvatar.avatarUrl, 'https://mc-heads.net/avatar/Player42/64');
  assert.equal(noAvatar.customSkin, true);
  const noSkin = await f.invoke('resetSkin');
  assert.equal(noSkin.customSkin, undefined);
  assert.equal(noSkin.skinUrl, 'https://mc-heads.net/skin/Player42');
  assert.deepEqual((await f.invoke('bootstrap')).account, noSkin);
  assert.deepEqual(JSON.parse(await fs.readFile(stateFile, 'utf8')).account.profiles[initial.uuid], {});
});

test('a native profile dialog holds the IPC operation lock and keeps the process alive until completion', async t => {
  const f = await launcherFixture(t);
  await f.invoke('setOffline', 'Player42');
  const source = path.join(f.dir, 'avatar.png');
  await fs.writeFile(source, png(64, 64));
  let opened, release;
  const entered = new Promise(resolve => { opened = resolve; });
  const selection = new Promise(resolve => { release = resolve; });
  f.selections.push(() => { opened(); return selection; });
  const action = f.invoke('chooseAvatar');
  await entered;
  await assert.rejects(f.invoke('chooseAvatar'), /текущей операции/);
  await assert.rejects(f.invoke('chooseSkin'), /текущей операции/);
  await assert.rejects(f.invoke('launch', 'demo'), /изменения профиля/);
  assert.equal(f.dialogCount(), 1);
  f.window.close();
  assert.equal(f.quitCount(), 0);
  release({ canceled: false, filePaths: [source] });
  const next = await action;
  assert.equal(next.customAvatar, true);
  assert.equal(next.avatarUrl, 'data:image/png;base64,' + f.avatar.toString('base64'));
  assert.equal(f.quitCount(), process.platform === 'darwin' ? 0 : 1);
});
