import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

export interface CustomVersion { id: string; name: string; mcVersion: string; mainClass: string; importedAt: string }
type Rule = { action: 'allow' | 'disallow'; os?: { name?: string; arch?: string; version?: string }; features?: Record<string, boolean> }
type Argument = string | { rules?: Rule[]; value: string | string[] }
export interface VersionProfile {
  id: string
  inheritsFrom?: string
  mainClass?: string
  arguments?: { jvm?: Argument[]; game?: Argument[] }
  minecraftArguments?: string
  libraries?: Record<string, unknown>[]
  javaVersion?: { majorVersion: number }
  [key: string]: unknown
}
interface ZipEntry {
  entryName: string; isDirectory: boolean; attr: number
  header: { size: number; flags: number }
  getData(): Buffer
}
interface ZipFile { getEntries(): ZipEntry[] }
const require = createRequire(import.meta.url)
const AdmZip = require('adm-zip') as new (file: string) => ZipFile
const verifyArchive = (require('../../electron/library.cjs') as {
  verifyArchive(source: string, name: string, type: 'mod'): Promise<void>
}).verifyArchive
const maxFile = 256 * 1024 ** 2, maxTotal = 512 * 1024 ** 2, maxJson = 4 * 1024 ** 2, maxEntries = 5000
const receiptName = '.obsidian-custom-version.json'
const queues = new Map<string, Promise<unknown>>()
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function validCustomVersionId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_.+~ -]{0,150}$/i.test(id) &&
    !/[. ]$/.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)
}
function checkedId(id: unknown): string {
  if (!validCustomVersionId(id)) throw Error('Некорректный идентификатор автономного клиента.')
  return id
}
function safeRelative(name: string): string {
  if (!name || name.length > 600 || name !== name.normalize('NFC')) throw Error('Недопустимый путь в архиве клиента.')
  const parts = name.split('/')
  if (parts.length > 25 || parts.some(part => !part || part === '.' || part === '..' ||
    /[\\<>:"|?*\x00-\x1f\x7f]/.test(part) || /[ .]$/.test(part) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || Buffer.byteLength(part) > 240)) {
    throw Error('Недопустимый путь в архиве клиента: ' + name)
  }
  return name
}
async function stat(file: string) {
  try { return await fs.lstat(file) } catch (error) { if (missing(error)) return null; throw error }
}
async function directory(dir: string, create = false): Promise<boolean> {
  if (create) {
    try { await fs.mkdir(dir) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  const info = await stat(dir)
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw Error('Ожидалась обычная папка клиента: ' + dir)
  return !!info
}
async function versionsDirectory(root: string, create = false): Promise<string | null> {
  if (!await directory(root)) { if (!create) return null; throw Error('Общая папка Minecraft больше недоступна.') }
  const versions = path.join(root, 'versions')
  return await directory(versions, create) ? versions : null
}
async function plainFile(file: string, limit = maxFile, allowEmpty = false) {
  const info = await stat(file)
  if (!info?.isFile() || info.isSymbolicLink() || info.size > limit || (!allowEmpty && !info.size)) throw Error('Некорректный файл клиента: ' + path.basename(file))
  return info
}
async function readJson(file: string, limit = maxJson): Promise<unknown> {
  await plainFile(file, limit)
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as unknown }
  catch { throw Error('Не удалось прочитать JSON клиента: ' + path.basename(file)) }
}
function validRules(input: unknown): input is Rule[] {
  return Array.isArray(input) && input.length <= 1000 && input.every(rule => object(rule) &&
    ['allow', 'disallow'].includes(String(rule.action)) &&
    (rule.os === undefined || (object(rule.os) && Object.values(rule.os).every(value => typeof value === 'string'))) &&
    (rule.features === undefined || (object(rule.features) && Object.values(rule.features).every(value => typeof value === 'boolean'))))
}
function validArguments(input: unknown): input is Argument[] {
  return Array.isArray(input) && input.length <= 10000 && input.every(arg => typeof arg === 'string' ||
    (object(arg) && (arg.rules === undefined || validRules(arg.rules)) &&
      (typeof arg.value === 'string' || (Array.isArray(arg.value) && arg.value.every(value => typeof value === 'string')))))
}
export function validateCustomProfile(input: unknown, expectedId: string, requireChild = false): VersionProfile {
  if (!object(input) || input.id !== checkedId(expectedId) ||
    (input.inheritsFrom !== undefined && !validCustomVersionId(input.inheritsFrom)) ||
    (requireChild && !validCustomVersionId(input.inheritsFrom)) ||
    (input.mainClass !== undefined && (typeof input.mainClass !== 'string' || !/^[a-z_$][\w$]*(?:\.[a-z_$][\w$]*)*$/i.test(input.mainClass))) ||
    (requireChild && typeof input.mainClass !== 'string') ||
    (input.minecraftArguments !== undefined && typeof input.minecraftArguments !== 'string') ||
    (input.arguments !== undefined && (!object(input.arguments) ||
      (input.arguments.jvm !== undefined && !validArguments(input.arguments.jvm)) ||
      (input.arguments.game !== undefined && !validArguments(input.arguments.game)))) ||
    (input.libraries !== undefined && (!Array.isArray(input.libraries) || input.libraries.length > 10000 ||
      input.libraries.some(lib => !object(lib) || typeof lib.name !== 'string' || (lib.rules !== undefined && !validRules(lib.rules))))) ||
    (input.javaVersion !== undefined && (!object(input.javaVersion) || !Number.isInteger(input.javaVersion.majorVersion) ||
      Number(input.javaVersion.majorVersion) < 8 || Number(input.javaVersion.majorVersion) > 100))) {
    throw Error('Неполный или некорректный профиль автономного клиента «' + expectedId + '».')
  }
  if (input.inheritsFrom === expectedId) throw Error('Циклическое наследование версии «' + expectedId + '».')
  return input as VersionProfile
}

interface SourceFile { relative: string; size: number; copy(target: string): Promise<void>; read(): Promise<Buffer> }
async function sourceFiles(source: string): Promise<SourceFile[]> {
  const info = await stat(source)
  if (!info || info.isSymbolicLink()) throw Error('Выберите обычный ZIP-архив или папку клиента.')
  const result: SourceFile[] = []
  let total = 0, visited = 0
  const add = (file: SourceFile) => {
    safeRelative(file.relative)
    total += file.size
    if (file.size > maxFile || total > maxTotal || result.length >= maxEntries) throw Error('Клиент превышает допустимый размер (512 МБ).')
    result.push(file)
  }
  if (info.isDirectory()) {
    const walk = async (dir: string, prefix: string) => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (++visited > maxEntries) throw Error('В папке клиента слишком много файлов и каталогов.')
        const relative = prefix + entry.name, file = path.join(dir, entry.name)
        safeRelative(relative)
        const current = await stat(file)
        if (!current || current.isSymbolicLink()) throw Error('Ссылки в папке клиента не поддерживаются.')
        if (current.isDirectory()) await walk(file, relative + '/')
        else if (current.isFile()) add({ relative, size: current.size,
          async copy(target) { await plainFile(file, maxFile, true); await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL) },
          read: () => fs.readFile(file) })
        else throw Error('Недопустимый тип файла в папке клиента.')
      }
    }
    await walk(source, '')
  } else {
    await plainFile(source, maxTotal)
    if (path.extname(source).toLowerCase() !== '.zip') throw Error('Выберите архив .zip или папку клиента.')
    const entries = new AdmZip(source).getEntries()
    if (entries.length > maxEntries) throw Error('В архиве клиента слишком много файлов.')
    for (const entry of entries) {
      safeRelative(entry.entryName.replace(/\/$/, ''))
      if (((entry.attr >>> 16) & 0o170000) === 0o120000 || (entry.header.flags & 1)) throw Error('Ссылки и зашифрованные файлы в ZIP не поддерживаются.')
      if (entry.isDirectory) continue
      const bytes = () => {
        const data = entry.getData()
        if (data.length !== entry.header.size) throw Error('Повреждён файл в архиве клиента.')
        return data
      }
      add({ relative: entry.entryName, size: entry.header.size, read: async () => bytes(),
        async copy(target) { await fs.writeFile(target, bytes(), { flag: 'wx', mode: 0o600 }) } })
    }
  }
  const names = new Set<string>()
  for (const file of result) {
    const key = file.relative.toLowerCase()
    if (names.has(key)) throw Error('В клиенте найдены дублирующиеся имена файлов.')
    names.add(key)
  }
  return result
}

