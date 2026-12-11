'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const vm = require('node:vm');
const AdmZip = require('adm-zip');
const horizon = require('./horizon.cjs');

const minecraft = {
  version: '26.3',
  java_major: 25,
  manifest_sha1: '11f1aefe473eefba0af62e3286c33b692807b2eb',
  server_sha1: '33680f5f2ac32864d6d7cf5e56a705fdb3e05f4c',
};

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-horizon-'));
  t.after(async () => {
    const resolved = path.resolve(base);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.match(path.basename(resolved), /^obsidian-horizon-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const root = path.join(base, 'horizon');
  await fs.mkdir(root);
  return { base, root };
}

function receipt(root, patch = {}) {
  return {
    format: 1,
    build: 'nightly-2026-11-20-0a875da',
    minecraft: '26.3',
    preparedAt: new Date().toISOString(),
    resources: path.join(root, '.local', 'horizon-client', '26.3'),
    ...patch,
  };
}

async function isolatedHorizon({ modules = {}, platform = process.platform, arch = process.arch, release = os.release() } = {}) {
  const source = await fs.readFile(path.join(__dirname, 'horizon.cjs'), 'utf8');
  const isolatedModule = { exports: {} };
  vm.runInNewContext(source, {
    module: isolatedModule, exports: isolatedModule.exports, Buffer,
    process: { ...process, platform, arch }, setTimeout, clearTimeout,
    require(id) {
      if (Object.hasOwn(modules, id)) return modules[id];
      if (id === 'node:os') return { ...os, release: () => release };
      return require(id);
    },
  }, { filename: path.join(__dirname, 'horizon.cjs') });
  return isolatedModule.exports;
}

function libraryArtifact(relative, patch = {}) {
  return { path: relative, url: 'https://libraries.minecraft.net/' + relative, sha1: 'a'.repeat(40), size: 3, ...patch };
}

// adm-zip normalizes names while writing. Mutate both ZIP headers afterwards so
// these fixtures test the extraction boundary with the actual dangerous name.
function namedZip(name) {
  const safe = 'x'.repeat(Buffer.byteLength(name));
  const zip = new AdmZip();
  zip.addFile(safe, Buffer.from('fixture'));
  const bytes = zip.toBuffer();
  const safeBytes = Buffer.from(safe);
  for (let at = bytes.indexOf(safeBytes); at !== -1; at = bytes.indexOf(safeBytes, at + safeBytes.length)) {
    Buffer.from(name).copy(bytes, at);
  }
  return bytes;
}

test('parseLock accepts the pinned research lock as JSON or an object', () => {
  const lock = { minecraft, extra: { future: true } };
  assert.deepEqual(horizon.parseLock(lock), minecraft);
  assert.deepEqual(horizon.parseLock(JSON.stringify(lock)), minecraft);
});

test('parseLock rejects missing Java metadata, incompatible Minecraft and malformed hashes', () => {
  for (const patch of [
    { java_major: undefined },
    { version: '26.2' },
    { manifest_sha1: '../manifest' },
    { server_sha1: 'x'.repeat(40) },
  ]) {
    assert.throws(() => horizon.parseLock({ minecraft: { ...minecraft, ...patch } }));
  }
  assert.throws(() => horizon.parseLock('{}'));
  assert.throws(() => horizon.parseLock('{'));
});

test('assetPlan includes only missing unique objects and keeps paths under assets', async t => {
  const { root } = await fixture(t);
  const assets = path.join(root, 'assets');
  const existing = 'a'.repeat(40), missing = 'b'.repeat(40);
  await fs.mkdir(path.join(assets, 'objects', 'aa'), { recursive: true });
  await fs.writeFile(path.join(assets, 'objects', 'aa', existing), 'old');
  const index = { objects: {
    'minecraft/existing': { hash: existing, size: 3 },
    'minecraft/missing': { hash: missing, size: 7 },
    'minecraft/alias': { hash: missing, size: 7 },
  } };
  assert.deepEqual(await horizon.assetPlan(index, assets), [{
    hash: missing,
    size: 7,
    file: path.join(assets, 'objects', 'bb', missing),
    url: 'https://resources.download.minecraft.net/bb/' + missing,
  }]);
  assert.deepEqual(await fs.readdir(assets), ['objects']);
});

test('assetPlan rejects unsafe hashes and invalid sizes without creating directories', async t => {
  const { root } = await fixture(t);
  const assets = path.join(root, 'absent-assets');
  for (const hash of ['../outside', 'g'.repeat(40), 'a'.repeat(39), 'a'.repeat(40) + '/bad']) {
    await assert.rejects(horizon.assetPlan({ objects: { bad: { hash, size: 1 } } }, assets));
  }
  for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(horizon.assetPlan({ objects: { bad: { hash: 'a'.repeat(40), size } } }, assets));
  }
  await assert.rejects(fs.lstat(assets), { code: 'ENOENT' });
});

test('libraryPlan selects pinned freetype main and Windows native artifacts and ignores classifiers', async t => {
  const { root } = await fixture(t);
  const librariesDir = path.join(root, 'libraries');
  const windows = await isolatedHorizon({ platform: 'win32', arch: 'x64', release: '10.0.19045' });
  const main = libraryArtifact('org/lwjgl/lwjgl-freetype/3.4.3/lwjgl-freetype-3.4.3.jar');
  const native = libraryArtifact('org/lwjgl/lwjgl-freetype/3.4.3/lwjgl-freetype-3.4.3-natives-windows.jar', { sha1: 'b'.repeat(40), size: 4 });
  const libraries = [
    { name: 'org.lwjgl:lwjgl-freetype:3.4.3', downloads: { artifact: main, classifiers: { 'natives-linux': libraryArtifact('ignored/classifier.jar') } } },
    { name: 'org.lwjgl:lwjgl-freetype:3.4.3:natives-windows', rules: [{ action: 'allow', os: { name: 'windows' } }], downloads: { artifact: native } },
    { name: 'org.lwjgl:lwjgl-freetype:3.4.3:natives-linux', rules: [{ action: 'allow', os: { name: 'linux' } }], downloads: { artifact: libraryArtifact('ignored/linux.jar') } },
    { name: 'org.lwjgl:lwjgl-freetype:3.4.3:natives-macos', rules: [{ action: 'allow', os: { name: 'osx' } }], downloads: { artifact: libraryArtifact('ignored/macos.jar') } },
    { name: 'classifiers-only', natives: { windows: 'natives-windows' }, downloads: { classifiers: { 'natives-windows': libraryArtifact('ignored/old-native.jar') } } },
  ];
  const plan = Array.from(await windows.libraryPlan(libraries, librariesDir), job => ({ ...job }));
  assert.deepEqual(plan, [main, native].map((artifact, index) => ({
    file: path.join(librariesDir, ...artifact.path.split('/')), url: artifact.url, sha1: artifact.sha1,
    size: artifact.size, label: libraries[index].name,
  })));
  await assert.rejects(fs.lstat(librariesDir), { code: 'ENOENT' });
});

test('libraryPlan applies ordered OS, architecture and version rules; features and bad regex do not match', async t => {
  const { root } = await fixture(t);
  const windows = await isolatedHorizon({ platform: 'win32', arch: 'x64', release: '10.0.19045' });
  const allowWindows = { action: 'allow', os: { name: 'windows' } };
  const denyWindows = { action: 'disallow', os: { name: 'windows' } };
  const cases = [
    ['undefined-rules', undefined, true], ['null-rules', null, true], ['empty-rules', [], false],
    ['allow-windows', [allowWindows], true], ['deny-windows', [denyWindows], false],
    ['last-match-denies', [allowWindows, denyWindows], false], ['last-match-allows', [denyWindows, allowWindows], true],
    ['different-os', [{ action: 'allow', os: { name: 'linux' } }], false],
    ['matching-arch', [{ action: 'allow', os: { arch: 'x86_64' } }], true],
    ['different-arch', [{ action: 'allow', os: { arch: 'arm64' } }], false],
    ['matching-version', [{ action: 'allow', os: { version: '^10\\.' } }], true],
    ['different-version', [{ action: 'allow', os: { version: '^11\\.' } }], false],
    ['invalid-regex', [{ action: 'allow', os: { version: '[' } }], false],
    ['features-present', [{ action: 'allow', features: { is_demo_user: false } }], false],
    ['empty-features', [{ action: 'allow', features: {} }], false],
    ['unmatched-rule-preserves-last', [allowWindows, { action: 'disallow', os: { name: 'linux' } }], true],
  ];
  const libraries = cases.map(([name, rules]) => ({ name, rules, downloads: { artifact: libraryArtifact('rules/' + name + '.jar') } }));
  assert.deepEqual(Array.from(await windows.libraryPlan(libraries, path.join(root, 'libraries')), job => job.label), cases.filter(([, , allowed]) => allowed).map(([name]) => name));
  for (const [platform, osName, arch, mappedArch] of [['darwin', 'osx', 'arm64', 'arm64'], ['linux', 'linux', 'ia32', 'x86']]) {
    const alternate = await isolatedHorizon({ platform, arch });
    const plan = await alternate.libraryPlan([{
      downloads: { artifact: libraryArtifact('mapped/fallback.jar') },
      rules: [{ action: 'allow', os: { name: osName, arch: mappedArch } }],
    }], path.join(root, 'libraries'));
    assert.equal(plan.length, 1);
    assert.equal(plan[0].label, 'fallback.jar');
  }
});

test('libraryPlan rejects unsafe artifact paths, metadata and download URLs', async t => {
  const { root } = await fixture(t);
  const librariesDir = path.join(root, 'absent-libraries');
  const windows = await isolatedHorizon({ platform: 'win32', arch: 'x64' });
  for (const patch of [
    { path: '../outside.jar' }, { path: '/outside.jar' }, { path: 'C:/outside.jar' }, { path: 'bad\0.jar' },
    { sha1: 'z'.repeat(40) }, { sha1: 'a'.repeat(39) }, { sha1: undefined },
    { size: -1 }, { size: 1.5 }, { size: undefined },
    { url: 'http://fixture.invalid/library.jar' }, { url: 'https://user:password@fixture.invalid/library.jar' },
    { url: 'not-a-url' },
  ]) {
    await assert.rejects(windows.libraryPlan([{ downloads: { artifact: libraryArtifact('valid/library.jar', patch) } }], librariesDir));
  }
  await assert.rejects(fs.lstat(librariesDir), { code: 'ENOENT' });
});

test('libraryPlan reuses only regular files with the pinned SHA-1 and exact size', async t => {
  const { root } = await fixture(t);
  const librariesDir = path.join(root, 'libraries');
  const bytes = Buffer.from('pinned freetype');
  const sha1 = crypto.createHash('sha1').update(bytes).digest('hex');
  const artifact = libraryArtifact('org/lwjgl/freetype.jar', { sha1, size: bytes.length });
  const libraries = [{ name: 'freetype', downloads: { artifact } }];
  const target = path.join(librariesDir, 'org', 'lwjgl', 'freetype.jar');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes);
  assert.deepEqual(await horizon.libraryPlan(libraries, librariesDir), []);
  await fs.writeFile(target, Buffer.alloc(bytes.length, 120));
  assert.equal((await horizon.libraryPlan(libraries, librariesDir)).length, 1, 'same size does not replace hash verification');
  await fs.writeFile(target, bytes.subarray(1));
  assert.equal((await horizon.libraryPlan(libraries, librariesDir)).length, 1, 'size mismatch requires a replacement');
});

