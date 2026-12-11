const fs = require('node:fs/promises')
const path = require('node:path')
const { compatible, compatibleVersion, resolveProjects, versionDownload } = require('./packs/modrinth.cjs')
const { getObject, jsonFrom, hashFile, MAX_FILE, MAX_ARCHIVE } = require('./packs/transport.cjs')
const { activeName, destination, relativeName } = require('./packs/paths.cjs')
const { modKey, projectKey } = require('./mod-state.cjs')
const { editContent, stageToggle, verifyArchive } = require('./library.cjs')
const { formatFor, storedType, maxManifestFiles } = require('./content-types.cjs')

const projectIdPattern = /^[A-Za-z0-9_-]{1,100}$/
const versions = new Map()

function checkPack(pack, type) {
  formatFor(type)
  if (type === 'mod' && !['fabric', 'forge'].includes(pack.loader)) throw Error('Для модов Modrinth выберите сборку с Fabric или Forge.')
  if (typeof pack.mcVersion !== 'string' || !pack.mcVersion.trim() || pack.mcVersion.length > 200) throw Error('У сборки не указана версия Minecraft.')
}

function checkProject(projectId) {
  if (typeof projectId !== 'string' || !projectIdPattern.test(projectId)) throw Error('Некорректный идентификатор проекта Modrinth.')
}

function catalogVersion(pack, projectId, type = 'mod') {
  const key = JSON.stringify([pack.mcVersion, type === 'mod' && pack.loader, type, projectId])
  const cached = versions.get(key)
  if (cached && cached.expires > Date.now()) return cached.promise
  if (versions.size >= 256) versions.delete(versions.keys().next().value)
  const promise = compatibleVersion(pack, projectId, { allowAlpha: true, exactId: true, type }).catch(error => {
    if (/^HTTP 404\b/.test(error.message)) return null
    if (versions.get(key)?.promise === promise) versions.delete(key)
    throw error
  })
  versions.set(key, { promise, expires: Date.now() + 2 * 60000 })
  return promise
}

