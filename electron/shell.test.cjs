const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { EventEmitter } = require('node:events')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')
const { compileFunction } = require('node:vm')
const { createStore, validateSettings } = require('./state.cjs')
const { offlineProfile } = require('./account.cjs')
const { scopedDirectory, ScreenshotLibrary, listMods, importMods, toggleMod } = require('./library.cjs')

async function tempDirectory(t) {
  const parent = path.resolve(os.tmpdir())
  const dir = await fs.mkdtemp(path.join(parent, 'obsidian-shell-test-'))
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), parent)
    assert.match(path.basename(dir), /^obsidian-shell-test-/)
    await fs.rm(dir, { recursive: true, force: true })
  })
  return dir
}

test('offline accounts use the same name UUID as Minecraft servers', () => {
  assert.equal(offlineProfile('Notch').uuid, 'b50ad385-829d-3141-a216-7e7d7539ba7f')
  assert.notEqual(offlineProfile('Notch').uuid, offlineProfile('notch').uuid)
  assert.throws(() => offlineProfile('../Steve'))
  assert.throws(() => offlineProfile('User Name'))
})

test('atomic settings writes survive concurrent changes and preserve defaults', async t => {
  const dir = await tempDirectory(t)
  const store = await createStore(dir)
  const values = [{ ramGb: 10 }, { width: 1920, height: 1080 }, { jvmArgs: '-XX:+UseG1GC' }]
  await Promise.all(values.map(change => store.update(old => ({ ...old, settings: { ...old.settings, ...validateSettings(change) } }))))
  const saved = (await createStore(dir)).read().settings
  for (const change of values) for (const [key, value] of Object.entries(change)) assert.equal(saved[key], value)
  assert.equal(saved.installDir, path.join(dir, 'library'))
  assert.throws(() => validateSettings({ ramGb: '8' }))
  assert.throws(() => validateSettings({ catalogUrl: 'file:///tmp/pack.json' }))
  assert.throws(() => validateSettings({ javaPath: path.join(dir, 'setup.exe') }))
})

test('packaged settings confine old and new libraries to userData', async t => {
  const parent = await tempDirectory(t)
  const dir = path.join(parent, 'userData')
  const outside = path.join(parent, 'userData-other')
  const devStore = await createStore(dir)
  await devStore.update(old => ({ ...old, settings: { ...old.settings, installDir: outside, ramGb: 8 } }))
  const packaged = await createStore(dir, { packaged: true })
  assert.equal(packaged.read().settings.installDir, path.join(dir, 'library'))
  assert.equal(packaged.read().settings.ramGb, 8)
  assert.equal(packaged.warnings.length, 1)
  const policy = { userDir: dir, packaged: true }
  assert.throws(() => validateSettings({ installDir: outside }, policy), /внутри/)
  assert.throws(() => validateSettings({ installDir: path.join(dir, '..', 'escape') }, policy), /внутри/)
  await assert.rejects(packaged.update(old => ({ ...old, settings: { ...old.settings, installDir: outside } })), /внутри/)
  const nested = path.join(dir, 'games', 'library')
  await packaged.update(old => ({ ...old, settings: { ...old.settings, ...validateSettings({ installDir: nested }, policy) } }))
  assert.equal((await createStore(dir, { packaged: true })).read().settings.installDir, nested)
  assert.equal((await createStore(dir)).read().settings.installDir, nested)
})

test('packaged libraries cannot escape userData through a directory link', async t => {
  const parent = await tempDirectory(t)
  const dir = path.join(parent, 'userData')
  const outside = path.join(parent, 'outside')
  await fs.mkdir(outside)
  const store = await createStore(dir, { packaged: true })
  const link = path.join(dir, 'linked-library')
  await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(store.update(old => ({ ...old, settings: { ...old.settings, installDir: path.join(link, 'games') } })), /ссылок/)
  assert.equal(store.read().settings.installDir, path.join(dir, 'library'))
})

test('screenshot IDs only resolve inside the currently selected library', async t => {
  const dir = await tempDirectory(t)
  const folder = await scopedDirectory(dir, ['instances', 'demo', 'screenshots'], true)
  await fs.writeFile(path.join(folder, 'world.png'), 'image')
  await fs.writeFile(path.join(folder, 'notes.txt'), 'private')
  const gallery = new ScreenshotLibrary()
  const shots = await gallery.list(dir)
  assert.equal(shots.length, 1)
  assert.equal(shots[0].name, 'world.png')
  assert.equal(shots[0].url, 'obsidian-shot://image/' + shots[0].id)
  assert.equal((await gallery.lookup(shots[0].id, dir)).file, path.join(folder, 'world.png'))
  await assert.rejects(gallery.lookup(shots[0].id, path.join(dir, 'other')))
  await assert.rejects(gallery.lookup('../../notes.txt', dir))
  await assert.rejects(scopedDirectory(dir, ['instances', '..'], true))
})

