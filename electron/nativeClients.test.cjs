'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const childProcess = require('node:child_process');
const AdmZip = require('adm-zip');
const native = require('./nativeClients.cjs');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-native-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'clients');
  await fs.mkdir(root);
  return { base, root };
}
async function zipFile(base, entries, name = 'client.zip') {
  const zip = new AdmZip();
  for (const entry of entries) zip.addFile(entry, Buffer.from('native fixture'));
  const file = path.join(base, name);
  await fs.writeFile(file, zip.toBuffer());
  return file;
}
async function clean(root) {
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.import-')), false);
}

test('imports ZIP, strips common root and ignores helper exe', async t => {
  for (const entries of [['Client.exe'], ['Release/Client.exe', 'Release/data/config.json'], ['Client.exe', 'crashpad_handler.exe']]) {
    await t.test(entries.join(', '), async t => {
      const { base, root } = await fixture(t);
      const client = await native.importNativeClient(root, await zipFile(base, entries));
      assert.equal(client.id, 'client'); assert.equal(client.executable, 'Client.exe');
      assert.deepEqual(client.args, []);
      assert.equal(client.sizeBytes, entries.length * Buffer.byteLength('native fixture'));
      assert.deepEqual(await native.listNativeClients(root), [client]);
      await clean(root);
    });
  }
});
test('imports directory and standalone uppercase EXE', async t => {
  const { base, root } = await fixture(t);
  const source = path.join(base, 'Horizon');
  await fs.mkdir(path.join(source, 'bin'), { recursive: true });
  await fs.writeFile(path.join(source, 'bin', 'Horizon.exe'), 'exe');
  await fs.writeFile(path.join(source, 'resource.dat'), 'resource');
  const client = await native.importNativeClient(root, source);
  assert.equal(client.executable, 'bin/Horizon.exe'); assert.equal(client.sizeBytes, 11);
  const exe = path.join(base, 'Pomme.EXE'); await fs.writeFile(exe, 'pomme');
  assert.equal((await native.importNativeClient(root, exe)).id, 'pomme');
});

// adm-zip normalizes dangerous names when writing; replace equal-length names in the raw ZIP.
async function maliciousZip(base, name) {
  const safe = 'x'.repeat(name.length - 4) + '.exe';
  const zip = new AdmZip(); zip.addFile(safe, Buffer.from('exe'));
  const bytes = zip.toBuffer();
  let index = bytes.indexOf(Buffer.from(safe));
  while (index !== -1) { bytes.write(name, index, 'utf8'); index = bytes.indexOf(Buffer.from(safe), index + name.length); }
  const file = path.join(base, 'bad.zip'); await fs.writeFile(file, bytes); return file;
}
test('rejects unsafe ZIP paths and cleans temporary directories', async t => {
  for (const name of ['../evil.exe', '/abs/evil.exe', 'C:/evil.exe', 'a/../evil.exe', 'foo./evil.exe']) {
    await t.test(name, async t => {
      const { base, root } = await fixture(t);
      await assert.rejects(native.importNativeClient(root, await maliciousZip(base, name)));
      await clean(root); assert.deepEqual(await fs.readdir(root), []);
    });
  }
});
test('rejects ambiguous exe, empty archive, scripts, duplicates and repeated import', async t => {
  for (const entries of [['Alpha.exe', 'Beta.exe'], [], ['Client.exe', 'run.cmd'], ['Client.exe', 'CLIENT.EXE']]) {
    await t.test(JSON.stringify(entries), async t => {
      const { base, root } = await fixture(t);
      await assert.rejects(native.importNativeClient(root, await zipFile(base, entries)));
      await clean(root);
    });
  }
  const { base, root } = await fixture(t);
  const file = await zipFile(base, ['Client.exe']); await native.importNativeClient(root, file);
  await assert.rejects(native.importNativeClient(root, file), /уже импортирован/); await clean(root);
});
test('prefers a game candidate and rejects multiple preferred candidates', async t => {
  const { base, root } = await fixture(t);
  assert.equal((await native.importNativeClient(root, await zipFile(base, ['Alpha.exe', 'Game.exe']))).id, 'game');
  await assert.rejects(native.importNativeClient(root, await zipFile(base, ['Client.exe', 'Launcher.exe'])), /Оставьте один/);
});
test('list skips broken receipt and invalid executable', async t => {
  const { base, root } = await fixture(t);
  const good = await native.importNativeClient(root, await zipFile(base, ['Client.exe']));
  await fs.mkdir(path.join(root, 'broken')); await fs.writeFile(path.join(root, 'broken', '.obsidian-native.json'), '{');
  assert.deepEqual(await native.listNativeClients(root), [good]);
  const file = path.join(root, 'client', '.obsidian-native.json');
  await fs.writeFile(file, JSON.stringify({ format: 1, ...good, executable: '../outside.exe' }));
  assert.deepEqual(await native.listNativeClients(root), []);
});
test('validates ids and direct child directory', async t => {
  const { root } = await fixture(t);
  for (const id of ['..', '../client', path.resolve(root), 'con', 'nul.txt', 'com1', 'lpt9', 'client.', 'Client', 'a b']) {
    assert.equal(native.validClientId(id), false, id);
    await assert.rejects(native.nativeClientDirectory(root, id));
  }
  await fs.writeFile(path.join(root, 'file'), 'x');
  await assert.rejects(native.nativeClientDirectory(root, 'file'));
});
test('launch rejects unsafe receipt before spawn and validates arguments', async t => {
  const { base, root } = await fixture(t);
  const client = await native.importNativeClient(root, await zipFile(base, ['Client.exe']));
  let spawned = false;
  t.mock.method(childProcess, 'spawn', () => { spawned = true; throw new Error('Unexpected spawn'); });
  const receipt = path.join(root, client.id, '.obsidian-native.json');
  for (const patch of [{ executable: '../outside.exe' }, { executable: path.join(base, 'outside.exe') }, { executable: 'run.cmd' }, { args: Array(33).fill('arg') }, { args: ['x'.repeat(1025)] }]) {
    await fs.writeFile(receipt, JSON.stringify({ format: 1, ...client, ...patch }));
    await assert.rejects(native.launchNativeClient(root, client.id));
  }
  assert.equal(spawned, false);
});
test('spawn uses exe directory, safe options, receipt args and flushes logs before onExit', async t => {
  const { base, root } = await fixture(t);
  const client = await native.importNativeClient(root, await zipFile(base, ['bin/Client.exe', 'data.txt']));
  const receipt = path.join(root, client.id, '.obsidian-native.json');
  await fs.writeFile(receipt, JSON.stringify({ format: 1, ...client, args: ['--test'] }));
  const child = new EventEmitter(); child.pid = 123; child.stdout = new PassThrough(); child.stderr = new PassThrough();
  t.mock.method(childProcess, 'spawn', (exe, args, options) => {
    assert.equal(path.basename(exe), 'Client.exe'); assert.deepEqual(args, ['--test']);
    assert.equal(options.cwd, path.dirname(exe)); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    setImmediate(() => child.emit('spawn')); return child;
  });
  let finish;
  const exited = new Promise(resolve => { finish = resolve; });
  const result = await native.launchNativeClient(root, client.id, { onExit: finish });
  assert.equal(result.pid, 123);
  child.stdout.end('stdout'); child.stderr.end('stderr'); child.emit('close', 0, null);
  assert.deepEqual(await exited, { code: 0, signal: null, logPath: result.logPath });
  const log = await fs.readFile(result.logPath, 'utf8'); assert.match(log, /stdout/); assert.match(log, /stderr/);
});
test('symlinks are rejected on import, read and launch', async t => {
  const { base, root } = await fixture(t);
  const outside = path.join(base, 'outside'); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'Client.exe'), 'exe');
  const source = path.join(base, 'source'); await fs.mkdir(source);
  await fs.symlink(outside, path.join(source, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(native.importNativeClient(root, source)); await clean(root);
  await fs.symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(native.nativeClientDirectory(root, 'linked'));
});