function iconAddress(value) {
  try {
    const url = new URL(value)
    return url.origin === 'https://cdn.modrinth.com' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

function apiError(error) {
  if (/^HTTP 429\b/.test(error.message)) return Error('Modrinth временно ограничил число запросов. Повторите попытку через минуту.')
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return Error('Сервер Modrinth не успел ответить. Повторите попытку.')
  if (error.cause?.code === 'UND_ERR_SOCKET') return Error('Соединение с Modrinth прервалось. Повторите попытку.')
  return error
}

async function searchContent(pack, type, query = '', offset = 0) {
  checkPack(pack, type)
  if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(offset) || offset < 0) throw Error('Некорректный запрос поиска Modrinth.')
  const filters = [['project_type:' + type], ['versions:' + pack.mcVersion]]
  if (type === 'mod') filters.push(['categories:' + pack.loader])
  const params = new URLSearchParams({ query: query.trim(), facets: JSON.stringify(filters),
    limit: '12', offset: String(offset), index: query.trim() ? 'relevance' : 'downloads' })
  try {
    const result = await jsonFrom('https://api.modrinth.com/v2/search?' + params)
    if (!Array.isArray(result?.hits) || result.hits.length > 12 || !Number.isSafeInteger(result.total_hits) || result.total_hits < 0) {
      throw Error('Сервис Modrinth вернул неверный ответ на поиск.')
    }
    const hits = []
    // Search facets apply to a project. Only a single version matching BOTH facets can be installed.
    for (let start = 0; start < result.hits.length; start += 4) {
      const batch = await Promise.all(result.hits.slice(start, start + 4).map(async hit => {
        if (hit?.project_type !== type || typeof hit.project_id !== 'string' || !projectIdPattern.test(hit.project_id) || typeof hit.title !== 'string' ||
            !Array.isArray(hit.versions) || !hit.versions.includes(pack.mcVersion) ||
            (type === 'mod' && (!Array.isArray(hit.categories) || !hit.categories.includes(pack.loader))) ||
            !await catalogVersion(pack, hit.project_id, type)) return null
        return { id: hit.project_id, title: hit.title, description: String(hit.description || ''), iconUrl: iconAddress(hit.icon_url),
          downloads: Number.isSafeInteger(hit.downloads) && hit.downloads >= 0 ? hit.downloads : 0 }
      }))
      hits.push(...batch.filter(Boolean))
    }
    const next = offset + result.hits.length
    return { hits, nextOffset: result.hits.length && next < result.total_hits ? next : null }
  } catch (error) { throw apiError(error) }
}

async function importedMatches(root, files, resolved) {
  // A locally imported dependency can have a different filename. Reuse identical bytes under that name.
  const matches = new Map()
  const sizes = new Set(resolved.map(f => f.size))
  for (const file of files) {
    if (file.projectId || file.managed) continue
    const name = formatFor(file.type).folder + '/' + file.fileName
    try { relativeName(name) } catch { continue }
    const { file: source, stat } = await destination(root, name)
    if (!stat || !sizes.has(stat.size)) continue
    const sha1 = await hashFile(source)
    const key = file.type + '/' + sha1
    if (!matches.has(key)) matches.set(key, [])
    matches.get(key).push(name.replace(/\.disabled$/i, ''))
  }
  return matches
}

async function modrinthRecords(kind, ids) {
  const unique = [...new Set(ids)]
  unique.forEach(checkProject)
  const records = new Map()
  // One community pack can have hundreds of pins. Keep the URI and response sizes bounded.
  for (let i = 0; i < unique.length; i += 40) {
    const batch = unique.slice(i, i + 40)
    const single = batch.length === 1
    const suffix = single ? '/' + batch[0] : 's?' + new URLSearchParams({ ids: JSON.stringify(batch) })
    const payload = await jsonFrom('https://api.modrinth.com/v2/' + kind + suffix, 32 * 1024 ** 2)
    const rows = single ? [payload] : payload
    const expected = new Set(batch)
    if (!Array.isArray(rows)) throw Error('Modrinth вернул неверный список записей.')
    for (const row of rows) {
      if (!expected.delete(row?.id)) throw Error('Modrinth вернул посторонний или повторяющийся идентификатор.')
      records.set(row.id, row)
    }
    if (expected.size) throw Error('В Modrinth отсутствует ' + (kind === 'project' ? 'проект ' : 'версия ') + [...expected][0] + '.')
  }
  return records
}

async function projectTypes(ids) {
  const projects = await modrinthRecords('project', ids)
  const types = new Map()
  for (const project of projects.values()) {
    if (typeof project.project_type !== 'string') throw Error('В ответе Modrinth отсутствует тип проекта.')
    types.set(project.id, project.project_type)
  }
  return types
}

async function resolveContent(pack, entries, installed, report, requiredNames) {
  const mods = entries.filter(f => f.type === 'mod')
  const pins = entries.map(entry => entry.versionId ?? installed.get(entry.projectId)?.versionId).filter(Boolean)
  const pinnedVersions = await modrinthRecords('version', pins)
  const resolved = mods.length ? await resolveProjects({ loader: pack.loader, mcVersion: pack.mcVersion,
    modrinth: mods.map(f => ({ project: f.projectId, versionId: f.versionId })) },
    message => report({ phase: 'verify', message, percent: 2 }),
    { installed, pinnedVersions, lookup: catalogVersion, strictProjects: true, requireLocal: name => requiredNames.add(name),
      limits: { files: maxManifestFiles, requests: 4 * maxManifestFiles, bytes: Infinity },
      fileHashes: new Map(mods.filter(f => f.sha1).map(f => [f.projectId, f.sha1])) }) : []
  for (const entry of entries) {
    if (entry.type === 'mod') continue
    const current = installed.get(entry.projectId)
    const pin = entry.versionId ?? current?.versionId
    const version = pin ? pinnedVersions.get(pin) :
      await catalogVersion(pack, entry.projectId, entry.type)
    if (version?.project_id !== entry.projectId || (pin && version.id !== pin) ||
        !compatible(version, pack, entry.type)) throw Error('Несовместимая версия Modrinth: ' + entry.projectId)
    const sha1 = entry.sha1 ?? (current?.versionId === version.id ? current.sha1 : undefined)
    resolved.push(versionDownload(version, entry.type, sha1))
  }
  // A pinned version alone does not attest the project's content type.
  const types = await projectTypes(resolved.map(file => file.projectId))
  for (const file of resolved) {
    if (types.get(file.projectId) !== storedType(file.path)) throw Error('Тип проекта Modrinth не соответствует файлу «' + file.path + '».')
  }
  return resolved
}

async function installSelection(installDir, pack, entries, cacheDir, managedPaths, report) {
  const types = [...new Set(entries.map(item => item.type))]
  if (!types.length) return []
  for (const type of types) checkPack(pack, type)
  const wanted = new Map(entries.map(item => [item.projectId, item]))
  try {
    return await editContent(installDir, pack.id, types, managedPaths, async ({ files, state, author, root, work, steps }) => {
      const byPath = new Map()
      for (const file of files) {
        const key = modKey(formatFor(file.type).folder + '/' + file.fileName)
        if (!byPath.has(key)) byPath.set(key, [])
        byPath.get(key).push(file)
      }
      const tracked = state.files.filter(file => byPath.has(modKey(file.path)))
      const existing = new Map([...tracked, ...author].filter(f => f.projectId).map(f => [f.projectId, f]))
      const requiredNames = new Set()
      const resolved = await resolveContent(pack, entries, existing, report, requiredNames)
      const imported = await importedMatches(root, files, resolved)
      const removed = new Set(state.removed)
      const next = new Map(state.files.map(file => [file.projectId, file]))
      const planned = new Set()
      for (const [i, mod] of resolved.entries()) {
        const type = storedType(mod.path)
        const known = existing.get(mod.projectId)
        if (known && (known.versionId !== mod.versionId || known.sha1 !== mod.sha1)) {
          throw Error('В сборке установлена другая версия «' + path.posix.basename(known.path) + '».')
        }
        let target = known?.path ?? mod.path
        const aliases = imported.get(type + '/' + mod.sha1) || []
        if (aliases.length > 1) throw Error('Найдены одинаковые файлы: ' + aliases.join(', '))
        if (!known && aliases.length && !byPath.has(modKey(target)) && !author.some(f => modKey(f.path) === modKey(target))) {
          target = aliases[0]
        }
        const key = modKey(target)
        if (planned.has(key)) throw Error('Два проекта устанавливают файл «' + target + '».')
        planned.add(key)
        const original = author.find(file => modKey(file.path) === key)
        if (original && original.sha1 !== mod.sha1) throw Error('Файл конфликтует с авторской сборкой: ' + target)
        const matches = byPath.get(key) || []
        if (matches.length > 1) throw Error('В сборке несколько копий файла «' + target + '».')
        const actual = matches.length ? formatFor(type).folder + '/' + matches[0].fileName : await activeName(root, target)
        const { file, stat } = await destination(root, actual)
        const enabled = actual.replace(/\.disabled$/i, '')
        const finalName = wanted.get(mod.projectId)?.enabled === false ? enabled + '.disabled' : enabled
        const message = 'Modrinth · ' + path.posix.basename(enabled)
        const progress = (fraction, speedMbps = 0) => report({ phase: 'download', message, percent: 5 + 90 * (i + fraction) / resolved.length, speedMbps })
        progress(0)
        if (stat) {
          if (stat.size !== mod.size || await hashFile(file) !== mod.sha1) throw Error('В сборке уже есть другой файл «' + actual + '».')
          if (actual !== finalName) await stageToggle(root, work, steps, actual, finalName)
        } else {
          const limit = type === 'mod' ? MAX_FILE : MAX_ARCHIVE
          const source = await getObject(mod, cacheDir, limit, (done, total, speed) => progress(total ? done / total : 0, speed))
          const stage = path.join(work, 'new-' + steps.length)
          await fs.copyFile(source, stage, fs.constants.COPYFILE_EXCL)
          await verifyArchive(stage, mod.path, type)
          steps.push({ path: finalName, hadFile: false, write: true })
        }
        for (const entry of next.values()) if (modKey(entry.path) === key) next.delete(entry.projectId)
        // Also track projects whose identical bytes came from a plain manifest file or manual import.
        if (!original?.projectId) next.set(mod.projectId, { ...mod, path: enabled,
          mcVersion: pack.mcVersion, ...(type === 'mod' && { loader: pack.loader }) })
        removed.delete(key)
        removed.delete(projectKey(mod.projectId))
        progress(1)
      }
      for (const name of requiredNames) {
        const key = modKey(name)
        if (planned.has(key)) continue
        const matches = byPath.get(key) || []
        if (matches.length !== 1) throw Error('Modrinth не указал ссылку для «' + path.posix.basename(name) + '». Добавьте файл через «Импорт JAR» и повторите установку.')
        if (!matches[0].enabled) {
          const disabled = 'mods/' + matches[0].fileName
          await stageToggle(root, work, steps, disabled, disabled.replace(/\.disabled$/i, ''))
        }
      }
      state.files = [...next.values()]
      state.removed = [...removed]
      report({ phase: 'verify', message: 'Применение файлов сборки', percent: 98 })
      return true
    })
  } catch (error) { throw apiError(error) }
}

async function installContent(installDir, pack, type, projectId, cacheDir, managedPaths, report = () => {}) {
  checkProject(projectId)
  return installSelection(installDir, pack, [{ type, projectId }], cacheDir, managedPaths, report)
}

async function installManifestContent(installDir, pack, files, cacheDir, managedPaths, report = () => {}) {
  if (!Array.isArray(files) || files.length > maxManifestFiles) throw Error('Некорректный список файлов в публикации.')
  const projects = new Set()
  for (const file of files) {
    if (!file || typeof file !== 'object') throw Error('Некорректная запись в манифесте.')
    formatFor(file.type)
    checkProject(file.projectId)
    checkProject(file.versionId)
    if (file.sha1 !== undefined && (typeof file.sha1 !== 'string' || !/^[a-f0-9]{40}$/.test(file.sha1))) throw Error('Некорректный SHA1 файла в публикации.')
    if ((file.enabled !== undefined && typeof file.enabled !== 'boolean') || (file.type !== 'mod' && file.enabled === false)) throw Error('Некорректное состояние файла в публикации.')
    if (projects.has(file.projectId)) throw Error('Повторяющийся проект Modrinth в публикации.')
    projects.add(file.projectId)
  }
  return installSelection(installDir, pack, files, cacheDir, managedPaths, report)
}

const searchMods = (pack, query, offset) => searchContent(pack, 'mod', query, offset)
const installMod = (dir, pack, project, cache, managed, report) => installContent(dir, pack, 'mod', project, cache, managed, report)

module.exports = { searchMods, installMod, searchContent, installContent, installManifestContent, projectTypes, apiError }
