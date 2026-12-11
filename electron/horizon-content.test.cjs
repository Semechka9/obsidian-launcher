'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createHorizonContent, normalizeRegistry, updateMods, REGISTRY_URL } = require('./horizon-content.cjs');

const payload = Buffer.from('fixture horizon content\n');
const sha256 = createHash('sha256').update(payload).digest('hex');
const artifactUrl = 'https://github.com/horizon-rust/example/releases/download/v1/example.hmod';
const registry = projects => ({ schema: 1, revoked: [], projects });

function project(id = 'example', kind = 'mod', name = 'example.hmod', patch = {}) {
  return {
    id, kind, name: 'Example Content', summary: 'Fixture summary', authors: ['Author'], owners: ['Owner'],
    categories: ['utility'], tags: ['fixture'], downloads: 12,
    versions: [{ version: '1.0', game: '26.3', api: 1, published: '2026-12-01',
      file: { name, url: artifactUrl, size: payload.length, sha256 } }],
    ...patch,
  };
}

async function fixture(t, projects = [project()], options = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-horizon-content-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir()));
    assert.match(path.basename(base), /^obsidian-horizon-content-/);
    await fs.rm(base, { recursive: true, force: true });
  });
  const root = path.join(base, 'horizon');
  const userDataPath = path.join(base, 'userData');
  await fs.mkdir(root);
  const calls = [];
  const fetcher = async (url, request) => {
    calls.push({ url: String(url), request });
    if (String(url) === REGISTRY_URL) return new Response(JSON.stringify(registry(projects)));
    return new Response(payload);
  };
  const service = createHorizonContent({ userDataPath, fetch: fetcher, ...options });
  return { base, root, userDataPath, service, calls };
}

test('registry selects the first exact 26.3 version, marks unavailable projects and normalizes metadata', () => {
  const versions = [
    { version: 'future', game: '26.4', file: {} },
    { version: 'first', game: '26.3', api: 1, file: {} },
    { version: 'second', game: '26.3', file: {} },
  ];
  const projects = normalizeRegistry(registry([
    project('example', 'mod', 'example.hmod', { versions, authors: [{ name: 'Author' }, { login: 'Contributor' }] }),
    project('old', 'shader', 'old.hshader', { versions: versions.slice(0, 1) }),
  ]));
  assert.equal(projects[0].latest.version, 'first');
  assert.equal(projects[0].latest.api, '1');
  assert.equal(projects[0].available, true);
  assert.deepEqual(projects[0].authors, ['Author', 'Contributor']);
  assert.equal(projects[1].latest, null);
  assert.equal(projects[1].available, false);
  assert.equal(Object.hasOwn(projects[0], 'icon'), false);
});

test('revoked projects are excluded for lists of IDs, objects and keyed records; datapacks are hidden', () => {
  for (const revoked of [['banned'], [{ id: 'banned' }], { banned: { reason: 'fixture' } }]) {
    const projects = normalizeRegistry({ ...registry([project('banned'), project('allowed'), project('data', 'datapack', 'data.zip')]), revoked });
    assert.deepEqual(projects.map(project => project.id), ['allowed']);
  }
  assert.throws(() => normalizeRegistry({ schema: 2, projects: [] }), /формат/);
  assert.throws(() => normalizeRegistry({ schema: 1, projects: {} }), /формат/);
});

test('registry cache persists its timestamp, respects 24 hour TTL, and force fetches again', async t => {
  let timestamp = Date.parse('2026-12-11T10:00:00Z');
  const { service, userDataPath, calls } = await fixture(t, [project()], { now: () => timestamp });
  await service.loadHorizonRegistry();
  await service.loadHorizonRegistry();
  assert.equal(calls.length, 1);
  const cache = JSON.parse(await fs.readFile(path.join(userDataPath, 'horizon-registry.json'), 'utf8'));
  assert.equal(cache.timestamp, timestamp);
  assert.equal(cache.registry.schema, 1);
  const offline = createHorizonContent({ userDataPath, now: () => timestamp, fetch: async () => { throw Error('offline'); } });
  assert.equal((await offline.loadHorizonRegistry())[0].id, 'example');
  await service.loadHorizonRegistry({ force: true });
  assert.equal(calls.length, 2);
  timestamp += 24 * 60 * 60 * 1000;
  await service.loadHorizonRegistry();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].request.redirect, 'manual');
  assert.ok(calls[0].request.signal instanceof AbortSignal);
});

