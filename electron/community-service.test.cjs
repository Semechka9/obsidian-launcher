const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { CommunityService, openCommunityService } = require('../dist/services/communityService.js')
const { validateCommunityManifest } = require('./community-manifest.mjs')

async function directory(t) {
  const base = path.resolve(os.tmpdir())
  const root = await fs.mkdtemp(path.join(base, 'obsidian-community-test-'))
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), base)
    assert.match(path.basename(root), /^obsidian-community-test-/)
    await fs.rm(root, { recursive: true, force: true })
  })
  return root
}

const snapshot = { format: 1, name: 'Night Garden', author: 'Iris', description: 'Ночной лес', mcVersion: '1.21.1',
  loader: 'fabric', loaderVersion: '0.16.14', cover: null, files: [
    { type: 'shader', projectId: 'project2', versionId: 'version2' },
    { type: 'mod', projectId: 'project1', versionId: 'version1', enabled: false, sha1: 'a'.repeat(40) }
  ] }

const telemetry = {
  ip: '203.0.113.15',
  system: { platform: 'test-platform', arch: 'test-arch', release: 'test-release', version: 'Test Operating System',
    cpu: { model: 'Test CPU', cores: 8 }, ramGb: 16, hostname: 'test-computer', username: 'test-user' },
  account: { name: 'Iris', type: 'offline' }
}

function row(manifest, status = 'pending', createdAt = new Date().toISOString()) {
  return { id: randomUUID(), created_at: createdAt, status, manifest: validateCommunityManifest(manifest),
    name: manifest.name, author: manifest.author, description: manifest.description,
    mc_version: manifest.mcVersion, loader: manifest.loader, cover_url: manifest.cover }
}

async function supabase(t, collect = async () => structuredClone(telemetry)) {
  const root = await directory(t)
  const records = new Map()
  const requests = []
  const telemetryCalls = []
  let available = true
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const parts = []
    for await (const part of req) parts.push(part)
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : undefined
    requests.push({ path: url.pathname, params: url.searchParams, method: req.method, headers: req.headers, body })
    const send = (status, data) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    if (!available) return send(503, { message: 'Каталог временно недоступен' })
    if (url.pathname !== '/rest/v1/community_packs') return send(404, { message: 'Unknown endpoint' })
    if (req.method === 'POST') {
      if (body.status !== 'pending') return send(403, { message: 'Разрешены только заявки на проверку' })
      const record = { id: randomUUID(), created_at: new Date().toISOString(), ...body }
      records.set(record.id, record)
      res.writeHead(201).end()
      return
    }
    if (req.method !== 'GET') return send(403, { message: 'Прямое изменение запрещено' })
    let selected = [...records.values()]
    for (const field of ['id', 'status']) {
      const filter = url.searchParams.get(field)
      if (filter) selected = selected.filter(record => record[field] === filter.slice(3))
    }
    selected.sort((a, b) => b.created_at.localeCompare(a.created_at))
    const offset = Number(url.searchParams.get('offset') || 0)
    const limit = Number(url.searchParams.get('limit') || selected.length)
    return send(200, selected.slice(offset, offset + limit))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const service = new CommunityService(root, validateCommunityManifest, endpoint, 'sb_publishable_test', async account => {
    telemetryCalls.push(account)
    return collect(account)
  })
  return { root, endpoint, service, records, requests, telemetryCalls, offline() { available = false } }
}

