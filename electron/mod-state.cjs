const path = require('node:path')
const { relativeName, readJson } = require('./packs/paths.cjs')
const { checkedLockedFile, checkedLockedFiles } = require('./packs/modrinth.cjs')
const { storedType } = require('./content-types.cjs')

const userReceipt = 'user-mods.json'
const modKey = file => file.replace(/\.disabled$/i, '').toLowerCase()
const projectKey = id => 'project:' + id.toLowerCase()

async function readModState(meta) {
  const data = await readJson(path.join(meta, userReceipt))
  if (!data) return { format: 1, files: [], removed: [] }
  return checkedModState(data)
}

function checkedModState(data) {
  if (data.format !== 1 || !Array.isArray(data.files) || data.files.length > 10000 ||
      !Array.isArray(data.removed) || data.removed.length > 30000) throw Error('Повреждён реестр пользовательских модов.')
  const files = data.files.map(file => {
    const checked = checkedLockedFile(file, storedType(file.path))
    if (typeof file.mcVersion === 'string' && file.mcVersion.length <= 200) checked.mcVersion = file.mcVersion
    if (file.loader === 'fabric' || file.loader === 'forge') checked.loader = file.loader
    return checked
  })
  if (new Set(files.map(f => f.projectId)).size !== files.length ||
      new Set(files.map(f => modKey(f.path))).size !== files.length) throw Error('В реестре модов найдены дубликаты.')
  for (const key of data.removed) {
    if (typeof key !== 'string' || !(/^project:[a-z0-9_-]{1,100}$/.test(key) ||
      (storedType(key) && relativeName(key) === key.toLowerCase()))) throw Error('Повреждена запись об удалённом файле.')
  }
  return { format: 1, files, removed: data.removed }
}

async function readRemovedMods(meta) {
  return new Set((await readModState(meta)).removed)
}

async function readAuthorMods(meta) {
  const receipt = await readJson(path.join(meta, 'receipt.json'))
  if (!receipt) return []
  const base = (receipt.base || []).filter(f => storedType(f.path))
  return [...base, ...checkedLockedFiles(receipt.mods || [])]
}

module.exports = { userReceipt, readModState, checkedModState, readRemovedMods, readAuthorMods, modKey, projectKey }