test('import and toggling preserve existing and pack-managed mod files', async t => {
  const dir = await tempDirectory(t)
  const managed = async () => ['mods/core-1.0.jar']
  const modsDir = await scopedDirectory(dir, ['instances', 'demo', 'mods'], true)
  const zip = new (require('adm-zip'))()
  zip.addFile('fabric.mod.json', Buffer.from('{"schemaVersion":1,"id":"custom","version":"2.0"}'))
  const sample = zip.toBuffer()
  await fs.writeFile(path.join(modsDir, 'core-1.0.jar'), sample)
  const [core] = await listMods(dir, 'demo', managed)
  assert.equal(core.managed, true)
  const [disabled] = await toggleMod(dir, 'demo', core.id, false, managed)
  assert.equal(disabled.fileName, 'core-1.0.jar.disabled')
  assert.equal(disabled.managed, true)
  const custom = path.join(dir, 'custom-2.0.jar')
  await fs.writeFile(custom, sample)
  const broken = path.join(dir, 'broken.jar')
  await fs.writeFile(broken, sample.subarray(0, 28))
  await assert.rejects(importMods(dir, 'demo', [custom, broken], managed), /JAR/)
  assert.equal((await listMods(dir, 'demo', managed)).length, 1)
  const result = await importMods(dir, 'demo', [custom], managed)
  assert.deepEqual(result.map(mod => [mod.name, mod.managed, mod.enabled]), [['Core', true, false], ['Custom', false, true]])
  await assert.rejects(importMods(dir, 'demo', [custom], managed))
  await toggleMod(dir, 'demo', disabled.id, true, managed)
  assert.deepEqual(await fs.readFile(path.join(modsDir, 'core-1.0.jar')), sample)
})