test('a submitted pack stays outside the approved catalog until Telegram changes its status', async t => {
  const { service, records, requests } = await supabase(t)
  await service.submitPackForReview(snapshot)
  assert.equal(records.size, 1)
  const submission = requests[0]
  assert.equal(submission.method, 'POST')
  assert.equal(submission.path, '/rest/v1/community_packs')
  assert.deepEqual(Object.keys(submission.body).sort(),
    ['author', 'cover_url', 'description', 'loader', 'manifest', 'mc_version', 'name', 'review_data', 'status'])
  assert.deepEqual(submission.body, {
    name: snapshot.name, author: snapshot.author, description: snapshot.description, mc_version: snapshot.mcVersion,
    loader: snapshot.loader, cover_url: snapshot.cover, manifest: submission.body.manifest, review_data: { telemetry }, status: 'pending'
  })
  assert.deepEqual(new Set(submission.body.manifest.files.map(file => file.projectId)), new Set(['project1', 'project2']))
  assert.equal(submission.body.manifest.files.find(file => file.type === 'mod').enabled, false)
  assert.equal(submission.body.manifest.files.find(file => file.type === 'mod').sha1, 'a'.repeat(40))
  assert.deepEqual((await service.fetchApprovedPacks()).entries, [])
  const [stored] = records.values()
  assert.match(stored.id, /^[a-f0-9-]{36}$/)
  assert.equal(stored.manifest.name, snapshot.name)
  assert.equal(stored.manifest.files.length, snapshot.files.length)
  await assert.rejects(service.get(stored.id))
  assert.equal(stored.status, 'pending')
  assert.deepEqual((await service.list()).entries, [])
  // Simulate the separate Telegram bot's server-side decision, without a launcher write.
  stored.status = 'approved'
  const approvedEntry = { id: stored.id, publishedAt: stored.created_at, manifest: stored.manifest }
  assert.deepEqual((await service.fetchApprovedPacks()).entries, [approvedEntry])
  assert.deepEqual(await service.get(stored.id), approvedEntry)
  assert.ok(requests.every(request => request.path === '/rest/v1/community_packs'))
  assert.ok(requests.every(request => request.method === 'GET' || request.method === 'POST'))
  assert.equal(requests.filter(request => request.method === 'POST').length, 1)
  for (const request of requests) {
    assert.equal(request.headers.apikey, 'sb_publishable_test')
    assert.equal(request.headers.authorization, 'Bearer sb_publishable_test')
    assert.equal(request.headers['content-type'], 'application/json')
    if (request.method === 'GET') {
      assert.equal(request.params.get('status'), 'eq.approved')
      const selected = request.params.get('select')?.split(',') || []
      assert.deepEqual(selected, ['id', 'created_at', 'status', 'manifest'])
    }
  }
})

test('a pack rejected outside the launcher stays hidden and cannot be installed', async t => {
  const { service, records, requests } = await supabase(t)
  await service.publish(snapshot)
  const [stored] = records.values()
  stored.status = 'rejected'
  assert.deepEqual((await service.list()).entries, [])
  await assert.rejects(service.get(stored.id))
  assert.equal(requests.filter(request => request.method === 'POST').length, 1)
})

test('submission keeps fresh sender telemetry private and public catalog reads never recollect it', async t => {
  const { service, requests, records, telemetryCalls } = await supabase(t)
  const account = { name: 'Iris', type: 'offline' }
  await service.fetchApprovedPacks()
  assert.equal(telemetryCalls.length, 0)
  await service.submitPackForReview({ ...snapshot, telemetry: { ip: 'forged-input' },
    zipUrl: 'https://private.example.invalid/submission.zip', review_data: { telemetry: { ip: 'forged-review' } },
    files: snapshot.files.map(file => ({ ...file, downloadUrl: 'https://private.example.invalid/file.zip', hostname: 'forged-host' })) }, account)
  assert.deepEqual(telemetryCalls, [account])
  const submission = requests.find(request => request.method === 'POST')
  assert.deepEqual(submission.body.review_data, { telemetry })
  assert.equal(submission.body.manifest.telemetry, undefined)
  assert.equal(submission.body.manifest.review_data, undefined)
  assert.equal(submission.body.manifest.zipUrl, undefined)
  assert.ok(submission.body.manifest.files.every(file => !('downloadUrl' in file) && !('hostname' in file)))
  assert.equal('telemetry' in submission.body, false)
  const [stored] = records.values()
  assert.deepEqual(stored.review_data, { telemetry })
  assert.equal(stored.manifest.telemetry, undefined)
  stored.status = 'approved'
  for (const entry of [(await service.fetchApprovedPacks()).entries[0], await service.get(stored.id)]) {
    assert.equal(entry.review_data, undefined)
    assert.equal(entry.manifest.telemetry, undefined)
    assert.equal(JSON.stringify(entry).includes(telemetry.ip), false)
    assert.equal(JSON.stringify(entry).includes(telemetry.system.hostname), false)
  }
  assert.equal(telemetryCalls.length, 1)
})

