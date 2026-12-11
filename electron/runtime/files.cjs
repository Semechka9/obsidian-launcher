const fs = require('node:fs/promises');
const path = require('node:path');
const { checkedId, safePath, jsonFile, validFile, batch } = require('./io.cjs');

async function prepareClient(root, profile, report) {
  const id = checkedId(profile.id);
  const file = safePath(root, 'versions/' + id + '/' + id + '.jar');
  await batch([{ ...profile.downloads.client, file }], 'client', 'Проверка клиента Minecraft', report, 1);
  return file;
}

async function prepareAssets(root, instanceDir, profile, report) {
  const assets = path.join(root, 'assets');
  if (!profile.assetIndex) return { directory: assets, legacy: assets, index: profile.assets || '' };
  const index = checkedId(profile.assetIndex.id);
  const file = safePath(assets, 'indexes/' + index + '.json');
  await batch([{ ...profile.assetIndex, file }], 'asset-index', 'Проверка индекса ресурсов', report, 1);
  const manifest = await jsonFile(file);
  const entries = Object.entries(manifest.objects);
  const objects = entries.map(([, item]) => {
    if (!/^[a-f0-9]{40}$/i.test(item.hash)) throw new Error('Некорректный хэш в индексе ресурсов');
    const relative = item.hash.slice(0, 2) + '/' + item.hash;
    return { file: safePath(assets, 'objects/' + relative),
      url: 'https://resources.download.minecraft.net/' + relative, sha1: item.hash, size: item.size };
  });
  await batch(objects, 'assets', 'Проверка ресурсов игры', report, 12);
  const legacy = manifest.virtual ? safePath(assets, 'virtual/' + index) : assets;
  const destinations = [];
  if (manifest.virtual) destinations.push(legacy);
  if (manifest.map_to_resources) destinations.push(path.join(instanceDir, 'resources'));
  for (const dir of destinations) {
    for (const [i, [relative]] of entries.entries()) {
      const job = objects[i];
      const target = safePath(dir, relative);
      if (await validFile({ file: target, sha1: job.sha1, size: job.size })) continue;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(job.file, target);
    }
  }
  return { directory: assets, legacy, index };
}

async function loggingArgument(root, profile, report) {
  const log = profile.logging?.client;
  if (!log?.file) return [];
  const file = safePath(root, 'assets/log_configs/' + checkedId(log.file.id));
  await batch([{ ...log.file, file }], 'logging', 'Проверка настроек журнала', report, 1);
  return [log.argument.replace(/\$\{path\}/g, () => file)];
}

async function extractNatives(libraries, directory) {
  if (!libraries.length) return;
  const AdmZip = require('adm-zip');
  let total = 0;
  for (const { file, exclude } of libraries) {
    for (const entry of new AdmZip(file).getEntries()) {
      const name = entry.entryName;
      if (entry.isDirectory || /^META-INF\//i.test(name) || exclude.some(prefix => name.startsWith(prefix))) continue;
      total += entry.header.size;
      if (((entry.attr >>> 16) & 0o170000) === 0o120000 || total > 1024 ** 3) {
        throw new Error('Недопустимый элемент в архиве нативных библиотек');
      }
      const target = safePath(directory, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, entry.getData(), { mode: 0o700 });
    }
  }
}

module.exports = { prepareClient, prepareAssets, loggingArgument, extractNatives };