test('invalid registry and responses over 8 MB never become a cache', async t => {
  for (const response of [
    () => new Response(JSON.stringify({ schema: 2, projects: [] })),
    () => new Response('{}', { headers: { 'content-length': String(8 * 1024 * 1024 + 1) } }),
    () => new Response('x'.repeat(8 * 1024 * 1024 + 1)),
  ]) {
    const { service, userDataPath } = await fixture(t, [], { fetch: async () => response() });
    await assert.rejects(service.loadHorizonRegistry());
    await assert.rejects(fs.stat(path.join(userDataPath, 'horizon-registry.json')), { code: 'ENOENT' });
  }
});

test('native mods are visible but cannot install, and datapacks cannot install', async t => {
  const { root, service, calls } = await fixture(t, [project('native', 'native-mod', 'source.zip'), project('data', 'datapack', 'data.zip')]);
  assert.deepEqual((await service.loadHorizonRegistry()).map(project => project.id), ['native']);
  await assert.rejects(service.installHorizonContent(root, { id: 'native' }), /Rust/);
  await assert.rejects(service.installHorizonContent(root, { id: 'data' }), /отозван/);
  assert.equal(calls.length, 1);
  assert.deepEqual(await fs.readdir(root), []);
});

test('a project without an exact 26.3 version cannot install', async t => {
  const old = project('old');
  old.versions[0].game = '26.2';
  const { root, service } = await fixture(t, [old]);
  await assert.rejects(service.installHorizonContent(root, { id: 'old' }), /26.3/);
});

test('mod installation verifies bytes, writes a ledger, enables only its own ID and is idempotent', async t => {
  const { root, service } = await fixture(t);
  const game = path.join(root, 'game');
  await fs.mkdir(game);
  await fs.writeFile(path.join(game, 'horizon-mods.txt'), '# preserve me\r\nmod.other:false\r\nmod.example:false\r\nmod.example:false\r\noption:42\r\n');
  const result = await service.installHorizonContent(root, { id: 'example' });
  assert.deepEqual(result, { id: 'example', kind: 'mod', version: '1.0', file: 'example.hmod', enabled: true });
  await service.installHorizonContent(root, { id: 'example' });
  assert.deepEqual(await fs.readFile(path.join(game, 'horizon-mods', 'example.hmod')), payload);
  assert.equal(await fs.readFile(path.join(game, 'horizon-mods.txt'), 'utf8'), '# preserve me\r\nmod.other:false\r\nmod.example:true\r\noption:42\r\n');
  const ledger = JSON.parse(await fs.readFile(path.join(game, '.obsidian-horizon-content.json'), 'utf8'));
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].sha256, sha256);
  assert.equal(ledger[0].file, 'example.hmod');
  assert.ok(Number.isFinite(Date.parse(ledger[0].installedAt)));
  const status = await service.horizonContentStatus(root);
  assert.deepEqual(status.installedIds, ['example']);
  assert.deepEqual(status.files.mods, ['example.hmod']);
  assert.deepEqual(status.enabledMods, { other: false, example: true });
  assert.deepEqual(status.ledger, ledger);
});

test('mods list changes preserve unrelated false entries and always end in a newline', () => {
  assert.equal(updateMods('mod.other:false', 'example', true), 'mod.other:false\nmod.example:true\n');
  assert.equal(updateMods(updateMods(null, 'example', true), 'example', true), 'mod.example:true\n');
  assert.equal(updateMods('mod.other:false\nmod.example:true\n', 'example', false), 'mod.other:false\nmod.example:false\n');
});

