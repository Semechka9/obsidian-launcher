'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { scopedDirectory } = require('../library.cjs');
const { checkedId } = require('../runtime/io.cjs');
const { isCustomId, isCoverName, coverDestination, statMaybe, safeDirectory, readInstanceJson, writeJson } = require('./paths.cjs');
const { metaDir, withInstance, commit } = require('./transaction.cjs');
const { decodeCover, readInstanceImage, portableCover } = require('../cover.cjs');

const folders = ['mods', 'config', 'resourcepacks', 'shaderpacks', 'saves', 'screenshots'];

async function ensureInstanceFolders(instanceDir) {
  if (!await safeDirectory(instanceDir, false)) throw Error('Папка сборки больше недоступна.');
  for (const name of folders) await safeDirectory(path.join(instanceDir, name), true);
}

function instanceRecord(id, draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw Error('Заполните параметры сборки.');
  const name = typeof draft.name === 'string' && draft.name.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) throw Error('Введите название сборки длиной от 1 до 80 символов.');
  if (!['vanilla', 'fabric', 'forge'].includes(draft.loader)) throw Error('Выберите загрузчик Vanilla, Fabric или Forge.');
  const description = draft.description ?? '', author = draft.author ?? '';
  if (typeof description !== 'string' || description.length > 3000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(description)) throw Error('Проверьте описание сборки.');
  if (typeof author !== 'string' || author.length > 64 || /[\x00-\x1f\x7f]/.test(author)) throw Error('Проверьте имя автора сборки.');
  return { format: 2, id, name, mcVersion: checkedId(draft.mcVersion), loader: draft.loader,
    loaderVersion: draft.loader === 'vanilla' ? '' : checkedId(draft.loaderVersion),
    description: description.trim(), ...(author.trim() && { author: author.trim() }), cover: null, coverHash: null };
}

function publicPack(record) {
  return { id: record.id, custom: true, name: record.name, mcVersion: record.mcVersion, loader: record.loader,
    loaderVersion: record.loaderVersion, description: record.description, ...(record.author && { author: record.author }),
    bannerUrl: record.cover ? 'obsidian-cover://instance/' + record.id + '/' + record.cover + '?v=' + record.coverHash : '', tags: [], mods: [] };
}

async function customDir(installDir, id) {
  if (!isCustomId(id)) throw Error('Выберите пользовательскую сборку.');
  const dir = await scopedDirectory(installDir, ['instances', id]);
  if (!dir) throw Error('Пользовательская сборка больше недоступна.');
  return dir;
}

async function readCustomRecord(meta, id) {
  const raw = await readInstanceJson(meta);
  if (![1, 2].includes(raw?.format) || raw.id !== id) throw Error('Отсутствует или повреждено описание пользовательской сборки.');
  if (raw.format === 2 && (raw.cover === null ? raw.coverHash !== null : !isCoverName(raw.cover) || !/^[0-9a-f]{64}$/.test(raw.coverHash))) {
    throw Error('Повреждён путь или хэш обложки сборки.');
  }
  return raw;
}

async function saveRecord(root, id, meta, work, token, draft) {
  const original = await readCustomRecord(meta, id);
  const record = instanceRecord(id, { ...original, ...draft });
  const previous = original.format === 2 ? original.cover : null;
  record.cover = previous;
  record.coverHash = previous ? original.coverHash : null;
  let source = draft?.cover;
  if (source === undefined && original.format === 1) source = original.cover === '' ? null : original.cover ?? null;
  if (source === undefined && !draft) return record;
  const steps = [];
  if (source !== undefined) {
    const image = decodeCover(source);
    record.cover = image?.name ?? null;
    record.coverHash = image?.hash ?? null;
    if (previous && previous !== record.cover && (await coverDestination(root, previous)).stat) {
      steps.push({ path: previous, hadFile: true, write: false });
    }
    if (image) {
      const { stat } = await coverDestination(root, image.name);
      await fs.writeFile(path.join(work, 'new-' + steps.length), image.bytes, { flag: 'wx', mode: 0o600 });
      steps.push({ path: image.name, hadFile: !!stat, write: true });
    }
  }
  if (steps.length) await commit(root, meta, token, steps, record, 'instance.json');
  else await writeJson(path.join(meta, 'instance.json'), record);
  return record;
}

async function getCustomPack(installDir, id) {
  const dir = await customDir(installDir, id);
  const meta = await metaDir(dir, false);
  if (!await statMaybe(path.join(meta, 'transaction.json'))) {
    const raw = await readCustomRecord(meta, id);
    if (raw.format === 2) return publicPack({ ...instanceRecord(id, raw), cover: raw.cover, coverHash: raw.coverHash });
  }
  // Old instances stored the entire cover in JSON. Migrate and recover under the same lock as edits.
  return withInstance(dir, async (metadata, work, token) => publicPack(await saveRecord(dir, id, metadata, work, token)));
}

async function listCustomPacks(installDir, onWarning = () => {}) {
  const parent = await scopedDirectory(installDir, ['instances']);
  if (!parent) return [];
  const packs = [];
  for await (const entry of await fs.opendir(parent)) {
    if (!isCustomId(entry.name)) continue;
    try { packs.push(await getCustomPack(installDir, entry.name)); }
    catch (error) { onWarning('Не удалось прочитать ' + entry.name + ' — ' + error.message); }
  }
  return packs.sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.id.localeCompare(b.id));
}

async function createCustomPack(installDir, draft) {
  const id = 'custom.' + randomUUID();
  const record = instanceRecord(id, draft);
  const image = decodeCover(draft.cover);
  record.cover = image?.name ?? null;
  record.coverHash = image?.hash ?? null;
  const parent = await scopedDirectory(installDir, ['instances'], true);
  const target = path.join(parent, id);
  const stage = await fs.mkdtemp(path.join(parent, '.new-instance-'));
  try {
    await ensureInstanceFolders(stage);
    if (image) await fs.writeFile(path.join(stage, image.name), image.bytes, { flag: 'wx', mode: 0o600 });
    await writeJson(path.join(await metaDir(stage, true), 'instance.json'), record);
    await fs.rename(stage, target);
  } catch (error) {
    if (path.dirname(path.resolve(stage)) === parent && path.basename(stage).startsWith('.new-instance-')) {
      await fs.rm(stage, { recursive: true, force: true });
    }
    throw error;
  }
  return publicPack(record);
}

async function updateCustomPack(installDir, id, draft) {
  const dir = await customDir(installDir, id);
  return withInstance(dir, async (meta, work, token) => {
    await ensureInstanceFolders(dir);
    return publicPack(await saveRecord(dir, id, meta, work, token, draft));
  });
}

async function exportCustomCover(installDir, id) {
  const dir = await customDir(installDir, id);
  const image = await withInstance(dir, async (meta, work, token) => {
    const record = await saveRecord(dir, id, meta, work, token);
    return record.cover ? readInstanceImage(dir, record.cover) : null;
  });
  return portableCover(image);
}

async function deleteCustomPack(installDir, id, trashItem) {
  const dir = await customDir(installDir, id);
  await withInstance(dir, async (meta, work) => {
    await readCustomRecord(meta, id);
    await fs.rmdir(work);
    // The external instance lock remains held throughout the move to the system trash.
    await trashItem(dir);
  });
}

module.exports = { isCustomId, ensureInstanceFolders, listCustomPacks, getCustomPack, createCustomPack, updateCustomPack, deleteCustomPack, exportCustomCover };
