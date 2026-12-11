'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { loadCatalog, fileSet, fingerprint } = require('./catalog.cjs');
const { archiveEntries, readEntry } = require('./archive.cjs');
const { resolveModrinth, checkedLockedFiles } = require('./modrinth.cjs');
const { relativeName, destination, activeName, readJson, statMaybe } = require('./paths.cjs');
const { getObject, hashFile, hexSha1, objectPath, MAX_FILE, MAX_ARCHIVE } = require('./transport.cjs');
const { metaDir, withInstance, commit } = require('./transaction.cjs');
const { readModState, readRemovedMods } = require('../mod-state.cjs');
const { storedType } = require('../content-types.cjs');
const custom = require('./custom.cjs');

const key = name => process.platform === 'win32' ? name.toLowerCase() : name;

async function receiptAt(meta) {
  const receipt = await readJson(path.join(meta, 'receipt.json'));
  if (!receipt) return null;
  if (receipt.format !== 1 || !/^[a-f0-9]{64}$/.test(receipt.fingerprint) || !Array.isArray(receipt.base) || receipt.base.length > 10000) throw Error('Повреждён реестр файлов сборки.');
  if (receipt.archiveSha1 != null) hexSha1(receipt.archiveSha1);
  if (receipt.packVersion != null && (typeof receipt.packVersion !== 'string' || !receipt.packVersion.trim() || receipt.packVersion.length > 60)) {
    throw Error('Повреждена версия установленной сборки.');
  }
  for (const item of receipt.base) {
    relativeName(item.path);
    hexSha1(item.sha1);
    if (!Number.isSafeInteger(item.size) || item.size < 0 || item.size > MAX_FILE) throw Error('Некорректный размер в реестре сборки.');
  }
  receipt.mods = checkedLockedFiles(receipt.mods || []);
  fileSet([...receipt.base, ...receipt.mods]);
  return receipt;
}

function wasRemoved(file, removed) {
  return storedType(file.path) && (removed.has(file.path.toLowerCase()) ||
    (file.projectId && removed.has('project:' + file.projectId.toLowerCase())));
}

async function managedPaths(instanceDir) {
  const meta = await metaDir(path.resolve(instanceDir), false);
  const receipt = await receiptAt(meta);
  if (!receipt) return [];
  const removed = await readRemovedMods(meta);
  return [...receipt.base, ...receipt.mods].filter(file => !wasRemoved(file, removed)).map(file => file.path);
}

async function packStatus(pack, instanceDir) {
  const root = path.resolve(instanceDir);
  const meta = await metaDir(root, false);
  if (await statMaybe(path.join(meta, 'transaction.json'))) return 'update';
  if (pack.custom) return (await statMaybe(path.join(meta, 'instance.json')))?.isFile() ? 'installed' : 'available';
  const receipt = await receiptAt(meta);
  if (!receipt) return 'available';
  if (receipt.id !== pack.id || receipt.packVersion !== pack.packVersion || receipt.fingerprint !== fingerprint(pack)) return 'update';
  const removed = await readRemovedMods(meta);
  for (const file of [...receipt.base, ...receipt.mods]) {
    if (wasRemoved(file, removed)) continue;
    const actual = await activeName(root, file.path);
    const { stat } = await destination(root, actual);
    if (stat?.size !== file.size) return 'update';
  }
  return 'installed';
}

