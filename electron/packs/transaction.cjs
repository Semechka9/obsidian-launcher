'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isCustomId, coverDestination, destination, statMaybe, safeDirectory, readJson, readInstanceJson, writeJson } = require('./paths.cjs');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const jobs = new Map();

function workPath(meta, token) {
  if (!uuid.test(token)) throw Error('Некорректный идентификатор транзакции.');
  return path.join(meta, 'work-' + token);
}

async function removeWork(meta, token) {
  const dir = workPath(meta, token);
  if (await safeDirectory(dir, false)) await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 });
}

async function metaDir(root, create) {
  if (create) await fs.mkdir(root, { recursive: true });
  await safeDirectory(root, false);
  const meta = path.join(root, '.obsidian');
  await safeDirectory(meta, create);
  return meta;
}

async function lock(meta, name = 'prepare.lock') {
  const owner = { pid: process.pid, id: randomUUID() };
  for (let attempts = 0; attempts < 1024; attempts++) {
    const file = path.join(meta, name);
    let handle;
    try { handle = await fs.open(file, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = await statMaybe(file);
      if (!stat) continue;
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Недопустимый файл блокировки сборки.');
      let prior;
      try { prior = await readJson(file, 2048); } catch { /* A crash can leave a partial owner record. */ }
      if (Number.isSafeInteger(prior?.pid) && prior.pid > 0) {
        let alive = true;
        try { process.kill(prior.pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
        if (alive) throw Error('Сборка уже устанавливается другим процессом.');
      } else if (Date.now() - stat.mtimeMs < 30000) throw Error('Сборка уже устанавливается другим процессом.');
      // All contenders advance to the same generation. No process unlinks a competing lock.
      const next = createHash('sha256').update(name + '/' + (prior?.id || stat.birthtimeMs)).digest('hex');
      name = 'prepare-' + next + '.lock';
      continue;
    }
    try {
      await handle.writeFile(JSON.stringify(owner));
    } catch (e) {
      await handle.close();
      await fs.rm(file, { force: true });
      throw e;
    }
    await handle.close();
    return async () => {
      if ((await readJson(file, 2048))?.id === owner.id) await fs.unlink(file);
    };
  }
  throw Error('Слишком много прерванных установок в этом экземпляре.');
}

async function recover(root, meta) {
  const journalFile = path.join(meta, 'transaction.json');
  const journal = await readJson(journalFile);
  if (!journal) return;
  const work = workPath(meta, journal.token);
  if (!Array.isArray(journal.steps) || journal.steps.length > 20500) throw Error('Повреждён журнал обновления сборки.');
  const marker = receiptFile(journal.receiptName);
  const receipt = marker === 'instance.json' ? await readInstanceJson(meta) : await readJson(path.join(meta, marker));
  if (receipt?.transaction !== journal.token) {
    if (!await safeDirectory(work, false)) throw Error('Отсутствует каталог восстановления.');
    for (let i = journal.steps.length - 1; i >= 0; i--) {
      const step = journal.steps[i];
      const { file, stat } = await transactionFile(root, step.path, marker);
      const backup = path.join(work, 'backup-' + i);
      const original = await statMaybe(backup);
      if (original) {
        if (!original.isFile() || original.isSymbolicLink()) throw Error('Повреждена резервная копия.');
        if (stat) await fs.unlink(file);
        await fs.rename(backup, file);
      } else if (!step.hadFile && step.write && stat && !await statMaybe(path.join(work, 'new-' + i))) await fs.unlink(file);
    }
  }
  // Delete the journal first. If cleanup is interrupted the next run can discard the orphan stage.
  await fs.unlink(journalFile);
  await removeWork(meta, journal.token);
}

function receiptFile(name = 'receipt.json') {
  if (!['receipt.json', 'user-mods.json', 'instance.json'].includes(name)) throw Error('Повреждён журнал обновления сборки.');
  return name;
}

function transactionFile(root, name, marker) {
  return marker === 'instance.json' ? coverDestination(root, name) : destination(root, name, true);
}

async function commit(root, meta, token, steps, receipt, receiptName = 'receipt.json') {
  const work = workPath(meta, token);
  const journal = path.join(meta, 'transaction.json');
  const marker = receiptFile(receiptName);
  await writeJson(journal, { token, steps, receiptName: marker });
  try {
    for (const [i, step] of steps.entries()) {
      const { file, stat } = await transactionFile(root, step.path, marker);
      if (Boolean(stat) !== step.hadFile) throw Error('Файлы сборки изменились во время обновления: ' + step.path);
      if (stat) await fs.rename(file, path.join(work, 'backup-' + i));
      if (step.write) await fs.rename(path.join(work, 'new-' + i), file);
    }
    await writeJson(path.join(meta, marker), { ...receipt, transaction: token });
  } finally { await recover(root, meta); }
}

function withInstance(root, action) {
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const prior = jobs.get(key) || Promise.resolve();
  const task = prior.catch(() => {}).then(async () => {
    const id = path.basename(root);
    // A user can recycle and restore the entire directory while this launcher is still open.
    // Keep its lease beside the directory, so a restored instance cannot inherit a live lock.
    const removable = isCustomId(id);
    const leaseDir = removable ? path.dirname(root) : await metaDir(root, true);
    const unlock = await lock(leaseDir, removable ? '.' + id + '.lock' : undefined);
    try {
      if (removable && !await safeDirectory(root, false)) throw Error('Пользовательская сборка больше недоступна.');
      const meta = removable ? await metaDir(root, true) : leaseDir;
      await recover(root, meta);
      for (const name of await fs.readdir(meta)) {
        if (name.startsWith('work-') && uuid.test(name.slice(5))) await removeWork(meta, name.slice(5));
      }
      const token = randomUUID(), work = workPath(meta, token);
      await fs.mkdir(work);
      try { return await action(meta, work, token); }
      finally {
        // Keep all data needed to retry an interrupted rollback.
        if (!await statMaybe(path.join(meta, 'transaction.json'))) await removeWork(meta, token);
      }
    } finally { await unlock(); }
  });
  jobs.set(key, task);
  return task.finally(() => { if (jobs.get(key) === task) jobs.delete(key); });
}

module.exports = { metaDir, withInstance, commit, recover };