test('libraryPlan deduplicates matching paths, rejects conflicting metadata and caps entries at 512', async t => {
  const { root } = await fixture(t);
  const librariesDir = path.join(root, 'libraries');
  const artifact = libraryArtifact('org/lwjgl/freetype.jar');
  const library = { name: 'freetype', downloads: { artifact } };
  assert.equal((await horizon.libraryPlan([library, library], librariesDir)).length, 1);
  for (const patch of [{ sha1: 'b'.repeat(40) }, { size: artifact.size + 1 }]) {
    await assert.rejects(horizon.libraryPlan([library, { downloads: { artifact: { ...artifact, ...patch } } }], librariesDir));
  }
  await assert.rejects(horizon.libraryPlan(Array(513).fill(library), librariesDir));
  assert.deepEqual(await horizon.libraryPlan(undefined, librariesDir), []);
});

test('launchArgs select local resources, player and window size without a session or server', async t => {
  const { root } = await fixture(t);
  const args = horizon.launchArgs(root, { width: 1280, height: 720 }, 'OfflinePlayer');
  assert.deepEqual(args, [
    '--resources', path.join(root, '.local', 'horizon-client', '26.3'),
    '--name', 'OfflinePlayer', '--width', '1280', '--height', '720',
  ]);
  for (const forbidden of ['--session-file', '--server', '--demo']) assert.equal(args.includes(forbidden), false);
});

