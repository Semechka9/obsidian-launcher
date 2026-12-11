import runtimeIO from './runtime/io.cjs'
import coverFiles from './cover.cjs'
import contentTypes from './content-types.cjs'

const apiId = /^[a-zA-Z0-9_-]{1,100}$/
const categories = new Set(Object.keys(contentTypes.formats))

function textField(value, limit, label, multiline = false) {
  const controls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/
  if (typeof value !== 'string' || value.length > limit || controls.test(value) || (!multiline && !value.trim())) {
    throw Error('Проверьте поле «' + label + '» в описании сборки.')
  }
  return value.trim()
}

function portableCover(value) {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > Math.ceil(coverFiles.publishedLimit / 3) * 4 + 32) {
    throw Error('Обложка публикации должна занимать до 512 КБ.')
  }
  if (coverFiles.decodeCover(value).bytes.length > coverFiles.publishedLimit) throw Error('Обложка публикации должна занимать до 512 КБ.')
  return value
}

export function validateCommunityManifest(input) {
  if (!input || input.format !== 1) throw Error('Эта версия манифеста сборки игроков не поддерживается.')
  const { loader, loaderVersion, mcVersion } = input
  if (!runtimeIO.validVersionId(mcVersion) || !['vanilla', 'forge', 'fabric'].includes(loader) ||
      (loader === 'vanilla' ? loaderVersion !== '' : !runtimeIO.validVersionId(loaderVersion))) {
    throw Error('В публикации указана некорректная версия Minecraft или загрузчика.')
  }
  if (!Array.isArray(input.files) || input.files.length > contentTypes.maxManifestFiles) {
    throw Error('В публикации допускается до ' + contentTypes.maxManifestFiles + ' файлов контента.')
  }
  const projects = new Set()
  const files = input.files.map(file => {
    if (!file || !categories.has(file.type) || typeof file.projectId !== 'string' || !apiId.test(file.projectId) ||
        typeof file.versionId !== 'string' || !apiId.test(file.versionId) ||
        (file.enabled !== undefined && typeof file.enabled !== 'boolean') ||
        (file.sha1 !== undefined && (typeof file.sha1 !== 'string' || !/^[a-f0-9]{40}$/i.test(file.sha1)))) {
      throw Error('В публикации есть некорректная ссылка на файл Modrinth.')
    }
    if (projects.has(file.projectId)) throw Error('В публикации повторяется проект Modrinth ' + file.projectId + '.')
    projects.add(file.projectId)
    if (file.type === 'mod' && loader === 'vanilla') throw Error('Для модов публикации требуется Fabric или Forge.')
    if (file.type !== 'mod' && file.enabled === false) throw Error('Отключение в манифесте доступно только для JAR-модов.')
    return { type: file.type, projectId: file.projectId, versionId: file.versionId, enabled: file.enabled !== false,
      ...(file.sha1 && { sha1: file.sha1.toLowerCase() }) }
  })
  // Public manifests contain only the listed pack/file fields. Sender information
  // and archive links never travel with the catalog or installed pack.
  return { format: 1, name: textField(input.name, 80, 'Название'), author: textField(input.author, 64, 'Автор'),
    description: textField(input.description, 2000, 'Описание', true), mcVersion, loader, loaderVersion,
    cover: portableCover(input.cover), files }
}
