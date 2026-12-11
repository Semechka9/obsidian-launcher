const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const Zip = require('adm-zip')
const { searchMods, installMod } = require('./mod-catalog.cjs')
const { listMods, importMods, toggleMod, removeMod } = require('./library.cjs')
const { readModState, readRemovedMods } = require('./mod-state.cjs')
const { searchContent, listContent, importContent, removeContent, installContent, installManifestContent, inspectContent } = require('./content.cjs')
const { createCustomPack, listCustomPacks, managedPaths } = require('./packs/index.cjs')
const { previewCommunityManifest, installCommunityPack } = require('./community.cjs')
const runtime = require('./runtime/index.cjs')

const pack = { id: 'test-pack', mcVersion: '1.20.1', loader: 'fabric' }
const unmanaged = async () => []

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-mod-test-'))
  const cache = path.join(root, 'cache')
  const content = new Map(), requests = [], hashQueries = []
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()))
    assert.match(path.basename(root), /^obsidian-mod-test-/)
    await fs.rm(root, { recursive: true, force: true })
  })
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    requests.push(url)
    assert.ok(options.headers['User-Agent'])
    if (url.pathname === '/v2/version_files') {
      assert.equal(options.method, 'POST')
      hashQueries.push(JSON.parse(options.body))
    }
    const item = content.get(url.pathname)
    if (item instanceof Response) return item.clone()
    if (Buffer.isBuffer(item)) return new Response(item)
    if (url.pathname === '/v2/versions' || url.pathname === '/v2/projects') {
      const base = url.pathname.slice(0, -1) + '/'
      return Response.json(JSON.parse(url.searchParams.get('ids')).map(id => content.get(base + id)).filter(Boolean))
    }
    return item ? Response.json(item) : new Response(null, { status: 404 })
  })
  function artifact(project, id, filename, type, primary = true) {
    const zip = new Zip()
    const member = { mod: 'fabric.mod.json', resourcepack: 'pack.mcmeta', shader: 'shaders/shaders.properties' }[type]
    zip.addFile(member, Buffer.from(JSON.stringify({ id: project, version: id, filename })))
    const bytes = zip.toBuffer()
    const resource = '/data/' + project + '/versions/' + id + '/' + filename
    content.set(resource, bytes)
    return { filename, primary, hashes: { sha1: createHash('sha1').update(bytes).digest('hex') },
      url: 'https://cdn.modrinth.com' + resource, size: bytes.length }
  }
  function version(project, extra = {}, type = 'mod') {
    const id = extra.id || project + 'v1'
    const filename = project + (type === 'mod' ? '-1.0.jar' : '-1.0.zip')
    const v = { id, project_id: project, date_published: '2024-01-01T12:00:00Z', version_type: 'release',
      loaders: type === 'mod' ? ['fabric'] : type === 'shader' ? ['iris'] : ['minecraft'],
      game_versions: ['1.20.1'], dependencies: [], files: [artifact(project, id, filename, type)], ...extra }
    content.set('/v2/version/' + id, v)
    content.set('/v2/project/' + project, { id: project, project_type: type })
    content.set('/v2/project/' + project + '/version', [v])
    return v
  }
  return { root, cache, content, requests, hashQueries, version, artifact, modsDir: path.join(root, 'instances', pack.id, 'mods'),
    install: project => installMod(root, pack, project, cache, unmanaged) }
}

test('Modrinth search checks each game/loader pair and supports alpha-only releases and pagination', async t => {
  const f = await fixture(t)
  const alpha = f.version('alphaSearch', { version_type: 'alpha' })
  const other = f.version('crossSearch', { loaders: ['forge'] })
  f.content.get('/v2/project/crossSearch/version').push({ ...other, loaders: ['fabric'], game_versions: ['1.21'] })
  const hits = [alpha, other].map(v => ({ project_type: 'mod', project_id: v.project_id, title: v.project_id, description: 'Mod',
    icon_url: 'https://cdn.modrinth.com/data/icon.png', downloads: 420, versions: ['1.20.1'], categories: ['fabric', 'forge'] }))
  f.content.set('/v2/search', { hits, total_hits: 9 })
  const page = await searchMods(pack, 'поиск & тест', 2)
  assert.deepEqual(page, { hits: [{ id: 'alphaSearch', title: 'alphaSearch', description: 'Mod', downloads: 420,
    iconUrl: 'https://cdn.modrinth.com/data/icon.png' }], nextOffset: 4 })
  const search = f.requests[0].searchParams
  assert.equal(search.get('query'), 'поиск & тест')
  assert.equal(search.get('offset'), '2')
  assert.deepEqual(JSON.parse(search.get('facets')), [['project_type:mod'], ['versions:1.20.1'], ['categories:fabric']])
  for (const url of f.requests.slice(1)) {
    assert.deepEqual(JSON.parse(url.searchParams.get('loaders')), ['fabric'])
    assert.deepEqual(JSON.parse(url.searchParams.get('game_versions')), ['1.20.1'])
  }
  await assert.rejects(searchMods({ ...pack, loader: 'vanilla' }), /Fabric или Forge/)
  f.content.set('/v2/search', new Response(null, { status: 429 }))
  await assert.rejects(searchMods(pack), /минуту/)
})