test('needsPrepare requires matching receipt metadata and an existing resource directory', async t => {
  const { root } = await fixture(t);
  const current = receipt(root);
  assert.equal(await horizon.needsPrepare(root, current), true);
  await fs.mkdir(current.resources, { recursive: true });
  assert.equal(await horizon.needsPrepare(root, receipt(root, { build: '0.2.96' })), true);
  assert.equal(await horizon.needsPrepare(root, receipt(root, { minecraft: '26.2' })), true);
  assert.equal(await horizon.needsPrepare(root, receipt(root, { format: 2 })), true);
  assert.equal(await horizon.needsPrepare(root, null), true);
  assert.equal(await horizon.needsPrepare(root, current), false);
});

test('needsPrepare rejects a junction in the resources path', async t => {
  const { base, root } = await fixture(t);
  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  await fs.mkdir(path.join(root, '.local'), { recursive: true });
  await fs.symlink(outside, path.join(root, '.local', 'horizon-client'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.mkdir(path.join(outside, '26.3'));
  await assert.rejects(horizon.needsPrepare(root, receipt(root)), /junction|ссылк/i);
});

test('safeExtract rejects traversal, absolute paths, drive names and NUL', async t => {
  for (const name of ['../evil.exe', '/abs/evil.exe', 'C:/evil.exe', 'a/../evil.exe', 'a\\..\\evil.exe', 'evil\0.exe']) {
    await t.test(JSON.stringify(name), async t => {
      const { root } = await fixture(t);
      await assert.rejects(horizon.safeExtract(namedZip(name), root));
      assert.deepEqual(await fs.readdir(root), []);
    });
  }
});

test('safeExtract rejects symlink, encrypted, duplicate and oversized entries before writing', async t => {
  for (const kind of ['symlink', 'encrypted', 'duplicate', 'oversized']) {
    await t.test(kind, async t => {
      const { root } = await fixture(t);
      const zip = new AdmZip();
      zip.addFile('horizon-client.exe', Buffer.from('exe'));
      const entry = zip.getEntries()[0];
      if (kind === 'symlink') entry.attr = (0o120777 << 16) >>> 0;
      if (kind === 'encrypted') entry.header.flags |= 1;
      if (kind === 'duplicate') zip.addFile('HORIZON-CLIENT.EXE', Buffer.from('duplicate'));
      const bytes = zip.toBuffer();
      if (kind === 'oversized') {
        const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        bytes.writeUInt32LE(256 * 1024 * 1024 + 1, central + 24);
      }
      await assert.rejects(horizon.safeExtract(bytes, root));
      assert.deepEqual(await fs.readdir(root), []);
    });
  }
});

test('safeExtract strips the official root prefix and preserves nested regular files', async t => {
  const { root } = await fixture(t);
  const zip = new AdmZip();
  zip.addFile('horizon-windows-x64/', Buffer.alloc(0));
  zip.addFile('horizon-windows-x64/horizon-client.exe', Buffer.from('client'));
  zip.addFile('horizon-windows-x64/horizon-prepare.exe', Buffer.from('prepare'));
  zip.addFile('horizon-windows-x64/research-lock.json', Buffer.from(JSON.stringify({ minecraft })));
  zip.addFile('horizon-windows-x64/data/file.txt', Buffer.from('nested'));
  await horizon.safeExtract(zip.toBuffer(), root);
  assert.equal(await fs.readFile(path.join(root, 'horizon-client.exe'), 'utf8'), 'client');
  assert.equal(await fs.readFile(path.join(root, 'data', 'file.txt'), 'utf8'), 'nested');
  assert.deepEqual(horizon.parseLock(await fs.readFile(path.join(root, 'research-lock.json'), 'utf8')), minecraft);
});

test('safeExtract rejects aggregate ZIP size and entry count limits before inflation', async t => {
  await t.test('aggregate declared size', async t => {
    const { root } = await fixture(t);
    const zip = new AdmZip();
    for (let i = 0; i < 3; i++) zip.addFile('data-' + i, Buffer.from('x'));
    const bytes = zip.toBuffer();
    const central = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    for (let at = bytes.indexOf(central); at !== -1; at = bytes.indexOf(central, at + 4)) {
      bytes.writeUInt32LE(200 * 1024 * 1024, at + 24);
    }
    await assert.rejects(horizon.safeExtract(bytes, root));
    assert.deepEqual(await fs.readdir(root), []);
  });
  await t.test('entry count', async t => {
    const { root } = await fixture(t);
    const zip = new AdmZip();
    for (let i = 0; i < 5001; i++) zip.addFile('data/' + i, Buffer.alloc(0));
    await assert.rejects(horizon.safeExtract(zip.toBuffer(), root));
    assert.deepEqual(await fs.readdir(root), []);
  });
});

test('horizonStatus returns an uninstalled status without creating files or missing directories', async t => {
  const { root } = await fixture(t);
  const empty = { version: 'nightly-2026-11-20-0a875da', installed: false, prepared: false, sizeBytes: 0,
    updateAvailable: false, installedVersion: null };
  assert.deepEqual(await horizon.horizonStatus(root), empty);
  assert.deepEqual(await fs.readdir(root), []);
  const absent = path.join(root, 'absent');
  assert.deepEqual(await horizon.horizonStatus(absent), empty);
  await assert.rejects(fs.lstat(absent), { code: 'ENOENT' });
});

test('horizonStatus distinguishes installed from prepared and contains invalid receipts', async t => {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'horizon-client.exe'), 'exe');
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), JSON.stringify(receipt(root)));
  let status = await horizon.horizonStatus(root);
  assert.equal(status.installed, true);
  assert.equal(status.prepared, false);
  assert.equal(status.updateAvailable, false);
  assert.equal(status.installedVersion, 'nightly-2026-11-20-0a875da');
  await fs.mkdir(receipt(root).resources, { recursive: true });
  status = await horizon.horizonStatus(root);
  assert.equal(status.installed, true);
  assert.equal(status.prepared, true);
  assert.ok(status.sizeBytes >= 3);
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), JSON.stringify(receipt(root, { build: '0.2.96' })));
  status = await horizon.horizonStatus(root);
  assert.equal(status.installed, true);
  assert.equal(status.prepared, false);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.installedVersion, '0.2.96');
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), '{');
  status = await horizon.horizonStatus(root);
  assert.equal(status.installed, false);
  assert.equal(status.prepared, false);
  assert.equal(status.updateAvailable, false);
  assert.equal(status.installedVersion, null);
});