test('resourcepacks, hshader, zipped shaders and experimental shaderpacks use the correct game folders', async t => {
  const projects = [project('resources', 'resourcepack', 'resources.zip'), project('shader', 'shader', 'shader.hshader'),
    project('shaderzip', 'shader', 'shader.zip'), project('experimental', 'shaderpack', 'experimental.zip')];
  const { root, service } = await fixture(t, projects);
  for (const content of projects) {
    const result = await service.installHorizonContent(root, { id: content.id });
    assert.equal(result.enabled, false);
    const folder = content.kind === 'resourcepack' ? 'resourcepacks' : 'shaderpacks';
    assert.deepEqual(await fs.readFile(path.join(root, 'game', folder, content.versions[0].file.name)), payload);
  }
  assert.deepEqual((await service.horizonContentStatus(root)).installedIds.sort(), projects.map(project => project.id).sort());
  await assert.rejects(fs.stat(path.join(root, 'game', 'horizon-mods.txt')), { code: 'ENOENT' });
});

test('SHA-256 mismatch cancels the installation without a ledger, mods list or partial artifact', async t => {
  const broken = project();
  broken.versions[0].file.sha256 = '0'.repeat(64);
  const { root, service } = await fixture(t, [broken]);
  await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /SHA-256/);
  assert.deepEqual(await fs.readdir(path.join(root, 'game', 'horizon-mods')), []);
  await assert.rejects(fs.stat(path.join(root, 'game', '.obsidian-horizon-content.json')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(root, 'game', 'horizon-mods.txt')), { code: 'ENOENT' });
});

test('mismatched sizes and over-limit metadata/streams cannot install', async t => {
  const wrongSize = project();
  wrongSize.versions[0].file.size++;
  const { root, service } = await fixture(t, [wrongSize]);
  await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /размер/);
  assert.deepEqual(await fs.readdir(path.join(root, 'game', 'horizon-mods')), []);
  const tooLarge = project('large');
  tooLarge.versions[0].file.size = 64 * 1024 * 1024 + 1;
  const over = await fixture(t, [tooLarge]);
  await assert.rejects(over.service.installHorizonContent(over.root, { id: 'large' }), /размер/);
  assert.deepEqual(await fs.readdir(over.root), []);
  const stream = await fixture(t, [project()], { fetch: async url => String(url) === REGISTRY_URL
    ? new Response(JSON.stringify(registry([project()])))
    : new Response(new ReadableStream({ start(controller) {
      const chunk = new Uint8Array(1024 * 1024);
      for (let i = 0; i < 65; i++) controller.enqueue(chunk);
      controller.close();
    } })) });
  await assert.rejects(stream.service.installHorizonContent(stream.root, { id: 'example' }), /64 МБ/);
  assert.deepEqual(await fs.readdir(path.join(stream.root, 'game', 'horizon-mods')), []);
});

test('path traversal, Windows unsafe filenames and incompatible extensions are rejected before writes', async t => {
  for (const name of ['../escape.hmod', '..\\escape.hmod', '/absolute.hmod', 'sub/file.hmod', 'sub\\file.hmod', '', 'a..hmod', 'C:evil.hmod', 'CON.hmod', 'bad.hmod.', 'binary.dll']) {
    const { root, service, calls } = await fixture(t, [project('example', 'mod', name)]);
    await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /имя|расширение/);
    assert.equal(calls.length, 1);
    assert.deepEqual(await fs.readdir(root), []);
  }
});

