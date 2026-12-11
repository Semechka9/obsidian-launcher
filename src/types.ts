import type { CommunityEntry, CommunityPage } from '../electron/communityService'
import type { CommunityFile } from '../electron/community-manifest.mjs'
import type { CustomVersion } from '../electron/customVersions'
export type { CommunityEntry, CommunityPage }
export type { CustomVersion }
export type ContentKind = CommunityFile['type']
export interface PublicationPreview {
  token: string; counts: Record<ContentKind, number>; unrecognized: string[]; mode: CommunityPage['mode']; author: string
}
export type PackStatus = 'installed' | 'update' | 'available'
export type Tab = 'packs' | 'community' | 'content' | 'clients' | 'screenshots' | 'settings'
export type Loader = 'fabric' | 'forge' | 'vanilla'
export interface MinecraftVersion { id: string; type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha'; releaseTime: string }
export interface RuntimeChoice { mcVersion: string; loader: Loader; loaderVersion: string }
export interface InstanceDraft extends RuntimeChoice { name: string; cover?: string | null }

export interface Pack extends RuntimeChoice {
  id: string
  name: string
  version?: string
  packVersion?: string
  custom?: boolean
  author?: string
  description: string
  bannerUrl: string
  archiveUrl?: string
  sha1?: string
  tags: string[]
  mods: string[]
}
export interface Account {
  type: 'offline'
  name: string
  uuid: string
  avatarUrl?: string
  skinUrl?: string
  skinModel?: 'classic' | 'slim'
  skinUpdatedAt?: number
  customAvatar?: boolean
  customSkin?: boolean
}
export interface Settings {
  ramGb: number
  width: number
  height: number
  javaPath: string
  jvmArgs: string
  installDir: string
  catalogUrl: string
}
export interface SystemInfo { totalRamGb: number }
export interface Progress { phase: string; message: string; percent: number; speedMbps?: number; packId?: string | null; subject?: string }
export interface GameSession { packId: string; pid: number; logPath: string }
export interface GameExit { packId: string; code: number | null; signal: string | null; logPath: string }
export interface Screenshot { id: string; url: string; name: string; createdAt: string; packId: string }
export interface ModFile { id: string; name: string; fileName: string; enabled: boolean; managed: boolean; version?: string; projectId?: string; versionId?: string }
export interface ModrinthHit { id: string; title: string; description: string; iconUrl: string; downloads: number }
export interface Catalog { packs: Pack[]; statuses: Record<string, PackStatus>; warnings?: string[] }
export interface Bootstrap extends Catalog {
  settings: Settings
  account: Account
  system: SystemInfo
  screenshots: Screenshot[]
  activity?: Progress | null
  game?: GameSession | null
  launcherVersion: string
}
export interface LauncherUpdateState {
  status: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'disabled' | 'unsupported'
  currentVersion: string
  version: string | null
  channel: string
  notes: string
  publishedAt: string | null
  sizeBytes: number
  percent: number
  error: string | null
  errorOperation: 'check' | 'download' | 'install' | null
  checkedAt: string | null
  dismissedVersion: string | null
  canInstall: boolean
  manifestUrl: string
}
export interface NativeClient { id: string; name: string; importedAt: string; executable: string; args: string[]; sizeBytes: number }
export interface HorizonStatus { version: string; installed: boolean; prepared: boolean; updateAvailable: boolean; installedVersion: string | null; sizeBytes: number }
export interface HorizonSettingsValues {
  renderDistance: number
  simulationDistance: number
  graphicsPreset: 'fast' | 'fancy' | 'fabulous'
  maxFps: number
  enableVsync: boolean
  guiScale: number
  fullscreen: boolean
  gamma: number
  particles: number
  renderClouds: 'true' | 'false' | 'fast'
  entityDistanceScaling: number
  entityShadows: boolean
  biomeBlendRadius: number
  mipmapLevels: number
  cutoutLeaves: boolean
  improvedTransparency: boolean
  ao: boolean
  weatherRadius: 3 | 5 | 10
  preset: 'full_performance' | 'performance' | 'balanced' | 'quality' | 'ultra' | 'custom'
  lodDistance: number
  farDetail: 'full' | 'reduced'
  resolutionScale: number
  fxaa: boolean
  hdr: boolean
  graphicsApi: 'auto' | 'vulkan' | 'dx12' | 'opengl'
  presentMode: 'auto' | 'fifo' | 'mailbox' | 'immediate'
  framePacing: 'efficient' | 'precise'
  workers: number
  overlay: 'off' | 'fps' | 'graph'
  caveCulling: boolean
  entityCulling: boolean
  sky: boolean
  fog: boolean
  weather: boolean
  animatedTextures: boolean
  batteryMode: boolean
  fullbright: boolean
  dynamicLights: boolean
}
export type HorizonSettingsPatch = Partial<HorizonSettingsValues>
export interface HorizonSettingsState {
  installed: boolean
  ready: boolean
  build: string | null
  minecraft: string | null
  values: HorizonSettingsValues
  files: Record<'options' | 'graphics' | 'extras', { path: string; exists: boolean; sizeBytes: number }>
  paths: Record<'root' | 'game' | 'options' | 'graphics' | 'extras', string>
}
export type HorizonContentKind = 'mod' | 'native-mod' | 'resourcepack' | 'shader' | 'shaderpack'
export interface HorizonVersion {
  version: string
  published: string
  changelog: string
  api: string
  game: string
  file: { name: string; url: string; size: number; sha256: string; signature?: string } | null
}
export interface HorizonProject {
  id: string
  kind: HorizonContentKind
  name: string
  summary: string
  description: string
  authors: string[]
  owners: string[]
  license: string
  source: string
  icon?: string
  categories: string[]
  tags: string[]
  screenshots?: string[]
  versions: HorizonVersion[]
  downloads: number
  latest: HorizonVersion | null
  available: boolean
}
export interface HorizonLedgerEntry {
  id: string
  kind: Exclude<HorizonContentKind, 'native-mod'>
  version: string
  file: string
  sha256: string
  installedAt: string
}
export interface HorizonContentStatus {
  installedIds: string[]
  files: { mods: string[]; resourcepacks: string[]; shaderpacks: string[] }
  enabledMods: Record<string, boolean>
  ledger: HorizonLedgerEntry[]
}
export interface HorizonInstallResult {
  id: string
  kind: Exclude<HorizonContentKind, 'native-mod'>
  version: string
  file: string
  enabled: boolean
}
export interface LauncherAPI {
  horizonStatus(): Promise<HorizonStatus>
  horizonSettings(): Promise<HorizonSettingsState>
  saveHorizonSettings(patch: HorizonSettingsPatch): Promise<{ values: HorizonSettingsValues; changed: boolean }>
  openHorizonGameFolder(): Promise<void>
  installHorizon(): Promise<HorizonStatus>
  launchHorizon(): Promise<{ packId: string; pid: number; logPath: string }>
  openHorizonFolder(): Promise<void>
  horizonRegistry(options?: { force?: boolean }): Promise<HorizonProject[]>
  horizonContentStatus(): Promise<HorizonContentStatus>
  installHorizonContent(request: { id: string }): Promise<HorizonInstallResult>
  removeHorizonContent(request: { id: string }): Promise<{ id: string; removed: boolean }>
  listNativeClients(): Promise<NativeClient[]>
  importNativeClient(kind: 'exe' | 'zip' | 'folder'): Promise<NativeClient | null>
  launchNativeClient(id: string): Promise<{ packId: string; pid: number; logPath: string }>
  removeNativeClient(id: string): Promise<NativeClient[]>
  openNativeClientFolder(id: string): Promise<void>
  bootstrap(): Promise<Bootstrap>
  refreshCatalog(refresh?: boolean): Promise<Catalog>
  chooseCover(): Promise<string | null>
  createInstance(draft: InstanceDraft): Promise<Pack>
  editInstance(id: string, draft: InstanceDraft): Promise<Pack>
  deleteInstance(id: string): Promise<void>
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  chooseDirectory(): Promise<string | null>
  chooseJava(): Promise<string | null>
  findJava(major: number): Promise<string | null>
  installJava(major: number): Promise<string>
  setOffline(name: string): Promise<Account>
  chooseAvatar(): Promise<Account>
  resetAvatar(): Promise<Account>
  chooseSkin(): Promise<Account>
  resetSkin(): Promise<Account>
  setSkinModel(model: 'classic' | 'slim'): Promise<Account>
  launch(id: string): Promise<{pid: number; logPath: string} | {status: 'update'; packId: string}>
  install(id: string): Promise<unknown>
  listMods(id: string): Promise<ModFile[]>
  importMods(id: string): Promise<ModFile[]>
  toggleMod(packId: string, id: string, enabled: boolean): Promise<ModFile[]>
  removeMod(packId: string, id: string): Promise<ModFile[]>
  searchModrinth(packId: string, query: string, offset?: number): Promise<{ hits: ModrinthHit[]; nextOffset: number | null }>
  installModrinth(packId: string, projectId: string): Promise<ModFile[]>
  openModsFolder(id: string): Promise<void>
  listCustomVersions(): Promise<CustomVersion[]>
  importCustomVersion(kind: 'zip' | 'folder'): Promise<CustomVersion | null>
  launchCustomVersion(id: string): Promise<{ packId: string; pid: number; logPath: string }>
  listContent(packId: string, kind: ContentKind): Promise<ModFile[]>
  importContent(packId: string, kind: ContentKind): Promise<ModFile[]>
  removeContent(packId: string, kind: ContentKind, fileId: string): Promise<ModFile[]>
  installContent(packId: string, kind: ContentKind, projectId: string): Promise<ModFile[]>
  searchContent(packId: string, kind: ContentKind, query: string, offset?: number): Promise<{ hits: ModrinthHit[]; nextOffset: number | null }>
  openContentFolder(packId: string, kind: ContentKind): Promise<void>
  listCommunity(offset?: number): Promise<CommunityPage>
  previewPublication(packId: string): Promise<PublicationPreview>
  publishCommunity(token: string, description: string, omitUnrecognized: boolean): Promise<void>
  installCommunity(publicationId: string): Promise<Pack>
  listScreenshots(): Promise<Screenshot[]>
  openScreenshotsFolder(packId?: string): Promise<void>
  openScreenshot(id: string): Promise<void>
  removeScreenshot(id: string): Promise<unknown>
  listVersions(): Promise<MinecraftVersion[]>
  listLoaderVersions(loader: string, mcVersion: string): Promise<string[]>
  launcherUpdate(): Promise<LauncherUpdateState>
  checkLauncherUpdate(): Promise<LauncherUpdateState>
  downloadLauncherUpdate(): Promise<LauncherUpdateState>
  installLauncherUpdate(): Promise<LauncherUpdateState>
  dismissLauncherUpdate(version: string): Promise<LauncherUpdateState>
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  onProgress(fn: (progress: Progress) => void): () => void
  onGameExit(fn: (exit: GameExit) => void): () => void
  onTaskEnd(fn: (task: {kind: string; packId?: string; ok: boolean; message?: string}) => void): () => void
  onLauncherUpdate(fn: (state: LauncherUpdateState) => void): () => void
}
declare global { interface Window { obsidian?: LauncherAPI } }