async function launchFixture(t) {
  const { root } = await fixture(t);
  await fs.writeFile(path.join(root, 'horizon-client.exe'), 'exe');
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), JSON.stringify(receipt(root)));
  await fs.mkdir(receipt(root).resources, { recursive: true });
  return root;
}

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 1536;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

test('launchHorizon spawns directly in game directory and flushes both output streams before onExit', async t => {
  const root = await launchFixture(t);
  const child = fakeChild();
  const settings = { width: 1280, height: 720 };
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.equal(file, path.join(root, 'horizon-client.exe'));
    assert.deepEqual(args, horizon.launchArgs(root, settings, 'OfflinePlayer'));
    assert.equal(options.cwd, path.join(root, 'game'));
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    setImmediate(() => child.emit('spawn'));
    return child;
  });
  let finish;
  const closed = new Promise(resolve => { finish = resolve; });
  const result = await horizon.launchHorizon(root, { settings, name: 'OfflinePlayer', onExit: finish });
  assert.equal(result.pid, child.pid);
  assert.equal(path.dirname(result.logPath), path.join(root, 'logs'));
  assert.match(path.basename(result.logPath), /^horizon-.+-[0-9a-f]{8}\.log$/);
  child.stdout.end('Horizon stdout\n');
  child.stderr.end('Horizon stderr\n');
  child.emit('close', 0, null);
  assert.deepEqual(await closed, { code: 0, signal: null, logPath: result.logPath });
  const logged = await fs.readFile(result.logPath, 'utf8');
  assert.match(logged, /Horizon stdout/);
  assert.match(logged, /Horizon stderr/);
});

test('launchHorizon never reports an exit for a child that failed to spawn', async t => {
  const root = await launchFixture(t);
  const child = fakeChild();
  t.mock.method(childProcess, 'spawn', () => {
    setImmediate(() => {
      child.stdout.end();
      child.stderr.end();
      child.emit('error', new Error('spawn unavailable'));
      child.emit('close', -1, null);
    });
    return child;
  });
  let exits = 0;
  await assert.rejects(horizon.launchHorizon(root, {
    settings: { width: 1280, height: 720 }, name: 'OfflinePlayer', onExit: () => { exits++; },
  }), /spawn unavailable/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exits, 0);
});

