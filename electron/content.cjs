const { formats, formatFor } = require('./content-types.cjs')
const { listContent, importContent, removeContent, scanContent, scopedDirectory } = require('./library.cjs')
const { searchContent, installContent, installManifestContent, apiError, projectTypes } = require('./mod-catalog.cjs')
const { destination } = require('./packs/paths.cjs')
const { withInstance } = require('./packs/transaction.cjs')
const { compatible, versionDownload } = require('./packs/modrinth.cjs')
const { hashFile, jsonFrom } = require('./packs/transport.cjs')
const { modKey } = require('./mod-state.cjs')

async function identifyHashes(hashes) {
  const versions = new Map()
  for (let start = 0; start < hashes.length; start += 100) {
    const batch = hashes.slice(start, start + 100)
    const result = await jsonFrom('https://api.modrinth.com/v2/version_files', 24 * 1024 ** 2, { algorithm: 'sha1', hashes: batch })
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('Modrinth вернул неверный ответ на поиск по SHA1.')
    for (const hash of batch) if (Object.hasOwn(result, hash)) versions.set(hash, result[hash])
  }
  return versions
}

async function inspectContent(installDir, pack, managedPaths) {
  const root = await scopedDirectory(installDir, ['instances', pack.id])
  if (!root) throw Error('Сборка больше недоступна.')
  try {
    return await withInstance(root, async meta => {
      const snapshot = await scanContent(root, pack.id, Object.keys(formats), managedPaths, meta)
      const known = new Map([...snapshot.state.files, ...snapshot.author].filter(f => f.projectId).map(f => [modKey(f.path), f]))
      const files = [], unrecognized = [], pending = [], projects = new Set()
      const add = (entry, ref) => {
        if (projects.has(ref.projectId)) { unrecognized.push(entry.path); return }
        projects.add(ref.projectId)
        files.push({ type: entry.type, projectId: ref.projectId, versionId: ref.versionId, sha1: entry.sha1, enabled: entry.enabled })
      }
      for (const item of snapshot.files) {
        const name = formatFor(item.type).folder + '/' + item.fileName
        if (item.type === 'mod' && pack.loader === 'vanilla') { unrecognized.push(name); continue }
        const { file, stat } = await destination(root, name)
        if (!stat) throw Error('Файлы сборки изменились. Повторите публикацию.')
        const entry = { type: item.type, path: name, enabled: item.enabled, size: stat.size, sha1: await hashFile(file) }
        const ref = known.get(modKey(name))
        if (ref?.sha1 === entry.sha1 && ref.size === stat.size && ref.mcVersion === pack.mcVersion &&
            (item.type !== 'mod' || ref.loader === pack.loader)) add(entry, ref)
        else pending.push(entry)
      }
      // Manually imported and externally replaced files can have arbitrary names.
      // Only send their digests. Match the exact artifact, including secondary files of a release.
      const versions = await identifyHashes([...new Set(pending.map(f => f.sha1))])
      const ids = pending.flatMap(entry => {
        const version = versions.get(entry.sha1)
        return compatible(version, pack, entry.type) ? [version.project_id] : []
      })
      const types = await projectTypes(ids)
      for (const entry of pending) {
        const version = versions.get(entry.sha1)
        if (!compatible(version, pack, entry.type) || types.get(version.project_id) !== entry.type) { unrecognized.push(entry.path); continue }
        const matches = Array.isArray(version.files) && version.files.some(f => f?.hashes?.sha1?.toLowerCase() === entry.sha1 &&
          f.size === entry.size && typeof f.filename === 'string' && f.filename.toLowerCase().endsWith(formatFor(entry.type).extension))
        if (!matches) { unrecognized.push(entry.path); continue }
        add(entry, versionDownload(version, entry.type, entry.sha1))
      }
      return { files, unrecognized }
    })
  } catch (error) { throw apiError(error) }
}

module.exports = { listContent, importContent, removeContent, searchContent, installContent, inspectContent, installManifestContent }
