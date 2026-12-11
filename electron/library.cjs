const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { relativeName, destination, isCustomId, safeDirectory } = require('./packs/paths.cjs')
const { hashFile } = require('./packs/transport.cjs')
const { withInstance, metaDir, commit } = require('./packs/transaction.cjs')
const { userReceipt, readModState, checkedModState, readAuthorMods, modKey, projectKey } = require('./mod-state.cjs')
const { formatFor } = require('./content-types.cjs')

// Old managed copies stay hidden until startup migration can remove them;
// they must not be imported or published as regular pack content.
const isCheatCopy = name => /^obsidian-cheat-[a-f0-9]{64}\.jar(?:\.disabled)?$/i.test(name)

function validId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(id) &&
    !id.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)
}

async function statOrNull(file) {
  try { return await fs.lstat(file) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function scopedDirectory(installDir, parts, create = false) {
  if (parts.some(part => !validId(part))) throw new Error('Недопустимое имя папки сборки.')
  if (create) await fs.mkdir(installDir, { recursive: true })
  let dir
  try { dir = await fs.realpath(installDir) } catch (error) {
    if (!create && error.code === 'ENOENT') return null
    throw error
  }
  for (const part of parts) {
    dir = path.join(dir, part)
    let info = await statOrNull(dir)
    if (!info && !create) return null
    if (!info) {
      try { await fs.mkdir(dir) } catch (error) { if (error.code !== 'EEXIST') throw error }
      info = await fs.lstat(dir)
    }
    if (!info.isDirectory() || info.isSymbolicLink()) {
      const error = new Error('В библиотеке найдена недопустимая ссылка или файл вместо папки.')
      error.code = 'UNSAFE_LIBRARY_DIRECTORY'
      throw error
    }
  }
  return dir
}

function opaqueId(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

const imageFormats = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp']])

class ScreenshotLibrary {
  constructor() { this.files = new Map() }

  async list(installDir) {
    const next = new Map()
    const shots = []
    const instances = await scopedDirectory(installDir, ['instances'])
    if (instances) {
      for await (const pack of await fs.opendir(instances)) {
        if (!pack.isDirectory() || !validId(pack.name)) continue
        let dir
        try { dir = await scopedDirectory(installDir, ['instances', pack.name, 'screenshots']) } catch (error) {
          if (error.code === 'UNSAFE_LIBRARY_DIRECTORY' || error.code === 'ENOENT') continue
          throw error
        }
        if (!dir) continue
        for await (const item of await fs.opendir(dir)) {
          if (!item.isFile() || !imageFormats.has(path.extname(item.name).toLowerCase())) continue
          const info = await statOrNull(path.join(dir, item.name))
          if (!info?.isFile()) continue
          const id = opaqueId(installDir, pack.name, item.name)
          next.set(id, { installDir, packId: pack.name, name: item.name })
          shots.push({ id, packId: pack.name, name: item.name, createdAt: info.mtime.toISOString(), url: 'obsidian-shot://image/' + id })
        }
      }
    }
    this.files = next
    return shots.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name))
  }

  async lookup(id, installDir) {
    const item = this.files.get(id)
    if (!item || item.installDir !== installDir) throw new Error('Скриншот больше недоступен.')
    const dir = await scopedDirectory(installDir, ['instances', item.packId, 'screenshots'])
    const file = dir && path.join(dir, item.name)
    if (!file || !(await statOrNull(file))?.isFile()) throw new Error('Скриншот больше недоступен.')
    return { file, type: imageFormats.get(path.extname(file).toLowerCase()) }
  }
}

async function scanContent(root, packId, types, managedPaths, meta) {
  const [state, author, paths] = await Promise.all([readModState(meta), readAuthorMods(meta), managedPaths(root)])
  const owned = new Set(paths.map(name => modKey(name.replaceAll('\\', '/'))))
  const projects = new Map([...state.files, ...author].filter(f => f.projectId).map(f => [modKey(f.path), f]))
  const files = []
  for (const type of types) {
    const format = formatFor(type)
    const dir = path.join(root, format.folder)
    if (!await safeDirectory(dir, false)) continue
    for await (const entry of await fs.opendir(dir)) {
      if (!entry.isFile() || !format.local.test(entry.name)) continue
      if (type === 'mod' && isCheatCopy(entry.name)) continue
      const raw = entry.name.replace(/\.disabled$/i, '')
      const base = raw.slice(0, -format.extension.length)
      const match = /^(.*?)[-_]v?(\d+\.\d+.*)$/.exec(base)
      const name = (match ? match[1] : base).replace(/[-_]+/g, ' ')
      const key = modKey(format.folder + '/' + raw)
      const known = projects.get(key)
      // Retain existing JAR identifiers used by open renderer sessions.
      const id = type === 'mod' ? opaqueId(packId, entry.name) : opaqueId(packId, type, entry.name)
      files.push({ id, type, fileName: entry.name, name: name.charAt(0).toUpperCase() + name.slice(1),
        version: match?.[2], enabled: raw === entry.name, managed: owned.has(key), projectId: known?.projectId, versionId: known?.versionId })
    }
  }
  return { files: files.sort((a, b) => a.name.localeCompare(b.name)), state, author, owned }
}

async function listContent(installDir, packId, type, managedPaths) {
  formatFor(type)
  const root = await scopedDirectory(installDir, ['instances', packId])
  if (!root) return []
  return (await scanContent(root, packId, [type], managedPaths, await metaDir(root, false))).files
}

async function verifyArchive(source, name, type) {
  const { extension } = formatFor(type)
  const label = extension.slice(1).toUpperCase()
  if (!name.toLowerCase().endsWith(extension) || !(await statOrNull(source))?.isFile()) throw Error('Выберите обычный файл ' + label + '.')
  const handle = await fs.open(source, 'r')
  try {
    const { size } = await handle.stat()
    // Inspect the ZIP directory without inflating game content into memory.
    const tail = Buffer.alloc(Math.min(size, 65557))
    await handle.read(tail, 0, tail.length, size - tail.length)
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== 0x06054b50 || i + 22 + tail.readUInt16LE(i + 20) !== tail.length ||
          tail.readUInt32LE(i + 4) !== 0 || tail.readUInt16LE(i + 10) < 1) continue
      const offset = tail.readUInt32LE(i + 16)
      const centralSize = tail.readUInt32LE(i + 12)
      if (offset + centralSize > size - tail.length + i || centralSize < 46) continue
      const signature = Buffer.alloc(4)
      await handle.read(signature, 0, 4, offset)
      if (signature.readUInt32LE(0) === 0x02014b50) return
    }
    throw new Error('Файл не является корректным архивом ' + label + '.')
  } finally { await handle.close() }
}