test('downloads permit only exact HTTPS hosts and validate manual and adapter-followed final redirects', async t => {
  const invalidReleaseUrls = ['https://release-assets.githubusercontent.com.evil.test/file', 'https://release-assets.githubusercontent.com:444/file'];
  for (const url of ['http://github.com/file', 'https://github.com.evil.test/file', 'https://evil.test/file', 'https://user:password@github.com/file', 'https://github.com:444/file', ...invalidReleaseUrls]) {
    const bad = project();
    bad.versions[0].file.url = url;
    const { root, service, calls } = await fixture(t, [bad]);
    await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /адрес/);
    assert.equal(calls.length, 1);
    assert.deepEqual(await fs.readdir(root), []);
  }
  const releaseUrl = 'https://release-assets.githubusercontent.com/github-production-release-asset/example/example.hmod';
  for (const redirectUrl of ['https://objects.githubusercontent.com/content', releaseUrl]) {
    for (const followed of [false, true]) {
      const calls = [];
      const redirected = await fixture(t, [project()], { fetch: async (url, request) => {
        calls.push(String(url));
        assert.equal(request.redirect, 'manual');
        if (String(url) === REGISTRY_URL) return new Response(JSON.stringify(registry([project()])));
        if (!followed && String(url) === artifactUrl) return new Response(null, { status: 302, headers: { location: redirectUrl } });
        const response = new Response(payload);
        Object.defineProperty(response, 'url', { value: redirectUrl });
        return response;
      } });
      await redirected.service.installHorizonContent(redirected.root, { id: 'example' });
      assert.deepEqual(calls, followed ? [REGISTRY_URL, artifactUrl] : [REGISTRY_URL, artifactUrl, redirectUrl]);
      assert.deepEqual(await fs.readFile(path.join(redirected.root, 'game', 'horizon-mods', 'example.hmod')), payload);
    }
  }
  const directProject = project();
  directProject.versions[0].file.url = releaseUrl;
  const direct = await fixture(t, [directProject]);
  await direct.service.installHorizonContent(direct.root, { id: 'example' });
  assert.equal(direct.calls[1].url, releaseUrl);
  assert.equal(direct.calls[1].request.redirect, 'manual');
  assert.deepEqual(await fs.readFile(path.join(direct.root, 'game', 'horizon-mods', 'example.hmod')), payload);
  const redirectResponseCalls = [];
  const invalidRedirectResponse = await fixture(t, [project()], { fetch: async url => {
    redirectResponseCalls.push(String(url));
    if (String(url) === REGISTRY_URL) return new Response(JSON.stringify(registry([project()])));
    const response = new Response(null, { status: 302, headers: { location: releaseUrl } });
    Object.defineProperty(response, 'url', { value: invalidReleaseUrls[0] });
    return response;
  } });
  await assert.rejects(invalidRedirectResponse.service.installHorizonContent(invalidRedirectResponse.root, { id: 'example' }), /адрес/);
  assert.deepEqual(redirectResponseCalls, [REGISTRY_URL, artifactUrl]);
  assert.deepEqual(await fs.readdir(path.join(invalidRedirectResponse.root, 'game', 'horizon-mods')), []);
  for (const badUrl of ['https://evil.test/stolen', ...invalidReleaseUrls]) {
    for (const followed of [false, true]) {
      const calls = [];
      const badRedirect = await fixture(t, [project()], { fetch: async (url, request) => {
        calls.push(String(url));
        assert.equal(request.redirect, 'manual');
        if (String(url) === REGISTRY_URL) return new Response(JSON.stringify(registry([project()])));
        if (!followed) return new Response(null, { status: 302, headers: { location: badUrl } });
        const response = new Response(payload);
        Object.defineProperty(response, 'url', { value: badUrl });
        return response;
      } });
      await assert.rejects(badRedirect.service.installHorizonContent(badRedirect.root, { id: 'example' }), /адрес/);
      assert.deepEqual(calls, [REGISTRY_URL, artifactUrl]);
      assert.deepEqual(await fs.readdir(path.join(badRedirect.root, 'game', 'horizon-mods')), []);
    }
  }
});

test('status performs no network request, ignores directories and leaves missing folders absent', async t => {
  const { root, service, calls } = await fixture(t);
  assert.deepEqual(await service.horizonContentStatus(root), { installedIds: [], files: { mods: [], resourcepacks: [], shaderpacks: [] }, enabledMods: {}, ledger: [] });
  assert.equal(calls.length, 0);
  assert.deepEqual(await fs.readdir(root), []);
  await fs.mkdir(path.join(root, 'game', 'horizon-mods', 'nested'), { recursive: true });
  await fs.writeFile(path.join(root, 'game', 'horizon-mods', 'nested', 'ignored.hmod'), payload);
  await fs.writeFile(path.join(root, 'game', 'horizon-mods', 'manual.hmod'), payload);
  assert.deepEqual((await service.horizonContentStatus(root)).files.mods, ['manual.hmod']);
  assert.equal(calls.length, 0);
});

