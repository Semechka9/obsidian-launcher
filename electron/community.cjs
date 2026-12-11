'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { scopedDirectory } = require('./library.cjs');
const { isCustomId, readJson, safeDirectory, statMaybe, writeJson } = require('./packs/paths.cjs');
const packs = require('./packs/index.cjs');
const content = require('./content.cjs');
const runtime = require('./runtime/index.cjs');
const { validateCommunityManifest } = require('./community-manifest.mjs');

async function previewCommunityManifest({ installDir, id, author, description, report = () => {} }) {
  const pack = await packs.getCustomPack(installDir, id);
  report({ phase: 'verify', message: 'Проверяем файлы для публикации', percent: 0 });
  const { files, unrecognized } = await content.inspectContent(installDir, pack, packs.managedPaths);
  const cover = await packs.exportCustomCover(installDir, id);
  const manifest = validateCommunityManifest({
    format: 1, name: pack.name, author, description: description ?? pack.description ?? '',
    mcVersion: pack.mcVersion, loader: pack.loader, loaderVersion: pack.loaderVersion, cover, files,
  });
  report({ phase: 'verify', message: 'Состав публикации проверен', percent: 100 });
  return { manifest, unrecognized };
}

const stagePattern = /^\.community-install-(\d{1,10})-[A-Za-z0-9]{6}$/;

async function discardStage(instances, stage) {
  if (path.dirname(path.resolve(stage)) !== instances || !stagePattern.test(path.basename(stage))) {
    throw Error('Некорректный путь временной установки.')
  }
  if (await safeDirectory(stage, false)) await fs.rm(stage, { recursive: true, force: true, maxRetries: 3 });
}

async function cleanAbandonedStages(instances) {
  for (const entry of await fs.readdir(instances, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = stagePattern.exec(entry.name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid < 1) continue;
    try { process.kill(pid, 0); continue; }
    catch (error) { if (error.code !== 'ESRCH') continue; }
    const stage = path.join(instances, entry.name);
    const owner = await readJson(path.join(stage, 'staging.json'), 2048).catch(() => null);
    if (owner?.directory === entry.name && owner.pid === pid) await discardStage(instances, stage);
  }
}

async function installCommunityPack({ manifest: input, settings, cacheDir, runtimeDir, report = () => {} }) {
  const manifest = validateCommunityManifest(input);
  const { installDir } = settings;
  const instances = await scopedDirectory(installDir, ['instances'], true);
  const gameRoot = await scopedDirectory(installDir, ['shared'], true);
  await cleanAbandonedStages(instances);
  // A private library has the same instances/<id> layout as the live one.
  // Mod receipts, disabled state, the cover and legacy game assets all move together.
  const stage = await fs.mkdtemp(path.join(instances, '.community-install-' + process.pid + '-'));
  let pack;
  try {
    await writeJson(path.join(stage, 'staging.json'), { pid: process.pid, directory: path.basename(stage) });
    report({ phase: 'prepare', message: 'Подготавливаем сборку «' + manifest.name + '»', percent: 0 });
    pack = await packs.createCustomPack(stage, {
      name: manifest.name, author: manifest.author, description: manifest.description, cover: manifest.cover,
      mcVersion: manifest.mcVersion, loader: manifest.loader, loaderVersion: manifest.loaderVersion,
    });
    const { id } = pack;
    if (!isCustomId(id)) throw Error('Не удалось создать экземпляр сборки.');
    const instanceDir = await scopedDirectory(stage, ['instances', id]);
    if (!instanceDir) throw Error('Папка нового экземпляра недоступна.');
    await content.installManifestContent(stage, pack, manifest.files, cacheDir, packs.managedPaths, report);
    await runtime.prepareGame({ pack, instanceDir, gameRoot, runtimeDir, settings, onProgress: report });
    const target = path.join(instances, id);
    if (await statMaybe(target)) throw Error('Идентификатор новой сборки уже используется.');
    await fs.rename(instanceDir, target);
  } catch (error) {
    try { await discardStage(instances, stage); }
    catch (cleanup) { throw new Error(error.message + ' Не удалось очистить временную папку сборки. ' + cleanup.message, { cause: error }); }
    throw error;
  }
  // Promotion has committed. A leftover empty stage can be reclaimed on a later run.
  await discardStage(instances, stage).catch(() => {});
  report({ phase: 'ready', message: 'Сборка установлена', percent: 100 });
  return pack;
}

module.exports = { previewCommunityManifest, installCommunityPack };