async function editContent(installDir, packId, types, managedPaths, prepare) {
  const root = await scopedDirectory(installDir, ['instances', packId], !isCustomId(packId))
  if (!root) throw Error('Пользовательская сборка больше недоступна.')
  return withInstance(root, async (meta, work, token) => {
    for (const type of types) await safeDirectory(path.join(root, formatFor(type).folder), true)
    const snapshot = await scanContent(root, packId, types, managedPaths, meta)
    const steps = []
    const metadataChanged = await prepare({ ...snapshot, root, work, steps })
    if (!steps.length && !metadataChanged) return snapshot.files
    await commit(root, meta, token, steps, checkedModState(snapshot.state), userReceipt)
    return (await scanContent(root, packId, types, managedPaths, meta)).files
  })
}

async function importContent(installDir, packId, type, sources, managedPaths) {
  const { folder, extension } = formatFor(type)
  return editContent(installDir, packId, [type], managedPaths, async ({ root, work, steps, state, author, owned }) => {
    const used = new Set((await fs.readdir(path.join(root, folder))).map(file => modKey(folder + '/' + file)))
    for (const source of sources) {
      const name = path.basename(source)
      if (type === 'mod' && isCheatCopy(name)) throw new Error('Это имя файла зарезервировано для устаревших управляемых копий.')
      const target = relativeName(folder + '/' + name)
      const key = modKey(target)
      if (used.has(key) || owned.has(key)) throw new Error('Файл «' + name + '» уже есть в сборке.')
      if (!name.toLowerCase().endsWith(extension) || !(await statOrNull(source))?.isFile()) throw Error('Выберите обычный файл ' + extension + '.')
      const stage = path.join(work, 'new-' + steps.length)
      await fs.copyFile(source, stage, constants.COPYFILE_EXCL)
      await verifyArchive(stage, name, type)
      const original = author.find(file => modKey(file.path) === key)
      const known = state.files.find(file => modKey(file.path) === key)
      if (original || known) {
        const hash = await hashFile(stage)
        if (original && hash !== original.sha1) throw Error('Авторская сборка содержит другой файл с именем «' + name + '».')
        if (known && hash !== known.sha1) state.files = state.files.filter(file => file !== known)
      }
      state.removed = state.removed.filter(value => value !== key && !(original?.projectId && value === projectKey(original.projectId)))
      steps.push({ path: target, hadFile: false, write: true })
      used.add(key)
    }
  })
}

