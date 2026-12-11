'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { canonicalJson, compareVersions, validateManifest, createLauncherUpdater } = require('./updater.cjs');

const installerBytes = Buffer.from('obsidian-launcher-installer-fixture');
const installerSha = createHash('sha256').update(installerBytes).digest('hex');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });

function signed(payload) {
  const body = { ...payload };
  body.signature = sign(null, Buffer.from(canonicalJson(body)), privateKey).toString('base64');
  return body;
}

function manifest(patch = {}) {
  return signed({
    format: 1,
    channel: 'stable',
    version: '1.0.1',
    publishedAt: '2026-12-11T12:00:00.000Z',
    notes: 'Что нового',
    installer: {
      url: 'https://example.com/Obsidian-Launcher-Setup.exe',
      size: installerBytes.length,
      sha256: installerSha,
    },
    ...patch,
  });
}

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-updater-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir()));
    await fs.rm(base, { recursive: true, force: true });
  });
  return base;
}

function updater(base, options = {}) {
  return createLauncherUpdater({
    manifestUrl: 'https://example.com/latest.json',
    publicKey: publicPem,
    currentVersion: '1.0.0',
    packaged: true,
    platform: 'win32',
    userDataPath: base,
    fetch: options.fetch || (async () => new Response(JSON.stringify(manifest()))),
    spawn: options.spawn,
    app: options.app || { quit() {} },
    isBusy: options.isBusy,
    now: options.now,
    onEvent: options.onEvent,
  });
}

test('canonicalJson ignores object key order and preserves array order', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.notEqual(canonicalJson({ a: [1, 2] }), canonicalJson({ a: [2, 1] }));
  assert.equal(canonicalJson({ z: 1, a: 2 }), '{"a":2,"z":1}');
});

test('compareVersions follows semver ordering and rejects garbage', () => {
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta'), 1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.throws(() => compareVersions('1.0', '1.0.0'));
  assert.throws(() => compareVersions('v1.0.0', '1.0.0'));
});

test('a signed manifest is accepted and a tampered field is rejected', () => {
  const valid = manifest();
  const normalized = validateManifest(valid, { publicKey: publicPem, currentVersion: '1.0.0', channel: 'stable' });
  assert.equal(normalized.version, '1.0.1');
  assert.equal(normalized.isNewer, true);
  for (const patch of [{ notes: 'подмена' }, { installer: { ...valid.installer, size: 1 } }, { installer: { ...valid.installer, url: 'https://evil.example/x.exe' } }]) {
    assert.throws(() => validateManifest({ ...valid, ...patch }, { publicKey: publicPem, channel: 'stable' }), /Подпись/);
  }
});

test('signature verification uses the original fields even when normalization would hide a change', () => {
  const valid = manifest({ components: null });
  for (const patch of [
    { publishedAt: '2026-12-11T14:00:00+02:00' },
    { installer: { ...valid.installer, url: 'https://example.com:443/Obsidian-Launcher-Setup.exe' } },
    { components: undefined },
    { extra: 'unsigned field' },
  ]) {
    assert.throws(() => validateManifest(JSON.stringify({ ...valid, ...patch }), {
      publicKey: publicPem, channel: 'stable',
    }), /Подпись манифеста неверна/);
  }
});

test('manifest URLs must be HTTPS without credentials or non-standard ports', () => {
  const base = manifest();
  for (const url of ['http://example.com/x.exe', 'https://user:pass@example.com/x.exe', 'https://example.com:8443/x.exe']) {
    const value = { ...base, installer: { ...base.installer, url }, signature: undefined };
    value.signature = sign(null, Buffer.from(canonicalJson({ ...value, signature: undefined })), privateKey).toString('base64');
    assert.throws(() => validateManifest(value, { publicKey: publicPem, channel: 'stable' }), /HTTPS|логин|порт/);
  }
});

test('components are covered by the signature and exposed by component()', async t => {
  const base = await fixture(t);
  const target = { build: 'nightly-2026-11-22-f1bb66f', url: 'https://github.com/horizon-rust/horizon/releases/download/nightly/horizon-windows-x64.zip', size: 79890647, sha256: 'a'.repeat(64) };
  const value = manifest({ components: { horizon: target } });
  const update = updater(base, { fetch: async () => new Response(JSON.stringify(value)) });
  await update.check();
  assert.deepEqual(update.component('horizon'), target);
  assert.equal(update.component('missing'), null);
  assert.throws(() => validateManifest({ ...value, components: { horizon: { ...target, sha256: 'b'.repeat(64) } } }, { publicKey: publicPem, channel: 'stable' }), /Подпись/);
});