test('rejects encrypted ZIP, ZIP symlinks and oversized declared entries', async t => {
  for (const kind of ['encrypted', 'symlink', 'oversized', 'too-many']) {
    await t.test(kind, async t => {
      const { base, root } = await fixture(t);
      const zip = new AdmZip(); zip.addFile('Client.exe', Buffer.from('exe'));
      const entry = zip.getEntries()[0];
      if (kind === 'encrypted') entry.header.flags |= 1;
      if (kind === 'symlink') entry.attr = (0o120777 << 16) >>> 0;
      let bytes = zip.toBuffer();
      if (kind === 'oversized') {
        // Mutate the central directory uncompressed length after compression has set it.
        const offset = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        bytes.writeUInt32LE(256 * 1024 * 1024 + 1, offset + 24);
      }
      if (kind === 'too-many') {
        for (let index = 0; index < 5000; index++) zip.addFile('data/' + index, Buffer.alloc(0));
        bytes = zip.toBuffer();
      }
      const file = path.join(base, 'bad.zip'); await fs.writeFile(file, bytes);
      await assert.rejects(native.importNativeClient(root, file)); await clean(root);
    });
  }
});
test('import rejects its own ancestor and case-insensitive id collision', async t => {
  const { base, root } = await fixture(t);
  await assert.rejects(native.importNativeClient(root, base)); await clean(root);
  await fs.mkdir(path.join(root, 'CLIENT'));
  await assert.rejects(native.importNativeClient(root, await zipFile(base, ['Client.exe'])), /уже импортирован/);
  await clean(root);
});
test('failed spawn never emits onExit', async t => {
  const { base, root } = await fixture(t);
  const client = await native.importNativeClient(root, await zipFile(base, ['Client.exe']));
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  t.mock.method(childProcess, 'spawn', () => {
    setImmediate(() => {
      child.stdout.end(); child.stderr.end();
      child.emit('error', new Error('spawn failed')); child.emit('close', -1, null);
    });
    return child;
  });
  let exited = false;
  await assert.rejects(native.launchNativeClient(root, client.id, { onExit: () => { exited = true; } }), /spawn failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exited, false);
});
