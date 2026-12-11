import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import updater from '../electron/updater.cjs'

const runFile = promisify(execFile)
const { canonicalJson, validateManifest } = updater
const installerBytes = Buffer.alloc(1024 * 1024, 42)
const installerSha = createHash('sha256').update(installerBytes).digest('hex')
const installerUrl = 'https://example.com/Obsidian-Launcher-Setup.exe'
const horizon = {
  build: 'nightly-2026-12-11-abcdef0',
  url: 'https://example.com/horizon-windows-x64.zip',
  size: 123456,
  sha256: 'a'.repeat(64),
}

async function fixture(t) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'obsidian-manifest-'))
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir()))
    await rm(base, { recursive: true, force: true })
  })
  await Promise.all(['scripts', 'electron', 'release'].map(dir => mkdir(path.join(base, dir))))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  await Promise.all([
    copyFile(new URL('./update-manifest.mjs', import.meta.url), path.join(base, 'scripts', 'update-manifest.mjs')),
    copyFile(new URL('../electron/updater.cjs', import.meta.url), path.join(base, 'electron', 'updater.cjs')),
    writeFile(path.join(base, 'package.json'), JSON.stringify({ type: 'module', version: '1.0.1' })),
    writeFile(path.join(base, 'electron', 'update-key.cjs'), 'module.exports = { publicKey: ' + JSON.stringify(publicPem) + ' };\n'),
    writeFile(path.join(base, 'release', 'Obsidian-Launcher-Setup.exe'), installerBytes),
    // Capture the exact signed canonical JSON and keep the nightly request offline.
    writeFile(path.join(base, 'preload.cjs'), `
const crypto = require('node:crypto');
const { writeFileSync } = require('node:fs');
const originalSign = crypto.sign;
crypto.sign = function (algorithm, data, ...args) {
  writeFileSync(process.env.OBSIDIAN_TEST_SIGNED_BODY, data);
  return originalSign.call(this, algorithm, data, ...args);
};
require('node:module').syncBuiltinESMExports();
globalThis.fetch = async function (url) {
  require('node:assert/strict').equal(String(url), 'https://api.github.com/repos/horizon-rust/horizon/releases?per_page=30');
  return new Response(JSON.stringify([{
    tag_name: 'nightly-2026-12-11', target_commitish: 'abcdef0123456789',
    assets: [{ name: 'horizon-windows-x64.zip', size: ${horizon.size}, digest: 'sha256:${horizon.sha256}', browser_download_url: '${horizon.url}' }]
  }]));
};
`),
  ])
  return {
    base,
    publicPem,
    run: (...args) => runFile(process.execPath, [
      '--require', path.join(base, 'preload.cjs'),
      path.join(base, 'scripts', 'update-manifest.mjs'),
      '--installer-url', installerUrl,
      ...args,
    ], {
      cwd: base,
      env: {
        ...process.env,
        OBSIDIAN_RELEASE_REPO: '',
        OBSIDIAN_UPDATE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        OBSIDIAN_TEST_SIGNED_BODY: path.join(base, 'signed-body.json'),
      },
      timeout: 10000,
    }),
  }
}

async function readManifest(f, relativePath = 'release/latest.json') {
  const bytes = await readFile(path.join(f.base, relativePath))
  const body = bytes.toString('utf8')
  const value = JSON.parse(body)
  const checked = validateManifest(body, { publicKey: f.publicPem, channel: 'stable', currentVersion: '1.0.0' })
  const { signature, ...unsigned } = value
  assert.equal(typeof signature, 'string')
  assert.equal(canonicalJson(unsigned), await readFile(path.join(f.base, 'signed-body.json'), 'utf8'))
  assert.equal(body, JSON.stringify(value, null, 2) + '\n')
  assert.equal(checked.isNewer, true)
  assert.deepEqual(checked.installer, { url: installerUrl, size: installerBytes.length, sha256: installerSha })
  return { bytes, value, checked }
}

test('release CLI writes the exact signed manifest without components and the client accepts its JSON bytes', async t => {
  const f = await fixture(t)
  await f.run('--notes', 'Обновление без компонентов')
  const { checked } = await readManifest(f)
  assert.equal(checked.components, null)
  assert.equal(checked.notes, 'Обновление без компонентов')
})

test('release CLI writes the exact signed manifest with components.horizon and the client accepts its JSON bytes', async t => {
  const f = await fixture(t)
  await f.run('--horizon-nightly')
  const { value, checked } = await readManifest(f)
  assert.deepEqual(value.components, { horizon })
  assert.deepEqual(checked.components, { horizon })
  assert.throws(() => validateManifest(JSON.stringify({
    ...value,
    components: { horizon: { ...horizon, sha256: 'b'.repeat(64) } },
  }), { publicKey: f.publicPem, channel: 'stable' }), /Подпись/)
})

test('release CLI regenerates release/latest.json by default and when explicitly selected with --out', async t => {
  const f = await fixture(t)
  await f.run('--notes', 'First release')
  await f.run('--notes', 'Regenerated release')
  assert.equal((await readManifest(f)).checked.notes, 'Regenerated release')
  await f.run('--out', 'release/latest.json', '--notes', 'Explicit release path')
  assert.equal((await readManifest(f)).checked.notes, 'Explicit release path')
})

test('release CLI protects custom --out from overwrites unless --force is set', async t => {
  const f = await fixture(t)
  const output = 'release/archived.json'
  await f.run('--out', output, '--notes', 'Original')
  const { bytes: original } = await readManifest(f, output)
  await assert.rejects(f.run('--out', output, '--notes', 'Replacement'), error => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /--force/)
    return true
  })
  assert.deepEqual(await readFile(path.join(f.base, output)), original)
  await f.run('--out', output, '--notes', 'Replacement', '--force')
  assert.equal((await readManifest(f, output)).checked.notes, 'Replacement')
})