test('one install resolves nested, pinned and circular required dependencies, reuses JARs and isolates instances', async t => {
  const f = await fixture(t)
  const root = f.version('cycleRoot')
  const lib = f.version('cycleLib')
  const third = f.version('cycleThird')
  root.dependencies.push({ project_id: lib.project_id, dependency_type: 'required' }, { project_id: 'optional', dependency_type: 'optional' })
  lib.dependencies.push({ version_id: third.id, dependency_type: 'required' })
  third.dependencies.push({ project_id: root.project_id, dependency_type: 'required' })
  const local = await f.install(root.project_id)
  assert.deepEqual(local.map(f => f.projectId).sort(), ['cycleLib', 'cycleRoot', 'cycleThird'])
  assert.ok(local.every(f => f.enabled && !f.managed))
  assert.equal(f.requests.some(url => url.pathname.includes('optional')), false)
  assert.deepEqual(await listMods(f.root, 'other', unmanaged), [])
  const library = local.find(item => item.projectId === lib.project_id)
  await assert.rejects(removeMod(f.root, 'other', library.id, unmanaged), /недоступен/)
  const toggled = await toggleMod(f.root, pack.id, library.id, false, unmanaged)
  assert.equal(toggled.find(item => item.projectId === lib.project_id).fileName, 'cycleLib-1.0.jar.disabled')
  const previousDownloads = f.requests.filter(url => url.hostname === 'cdn.modrinth.com').length
  assert.ok((await f.install(root.project_id)).every(item => item.enabled))
  assert.equal(f.requests.filter(url => url.hostname === 'cdn.modrinth.com').length, previousDownloads)
  const after = await removeMod(f.root, pack.id, library.id, unmanaged)
  assert.equal(after.length, 2)
  assert.equal((await readModState(path.join(f.modsDir, '..', '.obsidian'))).files.length, 2)
})

test('a checksum error rolls back the entire dependency set and retry preserves imported files', async t => {
  const f = await fixture(t)
  const root = f.version('rollbackRoot')
  const dep = f.version('rollbackDep')
  root.dependencies = [{ project_id: dep.project_id, version_id: dep.id, dependency_type: 'required' }]
  const resource = new URL(dep.files[0].url).pathname
  const bytes = f.content.get(resource)
  const broken = Buffer.from(bytes)
  broken[4] ^= 1
  f.content.set(resource, broken)
  const original = path.join(f.root, 'my.jar')
  await fs.writeFile(original, f.content.get(new URL(root.files[0].url).pathname))
  await importMods(f.root, pack.id, [original], unmanaged)
  await assert.rejects(f.install(root.project_id), /SHA1/)
  assert.deepEqual(await fs.readdir(f.modsDir), ['my.jar'])
  assert.equal((await readModState(path.join(f.modsDir, '..', '.obsidian'))).files.length, 0)
  f.content.set(resource, bytes)
  await f.install(root.project_id)
  assert.deepEqual(await fs.readFile(path.join(f.modsDir, 'my.jar')), await fs.readFile(original))
  const local = await listMods(f.root, pack.id, unmanaged)
  assert.equal(local.length, 2)
  assert.equal(local.find(mod => mod.projectId === root.project_id).fileName, 'my.jar')
  assert.ok(local.some(mod => mod.projectId === dep.project_id))
})

test('incompatible pinned dependencies and mismatched project IDs fail before writing any JAR', async t => {
  const f = await fixture(t)
  const root = f.version('mismatchRoot')
  const dep = f.version('mismatchLib', { loaders: ['forge'] })
  root.dependencies = [{ project_id: dep.project_id, version_id: dep.id, dependency_type: 'required' }]
  await assert.rejects(f.install(root.project_id), /Несовместимая/)
  dep.loaders = ['fabric']
  dep.project_id = 'different'
  await assert.rejects(f.install(root.project_id), /Несовместимая/)
  assert.deepEqual(await fs.readdir(f.modsDir), [])
  assert.equal(f.requests.some(url => url.hostname === 'cdn.modrinth.com'), false)
})

