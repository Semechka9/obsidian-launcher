import { createHash, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import updater from '../electron/updater.cjs'

const { canonicalJson, compareVersions, parseVersion, normalizeManifest, validateManifest } = updater
const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)

export function signManifest(normalized, privateKey) {
  const signature = sign(null, Buffer.from(canonicalJson(normalized), 'utf8'), privateKey).toString('base64')
  return { ...normalized, signature }
}

function argumentsList(argv) {
  const values = { flags: new Set() }
  const names = ['installer', 'version', 'notes', 'notes-file', 'channel', 'installer-url', 'out', 'repo']
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error('Неизвестный аргумент: ' + token)
    const name = token.slice(2)
    if (name === 'horizon-nightly' || name === 'force') { values.flags.add(name); continue }
    if (!names.includes(name)) throw new Error('Неизвестный аргумент: ' + token)
    const value = argv[++index]
    if (value === undefined) throw new Error('Для --' + name + ' нужно значение.')
    values[name] = value
  }
  return values
}

export function pickNightly(releases) {
  if (!Array.isArray(releases)) throw new Error('GitHub API вернул некорректный список релизов Horizon.')
  for (const release of releases) {
    if (!release || release.draft) continue
    const match = /^nightly-(\d{4}-\d{2}-\d{2})$/.exec(String(release.tag_name || ''))
    if (!match) continue
    const asset = (release.assets || []).find(item => item.name === 'horizon-windows-x64.zip')
    if (!asset) continue
    const digest = /^sha256:([a-f0-9]{64})$/i.exec(String(asset.digest || ''))
    if (!digest) continue
    const commit = String(release.target_commitish || '')
    if (!/^[a-f0-9]{7,40}$/i.test(commit) || !Number.isSafeInteger(asset.size) || asset.size < 1) continue
    return {
      build: 'nightly-' + match[1] + '-' + commit.slice(0, 7).toLowerCase(),
      url: String(asset.browser_download_url || ''),
      size: asset.size,
      sha256: digest[1].toLowerCase(),
    }
  }
  throw new Error('Не найден nightly-релиз Horizon с horizon-windows-x64.zip и digest SHA-256.')
}

async function nightlyTarget() {
  const response = await fetch('https://api.github.com/repos/horizon-rust/horizon/releases?per_page=30', {
    headers: { 'User-Agent': 'Obsidian-Launcher-Updater', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30000),
  })
  if (!response.ok) throw new Error('GitHub API недоступен (HTTP ' + response.status + ').')
  return pickNightly(await response.json())
}

async function sha256File(file) {
  const hash = createHash('sha256')
  const { createReadStream } = await import('node:fs')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function main() {
  const args = argumentsList(process.argv.slice(2))
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const version = args.version || packageJson.version
  parseVersion(version)
  const installerFile = path.resolve(root, args.installer || 'release/Obsidian-Launcher-Setup.exe')
  const defaultOutput = path.join(root, 'release', 'latest.json')
  const output = path.resolve(root, args.out || defaultOutput)
  const installerInfo = await stat(installerFile).catch(() => null)
  if (!installerInfo?.isFile()) throw new Error('Установщик не найден: ' + installerFile)
  if (installerInfo.size < 1024 * 1024) throw new Error('Установщик меньше 1 МБ — похоже, это не собранный файл.')
  let notes = args.notes || ''
  if (args['notes-file']) notes = await readFile(path.resolve(root, args['notes-file']), 'utf8')
  const releaseRepo = process.env.OBSIDIAN_RELEASE_REPO || args.repo
  const installerUrl = args['installer-url'] || (releaseRepo
    ? 'https://github.com/' + releaseRepo + '/releases/download/v' + version + '/' + path.basename(installerFile)
    : '')
  if (!installerUrl) throw new Error('Укажите --installer-url или OBSIDIAN_RELEASE_REPO=owner/repo.')
  let publicKey = ''
  try { publicKey = require(path.join(root, 'electron', 'update-key.cjs')).publicKey || '' }
  catch { throw new Error('Нет electron/update-key.cjs. Сначала выполните npm run update:key.') }
  const privateKey = process.env.OBSIDIAN_UPDATE_PRIVATE_KEY || await readFile(path.join(root, '.obsidian-update-key.pem'), 'utf8')
  const manifest = {
    format: 1,
    channel: args.channel || 'stable',
    version,
    publishedAt: new Date().toISOString(),
    notes,
    installer: {
      url: installerUrl,
      size: installerInfo.size,
      sha256: await sha256File(installerFile),
    },
  }
  if (args.flags.has('horizon-nightly')) manifest.components = { horizon: await nightlyTarget() }
  const normalized = normalizeManifest(manifest, { channel: manifest.channel })
  const signed = signManifest(normalized, privateKey)
  const body = JSON.stringify(signed, null, 2) + '\n'
  const checked = validateManifest(body, { publicKey, channel: manifest.channel })
  if (compareVersions(checked.version, '0.0.0') <= 0) throw new Error('Версия должна быть больше 0.0.0.')
  const overwrite = path.relative(defaultOutput, output) === '' || args.flags.has('force')
  await writeFile(output, body, { flag: overwrite ? 'w' : 'wx' }).catch(error => {
    if (error.code === 'EEXIST') throw new Error('Файл уже существует: ' + output + '. Используйте --force.')
    throw error
  })
  console.log('Манифест: ' + output)
  console.log('Версия: ' + checked.version + ' · канал ' + checked.channel)
  console.log('Установщик: ' + checked.installer.size + ' байт · sha256 ' + checked.installer.sha256)
  if (checked.components?.horizon) console.log('Horizon: ' + checked.components.horizon.build + ' · ' + checked.components.horizon.sha256)
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