test('check reports available, current, and a bad signature without losing the previous version', async t => {
  const base = await fixture(t);
  let body = JSON.stringify(manifest());
  let time = Date.parse('2026-12-11T13:00:00.000Z');
  const update = updater(base, { fetch: async () => new Response(body), now: () => time });
  let state = await update.check();
  assert.equal(state.status, 'available');
  assert.equal(state.version, '1.0.1');

  body = JSON.stringify(manifest({ version: '1.0.0' }));
  state = await update.check();
  assert.equal(state.status, 'current');

  body = JSON.stringify(manifest());
  assert.equal((await update.check()).status, 'available');

  body = JSON.stringify({ ...manifest(), notes: 'tampered' });
  time += 60000;
  state = await update.check();
  assert.equal(state.status, 'available');
  assert.match(state.error, /Подпись/);
  assert.equal(state.version, '1.0.1');
  assert.equal(state.errorOperation, 'check');
  assert.equal(state.checkedAt, new Date(time).toISOString());
});

for (const [name, fail] of [
  ['HTTP 404', async () => new Response('Not found', { status: 404 })],
  ['network rejection', async () => { throw new Error('Network unavailable'); }],
]) {
  test('a failed check records the latest attempt time after ' + name, async t => {
    const base = await fixture(t);
    let time = Date.parse('2026-12-11T13:00:00.000Z');
    let failing = true;
    const events = [];
    const update = updater(base, {
      fetch: () => failing ? fail() : Promise.resolve(new Response(JSON.stringify(manifest({ version: '1.0.0' })))),
      now: () => time,
      onEvent: state => events.push(state),
    });
    assert.equal(update.state().checkedAt, null);
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await update.check();
      assert.equal(state.status, 'error');
      assert.equal(state.errorOperation, 'check');
      assert.match(state.error, /404|Network unavailable/);
      assert.equal(state.checkedAt, new Date(time).toISOString());
      assert.equal(update.state().checkedAt, state.checkedAt);
      assert.equal(events.at(-1).checkedAt, state.checkedAt);
      time += 60000;
    }
    failing = false;
    const recovered = await update.check();
    assert.equal(recovered.status, 'current');
    assert.equal(recovered.error, null);
    assert.equal(recovered.errorOperation, null);
    assert.equal(recovered.checkedAt, new Date(time).toISOString());
  });
}

test('download verifies size and SHA-256 and removes a broken part file', async t => {
  const base = await fixture(t);
  const update = updater(base, {
    fetch: async url => String(url).endsWith('latest.json') ? new Response(JSON.stringify(manifest())) : new Response(Buffer.from('wrong bytes')),
  });
  await update.check();
  const state = await update.download();
  assert.equal(state.status, 'error');
  assert.equal(state.errorOperation, 'download');
  assert.match(state.error, /повреждён/);
  const dir = path.join(base, 'updates', '1.0.1');
  await assert.rejects(fs.lstat(path.join(dir, 'Obsidian-Launcher-Setup.exe.part')), { code: 'ENOENT' });

  const ok = updater(base, {
    fetch: async url => String(url).endsWith('latest.json') ? new Response(JSON.stringify(manifest())) : new Response(installerBytes),
  });
  await ok.check();
  assert.equal((await ok.download()).status, 'ready');
  assert.deepEqual(await fs.readFile(path.join(dir, 'Obsidian-Launcher-Setup.exe')), installerBytes);
});

test('download aborts when the server sends more bytes than the manifest allows', async t => {
  const base = await fixture(t);
  const value = manifest({ installer: { url: 'https://example.com/x.exe', size: 10, sha256: installerSha } });
  const update = updater(base, {
    fetch: async url => String(url).endsWith('latest.json') ? new Response(JSON.stringify(value)) : new Response(Buffer.alloc(11)),
  });
  await update.check();
  const state = await update.download();
  assert.equal(state.status, 'error');
  assert.match(state.error, /больше|повреждён/);
});

