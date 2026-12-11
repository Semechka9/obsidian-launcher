'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { checkedId } = require('../runtime/io.cjs');
const { bundleDir, checkedUrl, jsonFrom, hexSha1, MAX_FILE } = require('./transport.cjs');
const { relativeName, readJson, writeJson } = require('./paths.cjs');

function nonempty(value, label, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw Error('Проверьте поле ' + label + ' в каталоге.');
  return value.trim();
}

function versionLabel(value, field) {
  return checkedId(nonempty(value, field, 151));
}

function textList(value, label, max) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) throw Error('Неверный список ' + label);
  return value.map(item => nonempty(item, label));
}

function validateSize(size) {
  if (size != null && (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE)) throw Error('Недопустимый размер файла сборки.');
  return size;
}

function fileSet(files) {
  const names = new Set();
  const directories = new Set();
  for (const file of files) {
    const key = relativeName(file.path).toLowerCase();
    if (names.has(key) || directories.has(key)) throw Error('Путь в сборке указан несколько раз: ' + file.path);
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (names.has(parent)) throw Error('Конфликт путей: ' + file.path);
      directories.add(parent);
    }
    names.add(key);
    if (/^mods\/.+\.jar(?:\.disabled)?$/i.test(file.path) && /\.jar\.disabled$/i.test(file.path)) throw Error('В каталоге мод должен иметь расширение .jar.');
  }
}

function validateCatalog(raw, base, bundled = false) {
  const list = Array.isArray(raw) ? raw : raw?.packs;
  if (!Array.isArray(list) || list.length > 300 || !list.length) throw Error('Каталог должен содержать массив packs.');
  const ids = new Set();
  return list.map(p => {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(p.id) || ids.has(p.id)) throw Error('Некорректный или повторяющийся id сборки.');
    // IDs are also names of instance directories on Windows.
    relativeName('mods/' + p.id);
    ids.add(p.id);
    if (!['fabric','forge','vanilla'].includes(p.loader)) throw Error('Неизвестный загрузчик в ' + p.id);
    const resourceUrl = input => checkedUrl(nonempty(input, 'url', 4096), base, bundled);
    const packVersion = nonempty(p.packVersion ?? p.version ?? '1.0.0', 'packVersion', 60);
    const pack = {
      id: p.id, name: nonempty(p.name,'name'), description: nonempty(p.description, 'description', 3000),
      bannerUrl: bundled && /^\.\/art\/[a-z0-9-]+\.png$/.test(p.bannerUrl) ? p.bannerUrl : (p.bannerUrl ? resourceUrl(p.bannerUrl) : ''),
      mcVersion: versionLabel(p.mcVersion, 'mcVersion'), loader: p.loader,
      loaderVersion: p.loader === 'vanilla' ? '' : versionLabel(p.loaderVersion, 'loaderVersion'),
      packVersion, version: p.version ? nonempty(p.version, 'version', 60) : packVersion,
      tags: textList(p.tags,'tags',24), mods: textList(p.mods,'mods',300),
    };
    if (p.archiveUrl != null || p.sha1 != null) {
      pack.archiveUrl = resourceUrl(p.archiveUrl);
      pack.sha1 = hexSha1(p.sha1);
    } else if (!Array.isArray(p.files)) throw Error('Укажите архив или список files для ' + pack.id);
    if (p.files != null) {
      if (!Array.isArray(p.files) || p.files.length > 10000) throw Error('Недопустимое число файлов в ' + p.id);
      pack.files = p.files.map(f => {
        const name = relativeName(f?.path);
        if (!f.url && (!pack.archiveUrl || !f.sha1)) throw Error('Для файла ' + name + ' нужен URL или SHA1 члена архива.');
        return { path: name, ...(f.url != null && { url: resourceUrl(f.url) }),
          ...(f.sha1 != null && { sha1: hexSha1(f.sha1) }), size: validateSize(f.size) };
      });
      if (pack.files.reduce((sum, f) => sum + (f.size || 0), 0) > 2 * 1024 ** 3) throw Error('Сборка слишком велика.');
      fileSet(pack.files);
    }
    if (p.modrinth != null) {
      if (!Array.isArray(p.modrinth) || p.modrinth.length > 200) throw Error('Некорректный список проектов Modrinth.');
      pack.modrinth = p.modrinth.map(entry => {
        if (!entry || typeof entry.project !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(entry.project)) throw Error('Неверное имя проекта Modrinth.');
        if (entry.versionId != null && (typeof entry.versionId !== 'string' || !/^[a-zA-Z0-9]{1,40}$/.test(entry.versionId))) throw Error('Неверный ID версии Modrinth.');
        return { project: entry.project, ...(entry.versionId && { versionId: entry.versionId }) };
      });
      if (!p.releasedBefore && pack.modrinth.some(item => !item.versionId)) throw Error('Для проектов без versionId укажите releasedBefore.');
      if (p.releasedBefore) {
        const time = new Date(p.releasedBefore);
        if (!/^\d{4}-\d{2}-\d{2}T/.test(p.releasedBefore) || !Number.isFinite(time.getTime())) throw Error('Неверная дата releasedBefore.');
        pack.releasedBefore = time.toISOString();
      }
    }
    return pack;
  });
}

function fingerprint(pack) {
  const content = {
    id: pack.id, mc: pack.mcVersion, loader: pack.loader, lv: pack.loaderVersion, sha1: pack.sha1,
    files: pack.files?.map(f => f.sha1 ? [f.path, f.sha1] : [f.path, null, f.url, f.size]).sort((a,b) => a[0].localeCompare(b[0], 'en')),
    projects: pack.modrinth, cutoff: pack.releasedBefore,
  };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

async function loadCatalog(catalogUrl, cacheDir, onWarning = () => {}) {
  if (!catalogUrl?.trim()) return validateCatalog(await readJson(path.join(bundleDir, 'modpacks.json')), 'bundle:///', true);
  const address = checkedUrl(catalogUrl.trim());
  const key = createHash('sha256').update(address).digest('hex');
  const dir = path.join(path.resolve(cacheDir), 'packs-v1', 'catalogs');
  const cache = path.join(dir, key + '.json');
  let raw, packs;
  try {
    raw = await jsonFrom(address);
    packs = validateCatalog(raw, address);
  }
  catch (e) {
    const cached = await readJson(cache);
    if (cached) {
      const previous = validateCatalog(cached, address);
      onWarning('Открыта сохранённая копия каталога. Проверить обновления не удалось. ' + e.message);
      return previous;
    }
    throw Error('Не удалось загрузить каталог: ' + e.message);
  }
  await fs.mkdir(dir, { recursive: true });
  await writeJson(cache, raw);
  return packs;
}

module.exports = { loadCatalog, validateCatalog, fileSet, fingerprint };