test('removal touches only the ledger artifact, disables its mod and preserves all other files', async t => {
  const { root, service } = await fixture(t);
  await service.installHorizonContent(root, { id: 'example' });
  const game = path.join(root, 'game');
  await fs.writeFile(path.join(game, 'horizon-mods', 'other.hmod'), 'unmanaged');
  await fs.appendFile(path.join(game, 'horizon-mods.txt'), 'mod.other:false\n');
  const result = await service.removeHorizonContent(root, { id: 'example' });
  assert.deepEqual(result, { id: 'example', removed: true });
  assert.deepEqual(await fs.readdir(path.join(game, 'horizon-mods')), ['other.hmod']);
  assert.equal(await fs.readFile(path.join(game, 'horizon-mods.txt'), 'utf8'), 'mod.example:false\nmod.other:false\n');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(game, '.obsidian-horizon-content.json'), 'utf8')), []);
  await assert.rejects(service.removeHorizonContent(root, { id: 'other' }), /списка/);
  assert.equal(await fs.readFile(path.join(game, 'horizon-mods', 'other.hmod'), 'utf8'), 'unmanaged');
});

test('removal refuses a changed artifact or a forged traversal ledger', async t => {
  const { root, service } = await fixture(t);
  await service.installHorizonContent(root, { id: 'example' });
  const game = path.join(root, 'game');
  await fs.writeFile(path.join(game, 'horizon-mods', 'example.hmod'), 'user modified');
  await assert.rejects(service.removeHorizonContent(root, { id: 'example' }), /изменён/);
  assert.equal(await fs.readFile(path.join(game, 'horizon-mods', 'example.hmod'), 'utf8'), 'user modified');
  await fs.writeFile(path.join(game, '.obsidian-horizon-content.json'), JSON.stringify([
    { id: 'example', kind: 'mod', version: '1.0', file: '../outside.hmod', sha256, installedAt: new Date().toISOString() },
  ]));
  await assert.rejects(service.removeHorizonContent(root, { id: 'example' }), /имя/);
});

test('concurrent installs retain every ledger entry and mod enable line', async t => {
  const { root, service } = await fixture(t, [project('first', 'mod', 'first.hmod'), project('second', 'mod', 'second.hmod')]);
  await Promise.all(['first', 'second'].map(id => service.installHorizonContent(root, { id })));
  const status = await service.horizonContentStatus(root);
  assert.deepEqual(status.installedIds.sort(), ['first', 'second']);
  assert.deepEqual(status.enabledMods, { first: true, second: true });
});

test('an update replaces its old ledger artifact without leaving a second active mod', async t => {
  let current = project('example', 'mod', 'old.hmod');
  const { root, service } = await fixture(t, [], { fetch: async url => String(url) === REGISTRY_URL
    ? new Response(JSON.stringify(registry([current]))) : new Response(payload) });
  await service.installHorizonContent(root, { id: 'example' });
  current = project('example', 'mod', 'new.hmod');
  current.versions[0].version = '2.0';
  await service.loadHorizonRegistry({ force: true });
  await service.installHorizonContent(root, { id: 'example' });
  const status = await service.horizonContentStatus(root);
  assert.deepEqual(status.files.mods, ['new.hmod']);
  assert.equal(status.ledger[0].version, '2.0');
  assert.equal(await fs.readFile(path.join(root, 'game', 'horizon-mods.txt'), 'utf8'), 'mod.example:true\n');
});

test('installation preserves a modified owned file and refuses an unrelated filename collision', async t => {
  const { root, service } = await fixture(t);
  await fs.mkdir(path.join(root, 'game', 'horizon-mods'), { recursive: true });
  const target = path.join(root, 'game', 'horizon-mods', 'example.hmod');
  await fs.writeFile(target, 'unrelated');
  await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /другой файл/);
  assert.equal(await fs.readFile(target, 'utf8'), 'unrelated');
  await fs.unlink(target);
  await service.installHorizonContent(root, { id: 'example' });
  await fs.writeFile(target, 'modified');
  await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /изменён/);
  assert.equal(await fs.readFile(target, 'utf8'), 'modified');
});

test('junctions cannot redirect installation or status into another content directory', async t => {
  const { root, base, service } = await fixture(t);
  const other = path.join(base, 'java-pack');
  await fs.mkdir(other);
  await fs.mkdir(path.join(root, 'game'));
  try { await fs.symlink(other, path.join(root, 'game', 'horizon-mods'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') return t.skip('Symlinks unavailable for this test account'); throw error; }
  await assert.rejects(service.installHorizonContent(root, { id: 'example' }), /junction/);
  await assert.rejects(service.horizonContentStatus(root), /junction/);
  assert.deepEqual(await fs.readdir(other), []);
});