test('a required dependency published with a filename only can be supplied by local import', async t => {
  const f = await fixture(t)
  const root = f.version('externalRoot')
  root.dependencies = [{ project_id: null, version_id: null, file_name: 'external.jar', dependency_type: 'required' }]
  await assert.rejects(f.install(root.project_id), /external\.jar.*Импорт JAR/)
  const lib = f.version('externalLib')
  const source = path.join(f.root, 'external.jar')
  await fs.writeFile(source, f.content.get(new URL(lib.files[0].url).pathname))
  const [imported] = await importMods(f.root, pack.id, [source], unmanaged)
  await toggleMod(f.root, pack.id, imported.id, false, unmanaged)
  const installed = await f.install(root.project_id)
  assert.equal(installed.length, 2)
  assert.ok(installed.every(f => f.enabled))
})

test('removing a managed mod persists the pack override and importing its original bytes restores it', async t => {
  const f = await fixture(t)
  const mod = f.version('authorMod')
  const spec = mod.files[0]
  const name = 'mods/' + spec.filename
  const managed = async root => (await readRemovedMods(path.join(root, '.obsidian'))).has(name.toLowerCase()) ? [] : [name]
  const meta = path.join(f.modsDir, '..', '.obsidian')
  await fs.mkdir(f.modsDir, { recursive: true })
  await fs.mkdir(meta)
  const receipt = { base: [], mods: [{ projectId: mod.project_id, versionId: mod.id, url: spec.url, sha1: spec.hashes.sha1, path: name, size: spec.size }] }
  await fs.writeFile(path.join(meta, 'receipt.json'), JSON.stringify(receipt))
  const original = path.join(f.root, spec.filename)
  await fs.writeFile(original, f.content.get(new URL(spec.url).pathname))
  await fs.copyFile(original, path.join(f.modsDir, spec.filename))
  const [local] = await listMods(f.root, pack.id, managed)
  assert.equal(local.managed, true)
  assert.deepEqual(await removeMod(f.root, pack.id, local.id, managed), [])
  assert.deepEqual(await readRemovedMods(meta), new Set([name.toLowerCase(), 'project:authormod']))
  assert.equal(await fs.readFile(path.join(meta, 'receipt.json'), 'utf8'), JSON.stringify(receipt))
  const [restored] = await importMods(f.root, pack.id, [original], managed)
  assert.equal(restored.projectId, mod.project_id)
  assert.equal(restored.managed, true)
  assert.equal((await readRemovedMods(meta)).size, 0)
})

test('Vanilla searches each ZIP project type by game version, independently of mod loaders', async t => {
  const f = await fixture(t)
  const vanilla = { ...pack, loader: 'vanilla' }
  for (const type of ['resourcepack', 'shader']) {
    const good = f.version('zipSearch' + type, {}, type)
    const wrongGame = f.version('oldZip' + type, { game_versions: ['1.14'] }, type)
    const hits = [good, wrongGame].map(v => ({ project_type: type, project_id: v.project_id, title: v.project_id,
      versions: [pack.mcVersion], downloads: 5, categories: v.loaders }))
    f.content.set('/v2/search', { hits: [...hits, { ...hits[0], project_type: 'mod' }], total_hits: 3 })
    f.requests.length = 0
    const page = await searchContent(vanilla, type, 'поиск')
    assert.deepEqual(page.hits.map(h => h.id), [good.project_id])
    assert.equal(page.nextOffset, null)
    assert.deepEqual(JSON.parse(f.requests[0].searchParams.get('facets')), [['project_type:' + type], ['versions:1.20.1']])
    for (const request of f.requests.slice(1)) {
      assert.equal(request.searchParams.has('loaders'), false)
      assert.deepEqual(JSON.parse(request.searchParams.get('game_versions')), [pack.mcVersion])
    }
    const [file] = await installContent(f.root, vanilla, type, good.project_id, f.cache, unmanaged)
    assert.equal(file.type, type)
    assert.equal(file.versionId, good.id)
    assert.deepEqual(await listContent(f.root, 'other-pack', type, unmanaged), [])
  }
})