test('installHorizon rejects corrupt and oversized downloads and removes the partial file', async t => {
  for (const kind of ['corrupt', 'oversized']) {
    await t.test(kind, async t => {
      const { root, base } = await fixture(t);
      await fs.writeFile(path.join(root, 'previous-install.txt'), 'keep before verification');
      t.mock.method(globalThis, 'fetch', async () => new Response('invalid archive', {
        headers: kind === 'oversized' ? { 'Content-Length': String(128 * 1024 * 1024 + 1) } : {},
      }));
      await assert.rejects(horizon.installHorizon({
        root, gameRoot: path.join(base, 'shared'), runtimeDir: path.join(base, 'runtime'), settings: {},
      }), kind === 'corrupt' ? /Архив Horizon повреждён/ : /превышает допустимый размер/);
      assert.equal(await fs.readFile(path.join(root, 'previous-install.txt'), 'utf8'), 'keep before verification');
      assert.deepEqual(await fs.readdir(path.join(root, '.cache')), []);
      assert.equal((await fs.readdir(root)).some(name => name.startsWith('.install-')), false);
    });
  }
});

test('installHorizon restores game and cleans staging directories when root replacement fails', async t => {
  for (const failurePoint of ['stage-to-ready', 'ready-to-root']) {
    await t.test(failurePoint, async t => {
      const { root, base } = await fixture(t);
      const zip = new AdmZip();
      zip.addFile('horizon-windows-x64/horizon-client.exe', Buffer.from('client'));
      zip.addFile('horizon-windows-x64/horizon-prepare.exe', Buffer.from('prepare'));
      zip.addFile('horizon-windows-x64/research-lock.json', Buffer.from(JSON.stringify({ minecraft })));
      const archive = zip.toBuffer();
      const archiveHash = crypto.createHash('sha256').update(archive).digest('hex');
      const files = { 'saves/world/level.dat': 'world', 'options.txt': 'options',
        'horizon-mods.txt': 'mods', 'shaderpacks/test.hshader': 'shader' };
      for (const [relative, value] of Object.entries(files)) {
        const file = path.join(root, 'game', ...relative.split('/'));
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, value);
      }
      let failed = false;
      const rollback = await isolatedHorizon({ modules: {
        'node:fs/promises': { ...fs, async rename(source, target) {
          const isCommit = failurePoint === 'stage-to-ready'
            ? path.basename(source).startsWith('.install-') && path.basename(target).startsWith('.horizon-install-')
            : path.basename(source).startsWith('.horizon-install-') && target === root;
          if (!failed && isCommit) { failed = true; throw new Error('fixture root replacement failed'); }
          return fs.rename(source, target);
        } },
        'node:crypto': { ...crypto, createHash(algorithm) {
          const real = crypto.createHash(algorithm);
          const wrapped = { update(value) { real.update(value); return wrapped; }, digest(encoding) {
            const actual = real.digest(encoding);
            return algorithm === 'sha256' && actual === archiveHash
              ? '5514bc94f1d2c9b370f4444726236ad9e303d2d34e1323593393e7ebe07abac3' : actual;
          } };
          return wrapped;
        } },
        './runtime/io.cjs': { async responseFor(url) {
          assert.equal(url, 'https://github.com/horizon-rust/horizon/releases/download/nightly-2026-11-20/horizon-windows-x64.zip');
          return new Response(archive);
        } },
        './runtime/index.cjs': { prepareGame() { assert.fail('runtime must not run after root replacement fails'); } },
      } });
      await assert.rejects(rollback.installHorizon({ root, gameRoot: path.join(base, 'shared'), settings: {} }), /fixture root replacement failed/);
      assert.equal(failed, true);
      for (const [relative, value] of Object.entries(files)) {
        assert.equal(await fs.readFile(path.join(root, 'game', ...relative.split('/')), 'utf8'), value);
      }
      assert.equal((await fs.readdir(root)).some(name => name.startsWith('.install-')), false);
      assert.equal((await fs.readdir(base)).some(name => name.startsWith('.horizon-install-')), false);
      assert.deepEqual(await fs.readdir(path.join(root, '.cache')), ['horizon-nightly-2026-11-20-0a875da.zip']);
    });
  }
});

