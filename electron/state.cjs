const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const totalRamGb = Math.round(os.totalmem() / 2 ** 30 * 10) / 10
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function defaultSettings(userDir) {
  return {
    ramGb: Math.max(2, Math.min(6, Math.floor(totalRamGb / 2))),
    width: 1280,
    height: 720,
    javaPath: '',
    jvmArgs: '',
    installDir: path.join(userDir, 'library'),
    catalogUrl: '',
  }
}

function fixedInteger(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} — целое число от ${min} до ${max}.`)
  }
  return value
}

function stringValue(value, limit) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) {
    throw new Error('Недопустимое значение настройки.')
  }
  return value.trim()
}

function absolutePath(value) {
  const location = stringValue(value, 4096)
  if (!path.isAbsolute(location)) throw new Error('Выберите абсолютный путь на диске.')
  return path.resolve(location)
}

function validateInstallPath(value, { userDir, packaged } = {}) {
  const location = absolutePath(value)
  if (packaged) {
    const relative = path.relative(path.resolve(userDir), location)
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('В установленном лаунчере выберите папку внутри ' + userDir + '.')
    }
  }
  return location
}

async function checkInstallDirectory(value, policy) {
  const location = validateInstallPath(value, policy)
  if (!policy.packaged) return
  let current = path.resolve(policy.userDir)
  for (const part of path.relative(current, location).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const stat = await fs.lstat(current).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) break
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Папка библиотеки должна находиться внутри данных лаунчера и не содержать ссылок: ' + current)
    }
  }
}

function validateSettings(patch, policy) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Некорректные настройки.')
  const result = {}
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'ramGb': result.ramGb = fixedInteger(value, 2, 32, 'Объём памяти'); break
      case 'width': result.width = fixedInteger(value, 320, 16384, 'Ширина окна'); break
      case 'height': result.height = fixedInteger(value, 240, 16384, 'Высота окна'); break
      case 'jvmArgs': result.jvmArgs = stringValue(value, 8192); break
      case 'installDir': result.installDir = validateInstallPath(value, policy); break
      case 'javaPath':
        result.javaPath = value === '' ? '' : absolutePath(value)
        if (result.javaPath && !/^javaw?(?:\.exe)?$/i.test(path.basename(result.javaPath))) {
          throw new Error('Укажите исполняемый файл java или javaw.')
        }
        break
      case 'catalogUrl': {
        const input = stringValue(value, 4096)
        if (input) {
          let url
          try { url = new URL(input) } catch { throw new Error('Укажите HTTPS-ссылку на modpacks.json.') }
          const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
          if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password) {
            throw new Error('Для каталога требуется HTTPS или локальный HTTP-сервер.')
          }
        }
        result.catalogUrl = input
        break
      }
      default: throw new Error('Неизвестная настройка лаунчера.')
    }
  }
  return result
}

async function createStore(userDir, { packaged = false } = {}) {
  const policy = { userDir, packaged }
  await fs.mkdir(userDir, { recursive: true, mode: 0o700 })
  const file = path.join(userDir, 'launcher-state.json')
  let saved = {}
  try {
    saved = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new SyntaxError('state')
  } catch (error) {
    if (error instanceof SyntaxError) await fs.rename(file, path.join(userDir, `launcher-state.corrupt-${Date.now()}.json`))
    else if (error.code !== 'ENOENT') throw error
  }
  const settings = defaultSettings(userDir)
  const warnings = []
  for (const [key, value] of Object.entries(saved.settings || {})) {
    try {
      const valid = validateSettings({ [key]: value }, policy)
      if (key === 'installDir') await checkInstallDirectory(valid.installDir, policy)
      Object.assign(settings, valid)
    } catch {
      if (packaged && key === 'installDir') warnings.push('Библиотека размещена в ' + settings.installDir + '. Прежняя папка вне данных лаунчера или недоступна; её файлы сохранены на месте.')
    }
  }
  await checkInstallDirectory(settings.installDir, policy)
  let state = { version: 1, settings, account: saved.account || null }
  let pending = Promise.resolve()
  return {
    read: () => state,
    warnings,
    update(transform) {
      const write = pending.then(async () => {
        const next = transform(state)
        await checkInstallDirectory(next.settings.installDir, policy)
        const temp = path.join(userDir, `.launcher-state-${randomUUID()}.tmp`)
        try {
          await fs.writeFile(temp, JSON.stringify(next, null, 2), { flag: 'wx', mode: 0o600 })
          await fs.rename(temp, file)
          state = next
        } finally {
          await fs.rm(temp, { force: true })
        }
        return state
      })
      pending = write.catch(() => {})
      return write
    },
  }
}

module.exports = { createStore, guid, totalRamGb, validateSettings }