async function stageToggle(root, work, steps, from, to) {
  const source = await destination(root, from)
  if (!source.stat) throw Error('Файл мода больше недоступен.')
  if ((await destination(root, to)).stat) throw Error('Файл мода с таким именем уже существует.')
  steps.push({ path: from, hadFile: true, write: false })
  const stage = path.join(work, 'new-' + steps.length)
  try {
    await fs.link(source.file, stage)
  } catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EACCES', 'EXDEV'].includes(error.code)) throw error
    await fs.copyFile(source.file, stage, constants.COPYFILE_EXCL)
  }
  steps.push({ path: to, hadFile: false, write: true })
}

async function toggleMod(installDir, packId, id, enabled, managedPaths) {
  if (typeof enabled !== 'boolean') throw new Error('Недопустимое состояние мода.')
  return editContent(installDir, packId, ['mod'], managedPaths, async ({ files, root, work, steps }) => {
    const mod = files.find(item => item.id === id)
    if (!mod) throw Error('Файл мода больше недоступен.')
    if (enabled === mod.enabled) return
    const from = 'mods/' + mod.fileName
    await stageToggle(root, work, steps, from, enabled ? from.replace(/\.disabled$/i, '') : from + '.disabled')
  })
}

async function removeContent(installDir, packId, type, id, managedPaths) {
  const { folder } = formatFor(type)
  return editContent(installDir, packId, [type], managedPaths, async ({ files, steps, state }) => {
    const mod = files.find(item => item.id === id)
    if (!mod) throw Error('Файл больше недоступен.')
    const name = folder + '/' + mod.fileName
    const key = modKey(name)
    if (mod.managed) {
      const removed = new Set(state.removed)
      removed.add(key)
      if (mod.projectId) removed.add(projectKey(mod.projectId))
      state.removed = [...removed]
    }
    state.files = state.files.filter(f => modKey(f.path) !== key)
    steps.push({ path: name, hadFile: true, write: false })
  })
}

const listMods = (dir, id, managed) => listContent(dir, id, 'mod', managed)
const importMods = (dir, id, sources, managed) => importContent(dir, id, 'mod', sources, managed)
const removeMod = (dir, id, file, managed) => removeContent(dir, id, 'mod', file, managed)

module.exports = { validId, scopedDirectory, ScreenshotLibrary, listMods, importMods, toggleMod, removeMod,
  listContent, importContent, removeContent, editContent, scanContent, verifyArchive, stageToggle }