test('legacy or forged sensitive fields never survive public manifest parsing or catalog reads', async t => {
  const extras = { telemetry, ip: telemetry.ip, hostname: 'private-host', username: 'private-user',
    system: telemetry.system, account: telemetry.account, review_data: { telemetry },
    archiveUrl: 'https://private.example.invalid/archive.zip', zip_url: 'https://private.example.invalid/review.zip' }
  const enriched = validateCommunityManifest({ ...snapshot, ...extras,
    files: snapshot.files.map(file => ({ ...file, ...extras })) })
  assert.deepEqual(enriched, validateCommunityManifest(snapshot))
  const { service, records } = await supabase(t)
  const legacy = row(snapshot, 'approved')
  legacy.review_data = { telemetry, archive_url: extras.archiveUrl }
  Object.assign(legacy.manifest, extras)
  legacy.manifest.files.forEach(file => Object.assign(file, extras))
  records.set(legacy.id, legacy)
  const publicManifest = validateCommunityManifest(snapshot)
  publicManifest.files.reverse()
  for (const entry of [(await service.fetchApprovedPacks()).entries[0], await service.get(legacy.id)]) {
    assert.deepEqual(entry, { id: legacy.id, publishedAt: legacy.created_at, manifest: publicManifest })
    assert.equal(JSON.stringify(entry).includes('private.example.invalid'), false)
    assert.equal(JSON.stringify(entry).includes(telemetry.ip), false)
  }
})

test('an unexpected telemetry collector failure falls back and still submits the pack', async t => {
  const { service, records, requests } = await supabase(t, async () => { throw Error('collector unavailable') })
  await service.submitPackForReview(snapshot, { name: 'Iris', type: 'offline', accessToken: 'secret' })
  assert.equal(records.size, 1)
  const stored = requests[0].body.review_data.telemetry
  assert.equal(stored.ip, 'Не определён')
  assert.equal(stored.system.hostname, 'Не определён')
  assert.equal(stored.system.cpu.cores, null)
  assert.equal(stored.system.ramGb, null)
  assert.deepEqual(stored.account, { name: 'Iris', type: 'offline' })
  assert.equal(JSON.stringify(stored).includes('secret'), false)
  assert.equal(requests[0].body.manifest.telemetry, undefined)
})

test('the approved catalog paginates in created_at descending order and excludes other statuses', async t => {
  const { service, records, requests } = await supabase(t)
  const approved = Array.from({ length: 10 }, (_, index) => row({ ...snapshot, name: 'Approved ' + index },
    'approved', new Date(Date.UTC(2026, 0, index + 1)).toISOString()))
  const pending = row({ ...snapshot, name: 'Needs review' })
  for (const record of [...approved, pending, row({ ...snapshot, name: 'Rejected' }, 'rejected')]) records.set(record.id, record)
  const first = await service.fetchApprovedPacks()
  assert.equal(first.entries.length, 8)
  assert.equal(first.entries[0].id, approved[9].id)
  assert.equal(first.nextOffset, 8)
  const second = await service.fetchApprovedPacks(first.nextOffset)
  assert.equal(second.entries.length, 2)
  assert.equal(second.nextOffset, null)
  assert.equal(new Set([...first.entries, ...second.entries].map(entry => entry.id)).size, 10)
  assert.deepEqual(requests.map(request => request.params.get('status')), ['eq.approved', 'eq.approved'])
  assert.ok(requests.every(request => request.params.get('order') === 'created_at.desc'))
})

test('network failure cannot revive a cached online publication', async t => {
  const { service, records, offline } = await supabase(t)
  const approved = row(snapshot, 'approved')
  records.set(approved.id, approved)
  assert.equal((await service.list()).entries[0].id, approved.id)
  assert.equal((await service.get(approved.id)).id, approved.id)
  offline()
  await assert.rejects(service.fetchApprovedPacks(), /503|Каталог временно недоступен/)
  await assert.rejects(service.get(approved.id), /503|Каталог временно недоступен/)
})