test('local ZIP operations are atomic and files with the same name remain isolated by category', async t => {
  const f = await fixture(t)
  const v = f.version('localTexture', {}, 'resourcepack')
  const source = path.join(f.root, 'Local.ZIP')
  await fs.writeFile(source, f.content.get(new URL(v.files[0].url).pathname))
  const broken = path.join(f.root, 'second.zip')
  await fs.writeFile(broken, 'not a ZIP')
  await assert.rejects(importContent(f.root, pack.id, 'resourcepack', [source, broken], unmanaged), /архивом ZIP/)
  assert.deepEqual(await listContent(f.root, pack.id, 'resourcepack', unmanaged), [])
  const [texture] = await importContent(f.root, pack.id, 'resourcepack', [source], unmanaged)
  const [shader] = await importContent(f.root, pack.id, 'shader', [source], unmanaged)
  assert.equal(texture.fileName, 'Local.ZIP')
  assert.notEqual(texture.id, shader.id)
  await assert.rejects(removeContent(f.root, pack.id, 'shader', texture.id, unmanaged), /недоступен/)
  assert.deepEqual(await removeContent(f.root, pack.id, 'resourcepack', texture.id, unmanaged), [])
  assert.deepEqual(await listContent(f.root, pack.id, 'shader', unmanaged), [shader])
  assert.deepEqual(await fs.readFile(path.join(f.root, 'instances', pack.id, 'shaderpacks', 'Local.ZIP')), await fs.readFile(source))
})

test('an export identifies renamed secondary ZIPs by SHA1 and lists unrecognized files explicitly', async t => {
  const f = await fixture(t)
  const textures = f.version('knownTexture', {}, 'resourcepack')
  const variant = f.artifact(textures.project_id, textures.id, 'alternate.zip', 'resourcepack', false)
  textures.files.push(variant)
  const local = path.join(f.root, 'My Textures.zip')
  await fs.writeFile(local, f.content.get(new URL(variant.url).pathname))
  await importContent(f.root, pack.id, 'resourcepack', [local], unmanaged)
  // The same ZIP in the shaders directory is not a shader project.
  await importContent(f.root, pack.id, 'shader', [local], unmanaged)
  const unknown = f.version('privateShader', {}, 'shader').files[0]
  const localShader = path.join(f.root, 'personal.zip')
  await fs.writeFile(localShader, f.content.get(new URL(unknown.url).pathname))
  await importContent(f.root, pack.id, 'shader', [localShader], unmanaged)
  f.content.set('/v2/version_files', { [variant.hashes.sha1]: textures })
  const snapshot = await inspectContent(f.root, pack, unmanaged)
  assert.deepEqual(snapshot.files, [{ type: 'resourcepack', projectId: textures.project_id, versionId: textures.id,
    sha1: variant.hashes.sha1, enabled: true }])
  assert.deepEqual(snapshot.unrecognized.sort(), ['shaderpacks/My Textures.zip', 'shaderpacks/personal.zip'])
  assert.equal(f.hashQueries.length, 1)
  assert.equal(f.hashQueries[0].algorithm, 'sha1')
  assert.deepEqual(f.hashQueries[0].hashes.sort(), [variant.hashes.sha1, unknown.hashes.sha1].sort())
  await assert.rejects(installManifestContent(f.root, pack, [{ ...snapshot.files[0], type: 'shader' }], f.cache, unmanaged), /Тип проекта/)
  await assert.rejects(installManifestContent(f.root, pack, [{ ...snapshot.files[0], sha1: '0'.repeat(40) }], f.cache, unmanaged), /отсутствует запрошенный файл/)
  await assert.rejects(installManifestContent(f.root, { ...pack, mcVersion: '1.8' }, snapshot.files, f.cache, unmanaged), /Несовместимая версия/)
  assert.equal(f.requests.some(url => url.hostname === 'cdn.modrinth.com'), false)
  f.content.set('/v2/version_files', new Response(null, { status: 429 }))
  await assert.rejects(inspectContent(f.root, pack, unmanaged), /минуту/)
})