test('installHorizon downloads and verifies a 77,548,753-byte archive above the old 64 MiB limit', async t => {
  const { root, base } = await fixture(t);
  const archive = Buffer.alloc(77548753, 120);
  const expectedFixtureHash = crypto.createHash('sha256').update(archive).digest('hex');
  let verified = false;
  // This test stops at extraction: use an archive reader fixture to isolate
  // streaming limits, verification and cache promotion from ZIP parsing.
  const downloader = await isolatedHorizon({ modules: {
    'node:crypto': { ...crypto, createHash(algorithm) {
      const real = crypto.createHash(algorithm);
      const wrapped = { update(value) { real.update(value); return wrapped; }, digest(encoding) {
        const actual = real.digest(encoding);
        if (algorithm === 'sha256' && actual === expectedFixtureHash) {
          verified = true;
          return '5514bc94f1d2c9b370f4444726236ad9e303d2d34e1323593393e7ebe07abac3';
        }
        return actual;
      } };
      return wrapped;
    } },
    'adm-zip': function ArchiveReader(file) {
      assert.equal(verified, true, 'the entire body must pass SHA-256 before extraction');
      assert.equal(file, path.join(root, '.cache', 'horizon-nightly-2026-11-20-0a875da.zip'));
      throw new Error('fixture verified archive reached extraction');
    },
    './runtime/io.cjs': { async responseFor(url) {
      assert.equal(url, 'https://github.com/horizon-rust/horizon/releases/download/nightly-2026-11-20/horizon-windows-x64.zip');
      return new Response(archive, { headers: { 'Content-Length': String(archive.length) } });
    } },
  } });
  await assert.rejects(downloader.installHorizon({ root, gameRoot: path.join(base, 'shared'), settings: {} }), /fixture verified archive reached extraction/);
  const cached = path.join(root, '.cache', 'horizon-nightly-2026-11-20-0a875da.zip');
  assert.equal((await fs.stat(cached)).size, archive.length);
  assert.equal(crypto.createHash('sha256').update(await fs.readFile(cached)).digest('hex'), expectedFixtureHash);
  await assert.rejects(fs.lstat(cached + '.part'), { code: 'ENOENT' });
});