test('install refuses to run while busy and spawns a silent detached NSIS updater', async t => {
  const base = await fixture(t);
  const dir = path.join(base, 'updates', '1.0.1');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'Obsidian-Launcher-Setup.exe'), installerBytes);
  let spawned = null, quit = 0;
  const child = new EventEmitter();
  const update = updater(base, {
    app: { quit() { quit++; } },
    isBusy: () => true,
    spawn(file, args, options) { spawned = { file, args, options }; return child; },
  });
  assert.equal((await update.check()).status, 'ready');
  await assert.rejects(update.install(), /Закрой игру/);
  assert.equal(update.state().errorOperation, 'install');
  assert.match(update.state().error, /Закрой игру/);
  assert.equal(update.state().status, 'ready');
  assert.equal(spawned, null);
  assert.equal(quit, 0);

  const ready = updater(base, {
    app: { quit() { quit++; } },
    isBusy: () => false,
    spawn(file, args, options) {
      spawned = { file, args, options };
      setImmediate(() => child.emit('spawn'));
      return child;
    },
  });
  await ready.check();
  await ready.install();
  assert.deepEqual(spawned.args, ['/S', '--updated']);
  assert.equal(spawned.options.detached, true);
  assert.equal(spawned.options.shell, false);
  assert.equal(spawned.options.windowsHide, true);
  assert.equal(quit, 1);
  assert.equal(ready.state().errorOperation, null);
});

test('install reports a SHA-256 failure without running a same-size damaged installer', async t => {
  const base = await fixture(t);
  const dir = path.join(base, 'updates', '1.0.1');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'Obsidian-Launcher-Setup.exe'), Buffer.alloc(installerBytes.length));
  let spawned = false;
  const update = updater(base, { spawn() { spawned = true; } });
  assert.equal((await update.check()).status, 'ready');
  await assert.rejects(update.install(), /Установщик повреждён/);
  assert.equal(spawned, false);
  assert.equal(update.state().status, 'error');
  assert.equal(update.state().errorOperation, 'install');
});

test('install publishes a spawn failure to subscribers and remains ready for retry', async t => {
  const base = await fixture(t);
  const dir = path.join(base, 'updates', '1.0.1');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'Obsidian-Launcher-Setup.exe'), installerBytes);
  const events = [];
  const update = updater(base, {
    spawn() {
      const child = new EventEmitter();
      setImmediate(() => child.emit('error', new Error('spawn failed')));
      return child;
    },
    onEvent: state => events.push(state),
  });
  await update.check();
  await assert.rejects(update.install(), /spawn failed/);
  assert.equal(update.state().status, 'ready');
  assert.equal(update.state().errorOperation, 'install');
  assert.match(update.state().error, /spawn failed/);
  assert.deepEqual(events.at(-1), update.state());
  const ready = await update.download();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.error, null);
  assert.equal(ready.errorOperation, null);
});

test('an empty manifest URL disables the updater', async t => {
  const base = await fixture(t);
  const update = createLauncherUpdater({ manifestUrl: '', publicKey: publicPem, currentVersion: '1.0.0', userDataPath: base });
  const state = update.state();
  assert.equal(state.status, 'disabled');
  assert.match(state.error, /VITE_UPDATE_URL/);
});

test('pickNightly selects the newest tagged nightly with a SHA-256 digest', async () => {
  const { pickNightly } = await import('../scripts/update-manifest.mjs');
  const releases = [
    { tag_name: 'nightly-2026-11-22', draft: true, target_commitish: 'f1bb66f0000', assets: [{ name: 'horizon-windows-x64.zip', size: 10, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://example.com/a.zip' }] },
    { tag_name: 'v0.3.0', target_commitish: 'aaaaaaa', assets: [] },
    { tag_name: 'nightly-2026-11-21', target_commitish: 'bbbbbbb', assets: [{ name: 'horizon-windows-x64.zip', size: 20, browser_download_url: 'https://example.com/b.zip' }] },
    { tag_name: 'nightly-2026-11-20', target_commitish: 'ccccccc', assets: [{ name: 'horizon-windows-x64.zip', size: 30, digest: 'sha256:' + 'd'.repeat(64), browser_download_url: 'https://example.com/c.zip' }] },
  ];
  assert.deepEqual(pickNightly(releases), {
    build: 'nightly-2026-11-20-ccccccc',
    url: 'https://example.com/c.zip',
    size: 30,
    sha256: 'd'.repeat(64),
  });
  assert.throws(() => pickNightly([]), /Не найден nightly/);
});