export async function importCustomVersion(gameRoot: string, sourcePath: string): Promise<CustomVersion> {
  const root = path.resolve(gameRoot)
  const previous = queues.get(root) || Promise.resolve()
  const pending = previous.catch(() => {}).then(async () => {
    const versions = await versionsDirectory(root, true)
    if (!versions) throw Error('Общая папка версий недоступна.')
    const files = await sourceFiles(path.resolve(sourcePath))
    const pairs = files.filter(file => file.relative.toLowerCase().endsWith('.json') &&
      files.some(jar => jar.relative === file.relative.slice(0, -5) + '.jar'))
    if (pairs.length !== 1) throw Error('Клиент должен содержать одну пару <name>.json и <name>.jar с одинаковым именем.')
    const json = pairs[0], id = checkedId(path.posix.basename(json.relative).replace(/\.json$/i, ''))
    if (json.size > maxJson) throw Error('JSON клиента слишком большой.')
    let raw: unknown
    try { raw = JSON.parse((await json.read()).toString('utf8')) as unknown }
    catch { throw Error('Не удалось прочитать JSON клиента.') }
    const profile = validateCustomProfile(raw, id, true)
    const target = path.join(versions, id)
    if (await stat(target) || (await fs.readdir(versions)).some(name => name.toLowerCase() === id.toLowerCase())) {
      throw Error('Версия «' + id + '» уже установлена. Импорт не заменяет существующие версии.')
    }
    const prefix = path.posix.dirname(json.relative) === '.' ? '' : path.posix.dirname(json.relative) + '/'
    const members = files.filter(file => file.relative.startsWith(prefix))
    const stage = await fs.mkdtemp(path.join(versions, '.import-'))
    try {
      let stagedBytes = 0
      for (const member of members) {
        const relative = safeRelative(member.relative.slice(prefix.length))
        if (relative === receiptName || /\.origin\.json$|\.obsidian-sha1$/.test(relative)) throw Error('Клиент содержит зарезервированные метаданные лаунчера.')
        const output = path.join(stage, ...relative.split('/'))
        await fs.mkdir(path.dirname(output), { recursive: true })
        await member.copy(output)
        stagedBytes += (await plainFile(output, maxFile, true)).size
        if (stagedBytes > maxTotal) throw Error('Клиент превышает допустимый размер (512 МБ).')
      }
      await verifyArchive(path.join(stage, id + '.jar'), id + '.jar', 'mod')
      // Re-read the staged JSON so a changing source directory cannot evade validation.
      const stored = validateCustomProfile(await readJson(path.join(stage, id + '.json')), id, true)
      if (stored.inheritsFrom !== profile.inheritsFrom) throw Error('Папка клиента изменилась во время импорта. Повторите импорт.')
      const client: CustomVersion = { id, name: id, mcVersion: stored.inheritsFrom!, mainClass: stored.mainClass!, importedAt: new Date().toISOString() }
      await fs.writeFile(path.join(stage, receiptName), JSON.stringify({ format: 1, ...client }), { flag: 'wx', mode: 0o600 })
      await fs.rename(stage, target)
      return client
    } finally { await fs.rm(stage, { recursive: true, force: true }) }
  })
  queues.set(root, pending)
  try { return await pending } finally { if (queues.get(root) === pending) queues.delete(root) }
}