test('malformed manifests are skipped with a warning and cannot be installed', async t => {
  const { service, records } = await supabase(t)
  const valid = row(snapshot, 'approved')
  const broken = row({ ...snapshot, name: 'Damaged' }, 'approved')
  broken.manifest.files = [{ type: 'mod', projectId: '../unsafe', versionId: 'version1' }]
  records.set(valid.id, valid)
  records.set(broken.id, broken)
  const page = await service.fetchApprovedPacks()
  assert.deepEqual(page.entries.map(entry => entry.id), [valid.id])
  assert.ok(page.warning)
  await assert.rejects(service.get(broken.id))
})

test('invalid publication IDs and page offsets are rejected before any request', async t => {
  const { service, requests } = await supabase(t)
  await assert.rejects(service.get('../snapshot'))
  await assert.rejects(service.fetchApprovedPacks(-1))
  assert.deepEqual(requests, [])
})

test('without Supabase, legacy local files cannot enter the public catalog', async t => {
  const root = await directory(t)
  const legacyFolder = path.join(root, 'community', 'local')
  const legacyId = 'a'.repeat(64)
  await fs.mkdir(legacyFolder, { recursive: true })
  await fs.writeFile(path.join(legacyFolder, legacyId + '.json'), JSON.stringify({
    id: legacyId, published_at: new Date().toISOString(), manifest: snapshot
  }))
  const service = new CommunityService(root, validateCommunityManifest, '', '', async () => structuredClone(telemetry))
  const page = await service.list()
  assert.deepEqual(page.entries, [])
  assert.equal(page.nextOffset, null)
  assert.ok(page.warning)
  await assert.rejects(service.submitPackForReview(snapshot))
  await assert.rejects(service.publish(snapshot))
  await assert.rejects(service.get(legacyId))
})

test('Electron reads VITE Supabase variables from the project env file', async t => {
  const { root, endpoint, records } = await supabase(t)
  const projectDir = path.join(root, 'project')
  const userDir = path.join(root, 'user')
  await fs.mkdir(projectDir)
  const names = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']
  const previous = names.map(name => process.env[name])
  names.forEach(name => delete process.env[name])
  t.after(() => names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name]
    else process.env[name] = previous[index]
  }))
  await fs.writeFile(path.join(projectDir, '.env'), 'VITE_SUPABASE_URL=' + endpoint + '\nVITE_SUPABASE_ANON_KEY=sb_publishable_test\n')
  const service = await openCommunityService(userDir, projectDir, validateCommunityManifest)
  assert.equal(service.mode, 'online')
  const approved = row(snapshot, 'approved')
  records.set(approved.id, approved)
  assert.equal((await service.fetchApprovedPacks()).entries[0].id, approved.id)
})

test('packaged Electron opens Supabase from built public configuration without an env file', async t => {
  const { root, endpoint, records } = await supabase(t)
  const projectDir = path.join(root, 'packaged')
  const configDir = path.join(projectDir, 'dist', 'services')
  await fs.mkdir(configDir, { recursive: true })
  const names = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']
  const previous = names.map(name => process.env[name])
  names.forEach(name => delete process.env[name])
  t.after(() => names.forEach((name, index) => {
    if (previous[index] === undefined) delete process.env[name]
    else process.env[name] = previous[index]
  }))
  await fs.writeFile(path.join(configDir, 'community-config.json'), JSON.stringify({
    VITE_SUPABASE_URL: endpoint, VITE_SUPABASE_ANON_KEY: 'sb_publishable_test'
  }))
  const approved = row(snapshot, 'approved')
  records.set(approved.id, approved)
  const service = await openCommunityService(path.join(root, 'user'), projectDir, validateCommunityManifest)
  assert.equal(service.mode, 'online')
  assert.equal((await service.list()).entries[0].id, approved.id)
})