test('installation downloads pinned libraries, caches the verified ZIP after failure and reuses matching preparation', async t => {
  const { root, base } = await fixture(t);
  const gameRoot = path.join(base, 'shared'), runtimeDir = path.join(base, 'runtime');
  const java = path.join(runtimeDir, 'java-25', 'bin', 'java.exe');
  await fs.mkdir(path.dirname(java), { recursive: true });
  await fs.writeFile(java, 'test Java executable');
  const hash = (algorithm, bytes) => crypto.createHash(algorithm).update(bytes).digest('hex');
  const assets = Array.from({ length: 13 }, (_, i) => Buffer.from('asset fixture ' + i));
  const libraryBytes = [Buffer.from('pinned freetype'), Buffer.from('pinned freetype Windows natives')];
  const libraryPaths = [
    'org/lwjgl/lwjgl-freetype/3.4.3/lwjgl-freetype-3.4.3.jar',
    'org/lwjgl/lwjgl-freetype/3.4.3/lwjgl-freetype-3.4.3-natives-windows.jar',
  ];
  const pinnedLibraries = libraryPaths.map((relative, index) => libraryArtifact(relative, {
    sha1: hash('sha1', libraryBytes[index]), size: libraryBytes[index].length,
  }));
  const index = { objects: Object.fromEntries(assets.map((bytes, i) => ['asset/' + i, { hash: hash('sha1', bytes), size: bytes.length }])) };
  const indexBytes = Buffer.from(JSON.stringify(index));
  let manifest = Buffer.from(JSON.stringify({ id: '26.3',
    assetIndex: { id: '26.3-test', url: 'https://fixture.invalid/index', sha1: hash('sha1', indexBytes) },
    downloads: { server: { url: 'https://fixture.invalid/server', sha1: minecraft.server_sha1, size: 62294556 } },
    libraries: [
      { name: 'org.lwjgl:lwjgl-freetype:3.4.3', downloads: { artifact: pinnedLibraries[0] } },
      { name: 'org.lwjgl:lwjgl-freetype:3.4.3:natives-windows', rules: [{ action: 'allow', os: { name: 'windows' } }], downloads: { artifact: pinnedLibraries[1] } },
      { name: 'org.lwjgl:lwjgl-freetype:3.4.3:natives-linux', rules: [{ action: 'allow', os: { name: 'linux' } }], downloads: { artifact: libraryArtifact('excluded/linux.jar') } },
    ],
  }));
  // Exact server length is part of the contract. Keep production constants intact;
  // only translate known test payload digests through this isolated module loader.
  const server = Buffer.alloc(62294556);
  const aliases = new Map([
    ['sha1:' + hash('sha1', manifest), minecraft.manifest_sha1],
    ['sha1:' + hash('sha1', server), minecraft.server_sha1],
  ]);
  let requests = [], archiveRequests = 0, activeAssets = 0, maximumAssets = 0, prepared = 0, runtimeCalls = 0, failPreparation = true;
  let archive;
  function buildArchive() {
    const zip = new AdmZip();
    zip.addFile('horizon-windows-x64/horizon-client.exe', Buffer.from('client'));
    zip.addFile('horizon-windows-x64/horizon-prepare.exe', Buffer.from('prepare'));
    zip.addFile('horizon-windows-x64/research-lock.json', Buffer.from(JSON.stringify({ minecraft })));
    archive = zip.toBuffer();
    aliases.set('sha256:' + hash('sha256', archive), '5514bc94f1d2c9b370f4444726236ad9e303d2d34e1323593393e7ebe07abac3');
  }
  buildArchive();
  const fakeCrypto = { ...crypto, createHash(algorithm) {
    const real = crypto.createHash(algorithm);
    const wrapped = {
      update(value) { real.update(value); return wrapped; },
      digest(encoding) {
        assert.equal(encoding, 'hex');
        const actual = real.digest(encoding);
        return aliases.get(algorithm + ':' + actual) || actual;
      },
    };
    return wrapped;
  } };
  const fixtureResponse = async url => {
    const value = String(url);
    requests.push(value);
    if (value.includes('github.com/horizon-rust/')) { archiveRequests++; return new Response(archive); }
    if (value.includes('piston-meta.mojang.com/')) return new Response(manifest);
    if (value === 'https://fixture.invalid/index') return new Response(indexBytes);
    if (value === 'https://fixture.invalid/server') return new Response(server);
    const libraryIndex = pinnedLibraries.findIndex(artifact => artifact.url === value);
    if (libraryIndex !== -1) return new Response(libraryBytes[libraryIndex]);
    const bytes = assets.find(data => value.endsWith('/' + hash('sha1', data)));
    assert.ok(bytes, 'unexpected fixture download ' + value);
    activeAssets++;
    maximumAssets = Math.max(maximumAssets, activeAssets);
    return new Response(new ReadableStream({ start(controller) {
      setTimeout(() => { controller.enqueue(bytes); activeAssets--; controller.close(); }, 5);
    } }));
  };
  const fakeRuntime = { async prepareGame(options) {
    runtimeCalls++;
    assert.equal(options.pack.mcVersion, '26.3');
    assert.equal(options.pack.loader, 'vanilla');
    assert.equal(options.instanceDir, path.join(root, 'game'));
    assert.equal(options.gameRoot, gameRoot);
    assert.equal(options.runtimeDir, runtimeDir);
    return { java, major: 25 };
  } };
  const fakeProcess = { spawn(file, args, options) {
    prepared++;
    assert.equal(path.basename(file), 'horizon-prepare.exe');
    assert.deepEqual(Array.from(args), ['--prepare', '--server-jar', path.join(root, '.local', 'minecraft', '26.3', 'server.jar'), '--minecraft-dir', gameRoot, '--root', root]);
    assert.equal(options.cwd, root);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.env.JAVA_HOME, path.dirname(path.dirname(java)));
    assert.ok(options.env.PATH.startsWith(path.dirname(java) + path.delimiter));
    const child = fakeChild();
    child.kill = () => {};
    setImmediate(async () => {
      for (const [index, relative] of libraryPaths.entries()) {
        assert.equal(await fs.readFile(path.join(gameRoot, 'libraries', ...relative.split('/')), 'utf8'), libraryBytes[index].toString(), 'pinned freetype exists before prepare');
      }
      if (failPreparation) {
        child.emit('spawn');
        child.stdout.end('Preparing 42%\n');
        child.stderr.end('error: earlier fixture failure\nERROR: final fixture preparation failed\n');
        setImmediate(() => child.emit('close', 23, null));
        return;
      }
      await fs.mkdir(receipt(root).resources, { recursive: true });
      await fs.writeFile(path.join(receipt(root).resources, 'prepared.dat'), 'preparation ' + prepared);
      child.emit('spawn');
      child.stdout.end('Preparing 42%\n');
      child.stderr.end('Resources ready 100%\n');
      setImmediate(() => child.emit('close', 0, null));
    });
    return child;
  } };
  const installed = await isolatedHorizon({ platform: 'win32', arch: 'x64', modules: {
    'node:crypto': fakeCrypto, 'node:child_process': fakeProcess,
    './runtime/index.cjs': fakeRuntime, './runtime/io.cjs': { responseFor: fixtureResponse },
  } });
  const existing = index.objects['asset/0'];
  const existingPath = path.join(gameRoot, 'assets', 'objects', existing.hash.slice(0, 2), existing.hash);
  const indexPath = path.join(gameRoot, 'assets', 'indexes', '26.3-test.json');
  await fs.mkdir(path.dirname(existingPath), { recursive: true });
  await fs.writeFile(existingPath, assets[0]);
  await fs.mkdir(path.dirname(indexPath), { recursive: true });
  await fs.writeFile(indexPath, 'stale index');
  const reports = [];
  const options = { root, gameRoot, runtimeDir, settings: { width: 1280, height: 720 }, report: value => reports.push(value) };
  let failureLog;
  await assert.rejects(installed.installHorizon(options), error => {
    assert.match(error.message, /ERROR: final fixture preparation failed/);
    assert.doesNotMatch(error.message, /earlier fixture failure/);
    assert.ok(error.logPath);
    assert.ok(error.message.includes(error.logPath), 'prepare error names its diagnostic log');
    failureLog = error.logPath;
    return true;
  });
  assert.match(await fs.readFile(failureLog, 'utf8'), /error: earlier fixture failure\nERROR: final fixture preparation failed/);
  const cachedZip = path.join(root, '.cache', 'horizon-nightly-2026-11-20-0a875da.zip');
  assert.equal(await fs.readFile(cachedZip).then(value => hash('sha256', value)), hash('sha256', archive));
  await assert.rejects(fs.lstat(cachedZip + '.part'), { code: 'ENOENT' });
  assert.equal(archiveRequests, 1);
  assert.equal(prepared, 1);
  assert.equal((await installed.horizonStatus(root)).prepared, false);
  failPreparation = false;
  requests = [];
  let status = await installed.installHorizon(options);
  assert.equal(status.installed, true);
  assert.equal(status.prepared, true);
  assert.equal(prepared, 2);
  assert.equal(archiveRequests, 1, 'retry uses the verified ZIP');
  assert.ok(maximumAssets > 1 && maximumAssets <= 8, 'asset download concurrency ' + maximumAssets);
  assert.equal(requests.some(url => url.endsWith('/' + existing.hash)), false);
  assert.equal(requests.some(url => pinnedLibraries.some(library => library.url === url)), false, 'verified pinned libraries are reused on retry');
  assert.ok(reports.some(value => value.phase === 'libraries' && value.message === 'Библиотеки Minecraft 26.3 — 0 / 2' && value.percent === 0));
  assert.ok(reports.some(value => value.phase === 'libraries' && value.message === 'Библиотеки Minecraft 26.3 — 2 / 2' && value.percent === 100));
  assert.equal(await fs.readFile(indexPath, 'utf8'), indexBytes.toString());
  assert.equal((await fs.stat(path.join(root, '.local', 'minecraft', '26.3', 'server.jar'))).size, server.length);
  const saved = JSON.parse(await fs.readFile(path.join(root, '.obsidian-horizon.json'), 'utf8'));
  assert.equal(saved.build, 'nightly-2026-11-20-0a875da');
  assert.equal(saved.resources, receipt(root).resources);
  const prepareLogs = (await fs.readdir(path.join(root, 'logs'))).filter(name => /^horizon-prepare-.+-[0-9a-f]{8}\.log$/.test(name));
  assert.equal(prepareLogs.length, 1);
  const prepareLog = await fs.readFile(path.join(root, 'logs', prepareLogs[0]), 'utf8');
  assert.match(prepareLog, /Preparing 42%/);
  assert.match(prepareLog, /Resources ready 100%/);
  assert.ok(reports.some(value => value.phase === 'prepare' && value.percent === 42));
  assert.ok(reports.some(value => value.phase === 'ready' && value.percent === 100));
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.install-')), false);
  // Reinstall the ordinary release payload: it contains no receipt or generated
  // files. The previous verified preparation must survive root replacement.
  const gameFiles = {
    'old-session.dat': 'keep session',
    'saves/world/level.dat': 'keep world',
    'options.txt': 'renderDistance:12',
    'horizon-graphics.txt': 'lod_distance=256',
    'horizon-extras.txt': 'keep extras',
    'resourcepacks/test.zip': 'keep resource pack',
    'shaderpacks/test.hshader': 'keep shader pack',
    'horizon-mods/test.hmod': 'keep mod',
    'horizon-mods.txt': 'test=true',
    'screenshots/test.png': 'keep screenshot',
    '.obsidian-horizon-content.json': '{"installedIds":["test"]}',
  };
  for (const [relative, bytes] of Object.entries(gameFiles)) {
    const file = path.join(root, 'game', ...relative.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  }
  const assertGamePreserved = async () => {
    for (const [relative, bytes] of Object.entries(gameFiles)) {
      assert.equal(await fs.readFile(path.join(root, 'game', ...relative.split('/')), 'utf8'), bytes, relative + ' survives root replacement');
    }
  };
  buildArchive();
  requests = [];
  status = await installed.installHorizon(options);
  assert.equal(status.prepared, true);
  assert.equal(prepared, 2, 'matching previous receipt skips prepare executable');
  assert.equal(runtimeCalls, 3);
  assert.equal(archiveRequests, 1, 'reinstall also reuses the cached ZIP');
  assert.equal(await fs.readFile(path.join(receipt(root).resources, 'prepared.dat'), 'utf8'), 'preparation 2');
  assert.equal((JSON.parse(await fs.readFile(path.join(root, '.obsidian-horizon.json'), 'utf8'))).preparedAt, saved.preparedAt);
  await assertGamePreserved();
  assert.equal(requests.includes('https://fixture.invalid/server'), false, 'matching server jar is reused');
  assert.equal(requests.some(url => url.includes('resources.download.minecraft.net')), false, 'existing asset objects are reused');
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), JSON.stringify({ ...saved, build: '0.2.96' }));
  await fs.writeFile(path.join(receipt(root).resources, 'stale-build.dat'), 'must be regenerated');
  status = await installed.horizonStatus(root);
  assert.equal(status.updateAvailable, true);
  assert.equal(status.installedVersion, '0.2.96');
  requests = [];
  status = await installed.installHorizon(options);
  assert.equal(status.prepared, true);
  assert.equal(status.updateAvailable, false);
  assert.equal(status.installedVersion, 'nightly-2026-11-20-0a875da');
  await assertGamePreserved();
  await assert.rejects(fs.lstat(path.join(receipt(root).resources, 'stale-build.dat')), { code: 'ENOENT' });
  assert.equal(prepared, 3, 'a receipt from another build reruns preparation');
  assert.equal(runtimeCalls, 4);
  assert.equal(archiveRequests, 1);
  assert.equal(await fs.readFile(path.join(receipt(root).resources, 'prepared.dat'), 'utf8'), 'preparation 3');
  assert.equal((JSON.parse(await fs.readFile(path.join(root, '.obsidian-horizon.json'), 'utf8'))).build, 'nightly-2026-11-20-0a875da');
  assert.equal(requests.includes('https://fixture.invalid/server'), false, 'verified server remains reusable when preparation is invalidated');
  const withoutLibraries = JSON.parse(manifest.toString());
  delete withoutLibraries.libraries;
  manifest = Buffer.from(JSON.stringify(withoutLibraries));
  aliases.set('sha1:' + hash('sha1', manifest), minecraft.manifest_sha1);
  requests = [];
  const reportStart = reports.length;
  status = await installed.installHorizon(options);
  assert.equal(status.prepared, true);
  assert.equal(archiveRequests, 1);
  assert.equal(prepared, 3);
  assert.equal(requests.some(url => url.includes('libraries.minecraft.net')), false, 'a manifest without libraries skips their download phase');
  assert.equal(reports.slice(reportStart).some(value => value.phase === 'libraries'), false);
});