async function installPack(pack, instanceDir, cacheDir, onProgress = () => {}) {
  const root = path.resolve(instanceDir);
  return withInstance(root, async (meta, work, token) => {
    const emit = (phase, message, percent, speedMbps = 0) => onProgress({ phase, message, percent, speedMbps });
    await custom.ensureInstanceFolders(root);
    if (pack.custom) {
      if (!custom.isCustomId(pack.id) || (await readJson(path.join(meta, 'instance.json')))?.id !== pack.id) {
        throw Error('Пользовательская сборка больше недоступна.');
      }
      emit('ready', 'Папка сборки готова', 100);
      return 'installed';
    }
    emit('verify', 'Проверка файлов сборки', 1);
    const hash = fingerprint(pack);
    const prev = await receiptAt(meta);
    if (prev && prev.id !== pack.id) throw Error('В этой папке установлена другая сборка.');
    const oldFiles = new Map([...(prev?.base || []), ...(prev?.mods || [])].map(f => [key(f.path), f]));
    const mods = await resolveModrinth(pack, cacheDir, prev?.fingerprint === hash ? prev.mods : null, msg => emit('verify', msg, 3));
    const userMods = await readModState(meta);
    const removed = new Set(userMods.removed);
    const published = new Map(mods.map(file => [file.projectId, file]));
    for (const userFile of userMods.files) {
      const required = published.get(userFile.projectId);
      if (!required || wasRemoved(required, removed) || oldFiles.has(key(userFile.path))) continue;
      const samePath = key(required.path) === key(userFile.path);
      if (samePath && required.sha1 === userFile.sha1) continue;
      if ((await destination(root, userFile.path)).stat) {
        const action = samePath ? 'Удалите' : 'Отключите или удалите';
        throw Error('Этот мод входит в авторскую сборку. ' + action + ' пользовательский файл «' + path.basename(userFile.path) + '» в разделе «Моды».');
      }
    }
    let index;
    async function archive() {
      if (index) return index;
      const file = await getObject({ url: pack.archiveUrl, sha1: pack.sha1 }, cacheDir, MAX_ARCHIVE,
        (done, total, speed) => emit('download', 'Архив сборки · ' + pack.name, total ? 4 + 8 * done / total : 4, speed));
      const entries = await archiveEntries(file);
      index = new Map(entries.map(e => [e.path, e]));
      return index;
    }
    let base = pack.files;
    if (base && !prev && pack.archiveUrl) {
      // Bootstrap from one verified archive. Later indexed updates only request changed files.
      const members = await archive();
      if (members.size !== base.length || base.some(f => !members.has(f.path) || (f.size != null && members.get(f.path).size !== f.size))) {
        throw Error('Индекс files расходится с содержимым ZIP.');
      }
    } else if (!base) {
      base = prev?.archiveSha1 === pack.sha1 ? prev.base : [...(await archive()).values()];
    }

    async function stageFile(spec, stage, expected, progress) {
      // Previously extracted ZIP members remain repairable offline from the verified archive.
      const cachedArchive = pack.sha1 && prev?.archiveSha1 === pack.sha1 && !spec.projectId &&
        (await statMaybe(objectPath(cacheDir, pack.sha1)))?.isFile();
      if (index?.has(spec.path) || !spec.url || (!expected && !spec.projectId && pack.archiveUrl) || cachedArchive) {
        emit('extract', 'Распаковка · ' + spec.path, progress(0));
        const entry = (await archive()).get(spec.path);
        if (!entry || (spec.size != null && entry.size !== spec.size)) throw Error('Файл или его размер расходится с индексом: ' + spec.path);
        const sha1 = await readEntry(entry, stage);
        if (expected && sha1 !== expected) throw Error('Неверный SHA1 члена архива: ' + spec.path);
        return { sha1, size: entry.size };
      }
      emit('download', 'Загрузка · ' + spec.path, progress(0));
      const source = await getObject({ ...spec, sha1: expected }, cacheDir, MAX_FILE, (done, total, speed) =>
        emit('download', 'Загрузка · ' + spec.path, progress(total ? done / total : 0), speed));
      await fs.copyFile(source, stage, fs.constants.COPYFILE_EXCL);
      return { sha1: path.basename(source), size: (await fs.stat(stage)).size };
    }

    const wanted = [...base, ...mods];
    fileSet(wanted);
    if (wanted.reduce((sum, f) => sum + (f.size || 0), 0) > 2 * 1024 ** 3) throw Error('Сборка слишком велика.');
    const newNames = new Set(wanted.map(f => key(f.path)));
    const oldMods = new Map((prev?.mods || []).map(m => [m.projectId, m]));
    const sameRelease = prev?.fingerprint === hash && (prev.packVersion == null || prev.packVersion === pack.packVersion);
    const steps = [], updatedBase = [];
    let processed = 0, totalBytes = 0;
    for (const spec of wanted) {
      const progress = extra => 12 + 82 * (processed + extra) / Math.max(1, wanted.length);
      const previous = oldFiles.get(key(spec.path));
      if (wasRemoved(spec, removed)) {
        // Keep known ownership in the receipt so re-importing a deleted JAR can restore it.
        if (!spec.projectId) {
          if (spec.sha1 && spec.size != null) updatedBase.push({ path: spec.path, sha1: spec.sha1, size: spec.size });
          else if (previous) updatedBase.push(previous);
        }
        processed++;
        continue;
      }
      let actual = await activeName(root, spec.path);
      const oldVersion = spec.projectId && oldMods.get(spec.projectId);
      if (oldVersion && oldVersion.path !== spec.path && actual === spec.path && !(await destination(root, spec.path)).stat) {
        if ((await activeName(root, oldVersion.path)).endsWith('.jar.disabled')) actual += '.disabled';
      }
      const { file, stat } = await destination(root, actual);
      const localHash = stat && (spec.size == null || stat.size === spec.size) ? await hashFile(file) : null;
      const unchangedSource = sameRelease || (pack.sha1 && prev?.archiveSha1 === pack.sha1);
      let expected = spec.sha1 || (unchangedSource ? previous?.sha1 : undefined);
      let size = stat?.size;
      if (!localHash || localHash !== expected) {
        const stage = path.join(work, 'new-' + steps.length);
        const material = await stageFile(spec, stage, expected, progress);
        expected = material.sha1;
        size = material.size;
        if (localHash === expected) await fs.unlink(stage);
        else {
          if (stat && !previous) throw Error('Пользовательский файл совпадает по имени с файлом сборки. Переместите его: ' + actual);
          steps.push({ path: actual, hadFile: !!stat, write: true });
        }
      }
      totalBytes += size;
      if (totalBytes > 2 * 1024 ** 3) throw Error('Сборка слишком велика.');
      if (!spec.projectId) updatedBase.push({ path: spec.path, sha1: expected, size });
      processed++;
      emit('verify', 'Проверено · ' + spec.path, progress(0));
    }
    for (const [name, old] of oldFiles) {
      if (newNames.has(name)) continue;
      const actual = await activeName(root, old.path);
      const { file, stat } = await destination(root, actual);
      if (stat?.size === old.size && await hashFile(file) === old.sha1) steps.push({ path: actual, hadFile: true, write: false });
    }
    if (steps.length || prev?.fingerprint !== hash || prev?.packVersion !== pack.packVersion) {
      emit('verify', 'Применение обновления', 97);
      await commit(root, meta, token, steps, { format: 1, id: pack.id, packVersion: pack.packVersion, fingerprint: hash,
        archiveSha1: pack.sha1 ?? null, base: updatedBase, mods });
    }
    emit('ready', 'Файлы сборки готовы', 100);
    return 'installed';
  });
}

module.exports = { loadCatalog, packStatus, installPack, managedPaths, ...custom };
