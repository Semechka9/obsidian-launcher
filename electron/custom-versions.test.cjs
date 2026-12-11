const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const AdmZip = require('adm-zip')
const { importCustomVersion, getCustomVersion, listCustomVersions, customVersionPack, resolveCustomProfiles } = require('../dist/services/customVersions.js')
const { libraryPlan } = require('./runtime/manifests.cjs')
const { gameArguments } = require('./runtime/process.cjs')

async function scratch(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-clients-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const shared = path.join(root, 'shared')
  await fs.mkdir(shared)
  return { root, shared }
}
function jar() {
  const archive = new AdmZip()
  archive.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\r\n\r\n'))
  return archive.toBuffer()
}
async function fixture(root, profile, prefix = '') {
  const archive = new AdmZip()
  archive.addFile(prefix + profile.id + '.json', Buffer.from(JSON.stringify(profile)))
  archive.addFile(prefix + profile.id + '.jar', jar())
  archive.addFile(prefix + 'config/settings.txt', Buffer.from('local settings'))
  const file = path.join(root, profile.id + '.zip')
  await fs.writeFile(file, archive.toBuffer())
  return file
}

test('ZIP and directory clients import atomically, preserve support files and persist without replacing existing versions', async t => {
  const { root, shared } = await scratch(t)
  const profile = { id: 'Example Client', inheritsFrom: '1.21.1', mainClass: 'example.Client' }
  const file = await fixture(root, profile, 'bundle/versions/Example Client/')
  const client = await importCustomVersion(shared, file)
  assert.equal(client.id, profile.id)
  assert.equal(client.mcVersion, '1.21.1')
  assert.equal(client.mainClass, profile.mainClass)
  assert.equal(customVersionPack(client).customVersion, client.id)
  assert.deepEqual(await listCustomVersions(shared), [client])
  assert.equal(await fs.readFile(path.join(shared, 'versions', client.id, 'config/settings.txt'), 'utf8'), 'local settings')
  await assert.rejects(importCustomVersion(shared, file), /уже установлена/)
  assert.deepEqual(await fs.readdir(path.join(shared, 'versions')), [client.id])
  const folder = path.join(root, 'folder')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'Second.json'), JSON.stringify({ ...profile, id: 'Second' }))
  await fs.writeFile(path.join(folder, 'Second.jar'), jar())
  await importCustomVersion(shared, folder)
  assert.equal((await listCustomVersions(shared)).length, 2)
  await fs.writeFile(path.join(shared, 'versions', 'Second', 'Second.json'), JSON.stringify({ ...profile, id: '../outside' }))
  await assert.rejects(getCustomVersion(shared, 'Second'), /некорректный профиль/)
})

test('invalid pairs, malicious ZIP paths, mismatched IDs and broken JARs leave no installed client', async t => {
  const { root, shared } = await scratch(t)
  const profile = { id: 'Example', inheritsFrom: '1.21.1', mainClass: 'example.Client' }
  const archive = new AdmZip()
  archive.addFile('Example.json', Buffer.from(JSON.stringify(profile)))
  archive.addFile('Example.jar', jar())
  archive.addFile('escape.txt', Buffer.from('escape'))
  const entry = archive.getEntry('escape.txt')
  entry.entryName = '../escape.txt'
  const bad = path.join(root, 'bad.zip')
  await fs.writeFile(bad, archive.toBuffer())
  await assert.rejects(importCustomVersion(shared, bad), /Недопустимый путь/)
  const folder = path.join(root, 'invalid')
  await fs.mkdir(folder)
  await fs.writeFile(path.join(folder, 'Example.jar'), jar())
  await assert.rejects(importCustomVersion(shared, folder), /одну пару/)
  await fs.writeFile(path.join(folder, 'Example.json'), JSON.stringify({ ...profile, id: 'Other' }))
  await assert.rejects(importCustomVersion(shared, folder), /некорректный профиль/)
  await fs.writeFile(path.join(folder, 'Example.json'), JSON.stringify(profile))
  await fs.writeFile(path.join(folder, 'Example.jar'), 'not a JAR')
  await assert.rejects(importCustomVersion(shared, folder), /корректным архивом/)
  assert.deepEqual(await fs.readdir(path.join(shared, 'versions')), [])
})

test('inheritsFrom chains merge vanilla libraries and arguments while choosing child mainClass and JAR first', async t => {
  const { root, shared } = await scratch(t)
  const middle = { id: 'Parent', inheritsFrom: '1.21.1', mainClass: 'example.Parent', libraries: [{ name: 'example:core:2' }],
    arguments: { game: ['--parent', 'yes'] } }
  const child = { id: 'Child', inheritsFrom: 'Parent', mainClass: 'example.Child', arguments: { game: ['--custom', 'yes'] },
    libraries: [{ name: 'example:extra:1' }] }
  await importCustomVersion(shared, await fixture(root, middle))
  await importCustomVersion(shared, await fixture(root, child))
  const calls = []
  const base = { id: '1.21.1', mainClass: 'net.minecraft.client.main.Main', libraries: [{ name: 'example:core:1' }],
    arguments: { jvm: ['-cp', '${classpath}'], game: ['--username', '${auth_player_name}'] } }
  const { profiles, clients } = await resolveCustomProfiles(shared, 'Child', async (gameRoot, id) => {
    calls.push([gameRoot, id]); return base
  })
  assert.deepEqual(calls, [[shared, '1.21.1']])
  assert.deepEqual(profiles.map(profile => profile.id), ['1.21.1', 'Parent', 'Child'])
  assert.deepEqual(clients, [path.join(shared, 'versions', 'Child', 'Child.jar'), path.join(shared, 'versions', 'Parent', 'Parent.jar')])
  const libraries = libraryPlan(shared, profiles).classpath
  assert.equal(libraries.some(file => file.includes('core-1.jar')), false)
  assert.equal(libraries.some(file => file.includes('core-2.jar')), true)
  const vanillaJar = path.join(shared, 'versions', '1.21.1', '1.21.1.jar')
  const args = gameArguments({ profiles, account: { name: 'Player', uuid: '1'.repeat(32), type: 'offline' },
    settings: { ramGb: 2, width: 1280, height: 720 }, root: shared, instanceDir: root, nativesDir: root,
    client: clients[0], clientJars: [...clients.slice(1), vanillaJar], libraries, logArgs: [],
    assets: { directory: root, index: 'test', legacy: root } })
  assert.equal(args.mainClass, 'example.Child')
  assert.deepEqual(args.game.slice(0, 6), ['--username', 'Player', '--parent', 'yes', '--custom', 'yes'])
  assert.equal(args.classpath.split(path.delimiter)[0], clients[0])
  assert.equal(args.classpath.split(path.delimiter).at(-1), vanillaJar)
  await fs.writeFile(path.join(shared, 'versions', 'Parent', 'Parent.json'), JSON.stringify({ ...middle, inheritsFrom: 'Child' }))
  await assert.rejects(resolveCustomProfiles(shared, 'Child', async () => { throw Error('must not fetch') }), /Циклическое/)
})
