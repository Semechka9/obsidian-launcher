'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { removeLegacyModCopies } = require('./legacy-mod-cleanup.cjs');

const copy = (letter = 'a') => 'obsidian-cheat-' + letter.repeat(64) + '.jar';

async function fixture(t) {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'obsidian-legacy-cleanup-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), parent);
    assert.match(path.basename(dir), /^obsidian-legacy-cleanup-/);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const installDir = path.join(dir, 'library');
  await fs.mkdir(installDir);
  return { dir, installDir };
}

async function modsDirectory(installDir, instance) {
  const mods = path.join(installDir, 'instances', instance, 'mods');
  await fs.mkdir(mods, { recursive: true });
  return mods;
}

test('legacy cleanup removes only exact managed copy filenames and is idempotent', async t => {
  const { installDir } = await fixture(t);
  const first = await modsDirectory(installDir, 'first');
  const second = await modsDirectory(installDir, 'second');
  const removed = [copy(), copy('b') + '.disabled', copy('c').toUpperCase()];
  const kept = ['sodium.jar', 'manual.jar.disabled', 'obsidian-cheat-' + 'a'.repeat(63) + '.jar',
    'obsidian-cheat-' + 'g'.repeat(64) + '.jar', copy() + '.backup', 'before-' + copy()];
  for (const name of [...removed, ...kept]) await fs.writeFile(path.join(first, name), name);
  await fs.writeFile(path.join(second, copy('d')), 'managed copy');
  await fs.mkdir(path.join(first, copy('e')));
  await fs.mkdir(path.join(first, 'nested'));
  await fs.writeFile(path.join(first, 'nested', copy('f')), 'not a top-level mod');
  const messages = [];
  await removeLegacyModCopies(installDir, message => messages.push(message));
  for (const name of removed) await assert.rejects(fs.stat(path.join(first, name)), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(second, copy('d'))), { code: 'ENOENT' });
  for (const name of kept) assert.equal(await fs.readFile(path.join(first, name), 'utf8'), name);
  assert.equal((await fs.stat(path.join(first, copy('e')))).isDirectory(), true);
  assert.equal(await fs.readFile(path.join(first, 'nested', copy('f')), 'utf8'), 'not a top-level mod');
  await removeLegacyModCopies(installDir, message => messages.push(message));
  assert.deepEqual(messages, []);
});

test('legacy cleanup skips junctions in the install path, instances and mods', async t => {
  const { dir, installDir } = await fixture(t);
  const outside = path.join(dir, 'outside');
  const outsideMods = await modsDirectory(outside, 'linked');
  const name = copy();
  const protectedFile = path.join(outsideMods, name);
  await fs.writeFile(protectedFile, 'keep external content');
  const instances = path.join(installDir, 'instances');
  await fs.mkdir(instances);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(path.dirname(outsideMods), path.join(instances, 'instance-link'), linkType);
  const regularInstance = path.join(instances, 'mods-link');
  await fs.mkdir(regularInstance);
  await fs.symlink(outsideMods, path.join(regularInstance, 'mods'), linkType);
  const rootLink = path.join(dir, 'root-link');
  await fs.symlink(outside, rootLink, linkType);
  const parentLink = path.join(dir, 'parent-link');
  await fs.symlink(dir, parentLink, linkType);
  await removeLegacyModCopies(installDir);
  await removeLegacyModCopies(rootLink);
  await removeLegacyModCopies(path.join(parentLink, 'outside'));
  assert.equal(await fs.readFile(protectedFile, 'utf8'), 'keep external content');
});

test('legacy cleanup does not unlink a file reported as a symbolic link', async t => {
  const { installDir } = await fixture(t);
  const mods = await modsDirectory(installDir, 'file-link');
  const file = path.join(mods, copy());
  await fs.writeFile(file, 'keep link');
  const lstat = fs.lstat.bind(fs);
  t.mock.method(fs, 'lstat', async target => target === file
    ? { isFile: () => true, isSymbolicLink: () => true }
    : lstat(target));
  await removeLegacyModCopies(installDir);
  assert.equal(await fs.readFile(file, 'utf8'), 'keep link');
});

test('cleanup logs safe error codes and continues after directory and file failures', async t => {
  const { dir, installDir } = await fixture(t);
  const blockedMods = await modsDirectory(installDir, 'blocked-directory');
  const availableMods = await modsDirectory(installDir, 'available');
  const blockedFile = path.join(availableMods, copy());
  const removedFile = path.join(availableMods, copy('b'));
  await fs.writeFile(blockedFile, 'locked content');
  await fs.writeFile(removedFile, 'managed copy');
  const readdir = fs.readdir.bind(fs);
  const unlink = fs.unlink.bind(fs);
  t.mock.method(fs, 'readdir', async (directory, options) => {
    if (directory === blockedMods) throw Object.assign(new Error('private path: ' + dir), { code: 'EACCES' });
    return readdir(directory, options);
  });
  t.mock.method(fs, 'unlink', async file => {
    if (file === blockedFile) throw Object.assign(new Error('private path: ' + dir), { code: 'EBUSY' });
    return unlink(file);
  });
  const messages = [];
  await assert.doesNotReject(removeLegacyModCopies(installDir, message => messages.push(message)));
  assert.equal(messages.length, 2);
  assert.ok(messages.some(message => message.includes('EACCES')));
  assert.ok(messages.some(message => message.includes('EBUSY')));
  assert.ok(messages.every(message => !message.includes(dir) && !message.includes('private path')));
  assert.equal(await fs.readFile(blockedFile, 'utf8'), 'locked content');
  await assert.rejects(fs.stat(removedFile), { code: 'ENOENT' });
  await assert.doesNotReject(removeLegacyModCopies(installDir, () => { throw new Error('logger failure'); }));
  await assert.doesNotReject(removeLegacyModCopies(path.join(dir, 'missing')));
});