export async function getCustomVersion(gameRoot: string, versionId: string): Promise<CustomVersion> {
  const id = checkedId(versionId), versions = await versionsDirectory(path.resolve(gameRoot))
  if (!versions || !await directory(path.join(versions, id))) throw Error('Автономный клиент больше недоступен.')
  const dir = path.join(versions, id), receipt = await readJson(path.join(dir, receiptName), 4096)
  const profile = validateCustomProfile(await readJson(path.join(dir, id + '.json')), id, true)
  await plainFile(path.join(dir, id + '.jar'))
  if (!object(receipt) || receipt.format !== 1 || receipt.id !== id || typeof receipt.importedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.importedAt))) throw Error('Повреждён реестр автономного клиента «' + id + '».')
  return { id, name: id, mcVersion: profile.inheritsFrom!, mainClass: profile.mainClass!, importedAt: receipt.importedAt }
}
export async function listCustomVersions(gameRoot: string): Promise<CustomVersion[]> {
  const versions = await versionsDirectory(path.resolve(gameRoot))
  if (!versions) return []
  const result: CustomVersion[] = []
  for (const entry of await fs.readdir(versions, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validCustomVersionId(entry.name)) continue
    if (!await stat(path.join(versions, entry.name, receiptName))) continue
    result.push(await getCustomVersion(gameRoot, entry.name))
  }
  return result.sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.name.localeCompare(b.name))
}
export function customVersionPack(client: CustomVersion) {
  return { id: 'client.' + createHash('sha256').update(checkedId(client.id)).digest('hex').slice(0, 32), name: client.name,
    mcVersion: client.mcVersion, loader: 'vanilla' as const, loaderVersion: '', customVersion: client.id }
}

export async function resolveCustomProfiles(gameRoot: string, versionId: string,
  loadVanilla: (root: string, id: string) => Promise<VersionProfile>): Promise<{ profiles: VersionProfile[]; clients: string[] }> {
  const root = path.resolve(gameRoot), versions = await versionsDirectory(root)
  if (!versions) throw Error('Папка версий Minecraft недоступна.')
  await getCustomVersion(root, versionId)
  const seen = new Set<string>(), children: VersionProfile[] = [], clients: string[] = []
  let id = checkedId(versionId)
  while (true) {
    const key = id.toLowerCase()
    if (seen.has(key) || seen.size >= 32) throw Error('Циклическое или слишком глубокое наследование версий: ' + id)
    seen.add(key)
    const dir = path.join(versions, id), file = path.join(dir, id + '.json')
    let local: VersionProfile | null = null
    if (await directory(dir) && await stat(file)) local = validateCustomProfile(await readJson(file), id)
    if (!local?.inheritsFrom) {
      // Only Mojang supplies the trusted terminal profile and downloads for vanilla.
      const base = await loadVanilla(root, id)
      if (base.id !== id || base.inheritsFrom) throw Error('Некорректная базовая версия Minecraft: ' + id)
      return { profiles: [base, ...children.reverse()], clients }
    }
    children.push(local)
    const jar = path.join(dir, id + '.jar')
    if (await stat(jar)) { await plainFile(jar); clients.push(jar) }
    else if (children.length === 1) throw Error('Отсутствует JAR автономного клиента «' + id + '».')
    id = checkedId(local.inheritsFrom)
  }
}
