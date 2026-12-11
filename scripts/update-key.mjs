import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash, generateKeyPairSync } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const privateFile = path.join(root, '.obsidian-update-key.pem')
const publicFile = path.join(root, 'electron', 'update-key.cjs')
const force = process.argv.includes('--force')

async function main() {
  if (!process.argv.includes('--init') && !force) {
    console.error('Использование: node scripts/update-key.mjs --init [--force]')
    process.exitCode = 1
    return
  }
  if (existsSync(publicFile) && !force) {
    const existing = await readFile(publicFile, 'utf8')
    if (existing.includes('BEGIN PUBLIC KEY')) {
      console.error('Публичный ключ уже существует: electron/update-key.cjs')
      console.error('Перегенерация сломает обновления у уже установленных копий. Используйте --force, только если это осознанное решение.')
      process.exitCode = 1
      return
    }
  }
  if (existsSync(privateFile) && !force) {
    console.error('Приватный ключ уже существует: .obsidian-update-key.pem')
    console.error('Не перезаписывайте его без резервной копии. Используйте --force для замены.')
    process.exitCode = 1
    return
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
  await writeFile(privateFile, privatePem, { mode: 0o600 })
  await writeFile(publicFile, [
    "'use strict';",
    '',
    '// Public half of the Ed25519 key that signs release manifests.',
    '// Never place the private key here or anywhere inside the repository.',
    'module.exports = { publicKey: ' + JSON.stringify(publicPem) + ' };',
    '',
  ].join('\n'))
  console.log('Приватный ключ: ' + privateFile)
  console.log('Публичный ключ: ' + publicFile)
  console.log('SHA-256 fingerprint: ' + fingerprint)
  console.log('')
  console.log('Сохраните .obsidian-update-key.pem в надёжном месте и не коммитьте его.')
  console.log('Потеря ключа означает, что новые обновления подписать нельзя.')
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