test('community installation restores pinned mods, dependencies, secondary packs and shaders only after runtime preparation succeeds', async t => {
  const f = await fixture(t)
  const source = await createCustomPack(f.root, { name: 'Original', ...pack, loaderVersion: '0.16.14' })
  const mod = f.version('publishedMod'), dependency = f.version('publishedLib')
  mod.dependencies = [{ project_id: dependency.project_id, version_id: dependency.id, dependency_type: 'required' }]
  const textures = f.version('publishedTexture', {}, 'resourcepack'), shader = f.version('publishedShader', {}, 'shader')
  const variant = f.artifact(textures.project_id, textures.id, 'textures-64x.zip', 'resourcepack', false)
  textures.files.push(variant)
  const mods = await installContent(f.root, source, 'mod', mod.project_id, f.cache, managedPaths)
  await toggleMod(f.root, source.id, mods.find(item => item.projectId === mod.project_id).id, false, managedPaths)
  await installContent(f.root, source, 'shader', shader.project_id, f.cache, managedPaths)
  const local = path.join(f.root, '64x.zip')
  await fs.writeFile(local, f.content.get(new URL(variant.url).pathname))
  await importContent(f.root, source.id, 'resourcepack', [local], managedPaths)
  f.content.set('/v2/version_files', { [variant.hashes.sha1]: textures })
  const { manifest, unrecognized } = await previewCommunityManifest({ installDir: f.root, id: source.id, author: 'Player', description: '64x' })
  assert.deepEqual(unrecognized, [])
  assert.equal(manifest.files.length, 4)
  assert.deepEqual(f.hashQueries, [{ algorithm: 'sha1', hashes: [variant.hashes.sha1] }])
  assert.equal(manifest.files.find(item => item.projectId === mod.project_id).enabled, false)
  const instances = path.join(f.root, 'instances')
  await fs.writeFile(path.join(instances, source.id, 'saves', 'world'), 'mine')
  const onlySource = async () => assert.deepEqual((await listCustomPacks(f.root)).map(pack => pack.id), [source.id])
  let breakRuntime = true
  const preparation = t.mock.method(runtime, 'prepareGame', async ({ pack: installing, gameRoot, instanceDir }) => {
    assert.equal(gameRoot, path.join(f.root, 'shared'))
    assert.equal(installing.loaderVersion, source.loaderVersion)
    assert.equal(path.basename(instanceDir), installing.id)
    await onlySource()
    assert.deepEqual(await fs.readFile(path.join(instanceDir, 'resourcepacks', variant.filename)), await fs.readFile(local))
    if (breakRuntime) throw Error('runtime offline')
  })
  const install = () => installCommunityPack({ manifest, settings: { installDir: f.root }, cacheDir: f.cache })
  const artifactPath = new URL(variant.url).pathname
  const bytes = f.content.get(artifactPath)
  f.content.set(artifactPath, Buffer.from('broken'))
  await assert.rejects(install(), /SHA1/)
  assert.equal(preparation.mock.callCount(), 0)
  assert.deepEqual(await fs.readdir(instances), [source.id])
  f.content.set(artifactPath, bytes)
  await assert.rejects(install(), /runtime offline/)
  assert.deepEqual(await fs.readdir(instances), [source.id])
  breakRuntime = false
  f.requests.length = 0
  const installed = await install()
  assert.equal(preparation.mock.callCount(), 2)
  assert.notEqual(installed.id, source.id)
  assert.equal(installed.author, 'Player')
  assert.equal(installed.description, '64x')
  assert.equal(f.requests.some(url => url.pathname.endsWith('/version')), false)
  assert.deepEqual((await fs.readdir(path.join(instances, installed.id, 'mods'))).sort(), [dependency.files[0].filename, mod.files[0].filename + '.disabled'].sort())
  assert.deepEqual(await fs.readdir(path.join(instances, installed.id, 'shaderpacks')), [shader.files[0].filename])
  assert.deepEqual(await fs.readdir(path.join(instances, installed.id, 'saves')), [])
  assert.equal(await fs.readFile(path.join(instances, source.id, 'saves', 'world'), 'utf8'), 'mine')
  const snapshot = await inspectContent(f.root, installed, managedPaths)
  const order = (a, b) => a.projectId.localeCompare(b.projectId)
  assert.deepEqual(snapshot.files.sort(order), manifest.files.sort(order))
  assert.deepEqual(snapshot.unrecognized, [])
  assert.equal(f.hashQueries.length, 1)
  f.version(textures.project_id, { id: 'textureV2', date_published: '2025-01-01T00:00:00Z' }, 'resourcepack')
  const verified = await installContent(f.root, installed, 'resourcepack', textures.project_id, f.cache, managedPaths)
  assert.deepEqual(verified.map(item => item.fileName), [variant.filename])
})

test('large publications fetch exact version and project metadata in batches', async t => {
  const f = await fixture(t)
  const manifest = Array.from({ length: 402 }, (_, i) => {
    const version = f.version('bulk' + i)
    return { type: 'mod', projectId: version.project_id, versionId: version.id, sha1: version.files[0].hashes.sha1 }
  })
  const installed = await installManifestContent(f.root, pack, manifest, f.cache, unmanaged)
  assert.equal(installed.length, manifest.length)
  const requests = f.requests.filter(url => url.hostname === 'api.modrinth.com')
  assert.ok(requests.length < 30)
  for (const url of requests) assert.ok(['/v2/versions', '/v2/projects'].includes(url.pathname))
  assert.equal(new Set(installed.map(file => file.versionId)).size, manifest.length)
})
