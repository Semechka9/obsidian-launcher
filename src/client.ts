import catalog from '../catalog/modpacks.json'
import type { Account, Bootstrap, CommunityPage, LauncherAPI, LauncherUpdateState, MinecraftVersion, ModrinthHit, Pack, Settings } from './types'

export const isDesktop = Boolean(window.obsidian)
const bundledPacks = catalog.packs as Pack[]
const initialSettings: Settings = {
  javaPath: '', jvmArgs: '', catalogUrl: '',
  ramGb: 4, width: 1280, height: 720, installDir: ''
}
const initialAccount: Account = { type: 'offline', name: 'Obsidian', uuid: '' }
export const initialState: Bootstrap = {
  packs: bundledPacks, statuses: {}, account: initialAccount, settings: initialSettings,
  system: { totalRamGb: 0 }, screenshots: [], launcherVersion: '1.0.0'
}
const unavailableUpdate: LauncherUpdateState = {
  status: 'disabled', currentVersion: '1.0.0', version: null, channel: 'stable', notes: '', publishedAt: null,
  sizeBytes: 0, percent: 0, error: 'Обновления доступны в настольном приложении.', errorOperation: null, checkedAt: null,
  dismissedVersion: null, canInstall: false, manifestUrl: ''
}

// Browser users can explore the bundled catalog and retain local interface preferences.
function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem('obsidian.preview.' + key) || 'null') ?? fallback }
  catch { return fallback }
}
function writeLocal<T>(key: string, value: T) {
  localStorage.setItem('obsidian.preview.' + key, JSON.stringify(value))
  return value
}
const desktopAction = async (): Promise<never> => {
  throw new Error('Эта команда доступна в настольном Obsidian Launcher. Для запуска выполните npm run dev в папке проекта.')
}
async function catalogRead<T>(section: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL('./api/launcher-catalog/' + section, document.baseURI)
  url.search = new URLSearchParams(params).toString()
  let response: Response
  try { response = await fetch(url) }
  catch { throw new Error('Не удалось подключиться к серверу веб-просмотра.') }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Для просмотра каталога запустите npm run dev:web в папке лаунчера.')
  }
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Не удалось загрузить каталог.')
  return data
}
const preview: LauncherAPI = {
  async bootstrap() {
    return { ...initialState, settings: readLocal('settings', initialSettings), account: readLocal('account', initialAccount) }
  },
  async refreshCatalog() { return { packs: bundledPacks, statuses: {} } },
  async saveSettings(patch) {
    if (patch.catalogUrl || patch.installDir || patch.javaPath) return desktopAction()
    return writeLocal('settings', { ...readLocal('settings', initialSettings), ...patch })
  },
  async setOffline(name) {
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(name)) throw new Error('Используйте от 3 до 16 латинских букв, цифр или символов подчёркивания.')
    return writeLocal('account', { ...initialAccount, name })
  },
  async listMods() { return [] }, async listScreenshots() { return [] },
  chooseDirectory: desktopAction, chooseJava: desktopAction, findJava: desktopAction, installJava: desktopAction,
  chooseAvatar: desktopAction, resetAvatar: desktopAction, chooseSkin: desktopAction, resetSkin: desktopAction, setSkinModel: desktopAction,
  launch: desktopAction, install: desktopAction, importMods: desktopAction, toggleMod: desktopAction, openModsFolder: desktopAction,
  chooseCover: desktopAction, createInstance: desktopAction, editInstance: desktopAction, deleteInstance: desktopAction,
  removeMod: desktopAction, installModrinth: desktopAction,
  async listNativeClients() { return [] }, async importNativeClient() { return null },
  launchNativeClient: desktopAction, removeNativeClient: desktopAction, openNativeClientFolder: desktopAction,
  async horizonStatus() { return { version: 'nightly-2026-11-20-0a875da', installed: false, prepared: false, updateAvailable: false, installedVersion: null, sizeBytes: 0 } },
  horizonSettings: desktopAction, saveHorizonSettings: desktopAction, openHorizonGameFolder: desktopAction,
  installHorizon: desktopAction, launchHorizon: desktopAction, openHorizonFolder: desktopAction,
  horizonRegistry: desktopAction,
  async horizonContentStatus() { return { installedIds: [], files: { mods: [], resourcepacks: [], shaderpacks: [] }, enabledMods: {}, ledger: [] } },
  installHorizonContent: desktopAction, removeHorizonContent: desktopAction,
  async listCustomVersions() { return [] },
  importCustomVersion: desktopAction, launchCustomVersion: desktopAction,
  async listContent() { return [] }, importContent: desktopAction, removeContent: desktopAction,
  installContent: desktopAction, openContentFolder: desktopAction,
  searchContent: (pack, kind, query, offset = 0) => catalogRead<{ hits: ModrinthHit[]; nextOffset: number | null }>('mods', { pack, kind, query, offset: String(offset) }),
  listCommunity: (offset = 0) => catalogRead<CommunityPage>('community', { offset: String(offset) }),
  previewPublication: desktopAction, publishCommunity: desktopAction, installCommunity: desktopAction,
  searchModrinth: (pack, query, offset = 0) => catalogRead<{ hits: ModrinthHit[]; nextOffset: number | null }>('mods', { pack, query, offset: String(offset) }),
  openScreenshotsFolder: desktopAction, openScreenshot: desktopAction, removeScreenshot: desktopAction,
  listVersions: () => catalogRead<MinecraftVersion[]>('versions'),
  listLoaderVersions: (loader, version) => catalogRead<string[]>('loaders', { loader, version }),
  async launcherUpdate() { return unavailableUpdate },
  checkLauncherUpdate: desktopAction, downloadLauncherUpdate: desktopAction,
  installLauncherUpdate: desktopAction, dismissLauncherUpdate: desktopAction,
  windowControl: desktopAction,
  onProgress: () => () => {}, onGameExit: () => () => {}, onTaskEnd: () => () => {}, onLauncherUpdate: () => () => {}
}
export const api: LauncherAPI = window.obsidian ?? preview
export function errorMessage(error: unknown) { return error instanceof Error ? error.message : String(error) }
export const loaderName = (loader: string) => ({ fabric: 'Fabric', forge: 'Forge', vanilla: 'Vanilla' })[loader] ?? loader