test('desktop IPC verifies the pack before spawn and holds the operation lock through game exit', async t => {
  const dir = await tempDirectory(t)
  const channels = new Map(), events = []
  let window, onExit, installed = false, quitCount = 0
  let updateAvailable = false, catalogOffline = false
  const realPacks = require('./packs/index.cjs')
  const versions = [
    { id: '1.21.1', type: 'release', releaseTime: '2024-08-08T00:00:00Z' },
    { id: '3D Shareware v1.34', type: 'snapshot', releaseTime: '2019-04-01T00:00:00Z' },
  ]
  let ready, allowInstall, beginCleanup, finishCleanup, cleanupDone = false
  const started = new Promise(resolve => { ready = resolve })
  const installGate = new Promise(resolve => { allowInstall = resolve })
  const cleanupStarted = new Promise(resolve => { beginCleanup = resolve })
  const cleanupGate = new Promise(resolve => { finishCleanup = resolve })
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, isReady: () => true,
    getVersion: () => '1.0.0',
    setName() {}, setAppUserModelId() {}, setAppLogsPath(file) { assert.equal(file, path.join(dir, 'logs')) }, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getPath: () => dir, quit() { quitCount++ },
  })
  class TestWindow extends EventEmitter {
    constructor() {
      super()
      assert.equal(cleanupDone, true, 'Startup cleanup must finish before creating a window')
      window = this
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, isDestroyed: () => false,
        send(name, payload) { events.push([name, payload]) },
      })
    }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; ready() }
    isDestroyed() { return false }
    close() { this.emit('closed'); app.emit('window-all-closed') }
  }
  const mocks = {
    './legacy-mod-cleanup.cjs': {
      async removeLegacyModCopies(installDir) {
        assert.equal(installDir, path.join(dir, 'library'))
        beginCleanup()
        await cleanupGate
        cleanupDone = true
      },
    },
    electron: {
      app, BrowserWindow: TestWindow, ipcMain: { handle: (name, handler) => channels.set(name, handler) },
      protocol: { registerSchemesAsPrivileged() {}, handle() {} },
      session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onHeadersReceived() {} } } },
      screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }) },
      dialog: { showErrorBox(_title, error) { throw new Error(error) } },
      shell: { async trashItem(file) {
        assert.ok(realPacks.isCustomId(path.basename(file)))
        assert.equal(path.dirname(path.resolve(file)), path.join(dir, 'library', 'instances'))
        await fs.rename(file, path.join(dir, 'trashed-instance'))
      } },
    },
    './packs/index.cjs': {
      ...realPacks,
      async loadCatalog() {
        if (catalogOffline) throw Error('Каталог временно недоступен')
        return [{ id: 'demo', name: 'Demo' }]
      },
      packStatus: async () => updateAvailable ? 'update' : installed ? 'installed' : 'available',
      async installPack(pack, instanceDir, _cache, progress) {
        if (pack.custom) return realPacks.installPack(pack, instanceDir, _cache, progress)
        assert.equal(pack.id, 'demo')
        assert.equal(path.basename(instanceDir), 'demo')
        await installGate
        installed = true
        updateAvailable = false
        progress({ phase: 'verify', message: 'Проверено', percent: 100 })
      },
    },
    './runtime/index.cjs': {
      async listVersions(root) {
        assert.equal(root, path.join(dir, 'library', 'shared'))
        return versions
      },
      async listLoaderVersions(loader, mc, root) {
        assert.equal(root, path.join(dir, 'library', 'shared'))
        return loader === 'fabric' && mc === '1.21.1' ? ['0.16.14'] : []
      },
      async launchGame(options) {
        assert.ok(installed)
        assert.equal(options.account.name, 'Obsidian')
        assert.equal(options.runtimeDir, path.join(dir, 'runtime'))
        onExit = options.onExit
        return { pid: 42000, logPath: path.join(options.instanceDir, 'game.log') }
      },
    },
  }
  const file = path.join(__dirname, 'main.cjs')
  const localRequire = createRequire(file)
  compileFunction(await fs.readFile(file, 'utf8'), ['require', '__dirname', 'process'], { filename: file })(
    name => mocks[name] || localRequire(name), __dirname, { ...process, resourcesPath: path.join(dir, 'resources') })
  await cleanupStarted
  app.emit('second-instance')
  assert.equal(window, undefined, 'A second launch must wait for startup cleanup too')
  finishCleanup()
  await started
  const invoke = async (name, ...args) => channels.get('obsidian:' + name)(
    { sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args)
  for (const name of ['listCustomVersions', 'importCustomVersion', 'launchCustomVersion']) {
    assert.equal(typeof channels.get('obsidian:' + name), 'function')
  }
  assert.deepEqual(await invoke('listCustomVersions'), [])
  assert.equal((await invoke('bootstrap')).statuses.demo, 'available')
  await assert.rejects(invoke('saveSettings', { installDir: path.join(dir, '..', 'Program Files') }), /внутри/)
  assert.deepEqual(await invoke('listVersions'), versions)
  const launch = invoke('launch', 'demo')
  await assert.rejects(invoke('install', 'demo'), /текущей операции/)
  allowInstall()
  assert.equal((await launch).pid, 42000)
  assert.deepEqual(events.find(([name]) => name === 'obsidian:task-end')[1], { kind: 'launch', packId: 'demo', ok: true })
  assert.equal((await invoke('bootstrap')).game.packId, 'demo')
  await assert.rejects(invoke('install', 'demo'), /Закройте запущенную игру/)
  await invoke('windowControl', 'close')
  assert.equal(quitCount, 0)
  app.emit('second-instance')
  assert.equal((await invoke('bootstrap')).statuses.demo, 'installed')
  onExit({ code: 0, signal: null, logPath: 'game.log' })
  assert.equal((await invoke('bootstrap')).game, null)
  assert.ok(events.some(([name, value]) => name === 'obsidian:game-exit' && value.packId === 'demo'))
  await assert.rejects(invoke('install', 'missing'))
  const [channel, failed] = events.at(-1)
  assert.equal(channel, 'obsidian:task-end')
  assert.equal(failed.ok, false)
  assert.match(failed.message, /каталоге/)

  updateAvailable = true
  assert.deepEqual(await invoke('launch', 'demo'), { status: 'update', packId: 'demo' })
  assert.equal((await invoke('refreshCatalog')).statuses.demo, 'update')
  assert.equal((await invoke('bootstrap')).game, null)
  await invoke('install', 'demo')
  assert.equal((await invoke('refreshCatalog')).statuses.demo, 'installed')

  const draft = { name: 'Старая игра', mcVersion: versions[1].id, loader: 'vanilla', loaderVersion: '' }
  await assert.rejects(invoke('createInstance', { ...draft, mcVersion: 'unknown' }), /Mojang/)
  await assert.rejects(invoke('createInstance', { ...draft, loader: 'forge', loaderVersion: '1' }), /совместимую/)
  const custom = await invoke('createInstance', draft)
  assert.equal(custom.custom, true)
  assert.equal((await invoke('bootstrap')).statuses[custom.id], 'installed')
  const edited = await invoke('editInstance', custom.id, { name: 'Fabric', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.14' })
  assert.equal(edited.id, custom.id)
  assert.equal(edited.loader, 'fabric')
  await assert.rejects(invoke('editInstance', 'demo', draft), /пользовательскую/)
  await assert.rejects(invoke('deleteInstance', 'demo'), /пользовательскую/)
  catalogOffline = true
  const offline = await invoke('refreshCatalog')
  assert.deepEqual(offline.packs.map(pack => pack.id), [custom.id])
  assert.match(offline.warnings[0], /недоступен/)
  assert.deepEqual(await invoke('listMods', custom.id), [])
  assert.equal((await invoke('launch', custom.id)).pid, 42000)
  await assert.rejects(invoke('deleteInstance', custom.id), /Закройте запущенную игру/)
  onExit({ code: 0, signal: null, logPath: 'game.log' })
  await invoke('deleteInstance', custom.id)
  assert.deepEqual((await invoke('refreshCatalog')).packs, [])
})
