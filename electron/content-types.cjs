const formats = Object.freeze({
  mod: { folder: 'mods', extension: '.jar', local: /\.jar(?:\.disabled)?$/i },
  resourcepack: { folder: 'resourcepacks', extension: '.zip', local: /\.zip$/i },
  shader: { folder: 'shaderpacks', extension: '.zip', local: /\.zip$/i },
})
const maxManifestFiles = 1000

function formatFor(type) {
  if (typeof type !== 'string' || !Object.hasOwn(formats, type)) throw Error('Неизвестный тип контента Minecraft.')
  return formats[type]
}

function storedType(name) {
  if (typeof name !== 'string') return null
  const parts = name.split('/')
  if (parts.length !== 2 || !parts[1]) return null
  return Object.keys(formats).find(type => formats[type].folder === parts[0] &&
    parts[1].toLowerCase().endsWith(formats[type].extension)) || null
}

module.exports = { formats, formatFor, storedType, maxManifestFiles }
