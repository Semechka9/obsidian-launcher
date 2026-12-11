'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const folders = new Set(['mods', 'config', 'defaultconfigs', 'resourcepacks', 'shaderpacks', 'kubejs', 'scripts']);
const device = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
// A dot distinguishes user instances from every valid author catalog ID.
const isCustomId = id => typeof id === 'string' && /^custom\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const isCoverName = name => typeof name === 'string' && /^cover\.(png|jpg|jpeg|webp)$/.test(name);
const maxCoverBytes = 20 * 1024 * 1024;

function relativeName(value, directory = false) {
  if (typeof value !== 'string' || !value || value.length > 600 || value !== value.normalize('NFC')) throw Error('Недопустимый путь в сборке.');
  const parts = value.split('/');
  if ((!directory && parts.length < 2) || !folders.has(parts[0]) || parts.length > 30) throw Error('Недопустимый каталог сборки: ' + value);
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[\\<>:"|?*\x00-\x1f\x7f]/.test(part) || /[ .]$/.test(part) || device.test(part) || Buffer.byteLength(part) > 240) {
      throw Error('Недопустимое имя в сборке: ' + value);
    }
  }
  return value;
}

async function statMaybe(file) {
  try { return await fs.lstat(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

async function coverDestination(root, name) {
  if (!isCoverName(name) || !isCustomId(path.basename(root))) throw Error('Недопустимый путь обложки.');
  if (!await safeDirectory(root, false)) throw Error('Папка сборки больше недоступна.');
  const file = path.join(root, name);
  const stat = await statMaybe(file);
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Error('Обложка должна быть обычным файлом.');
  return { file, stat };
}

async function safeDirectory(dir, create) {
  if (create) {
    try { await fs.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const stat = await statMaybe(dir);
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Ожидался обычный каталог: ' + dir);
  return !!stat;
}

// Check every component before touching a file. Junctions are symbolic links on Windows.
async function destination(root, name, createParents = false) {
  const parts = relativeName(name).split('/');
  let dir = path.resolve(root);
  await safeDirectory(dir, false);
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    await safeDirectory(dir, createParents);
  }
  const file = path.join(dir, parts.at(-1));
  const stat = await statMaybe(file);
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Error('Недопустимый тип файла: ' + name);
  return { file, stat };
}

async function activeName(root, name) {
  if (!/^mods\/.+\.jar$/i.test(name)) return name;
  const [enabled, disabled] = await Promise.all([destination(root, name), destination(root, name + '.disabled')]);
  if (enabled.stat && disabled.stat) throw Error('Обнаружены активная и отключённая копии: ' + name);
  return disabled.stat ? name + '.disabled' : name;
}

async function writeJson(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

async function readJson(file, limit = 8 * 1024 * 1024) {
  const stat = await statMaybe(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw Error('Повреждён файл метаданных: ' + file);
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

function readInstanceJson(meta) {
  // Format 1 stored the cover as Base64 alongside the instance settings.
  return readJson(path.join(meta, 'instance.json'), 4 * Math.ceil(maxCoverBytes / 3) + 32 * 1024);
}

module.exports = { isCustomId, isCoverName, maxCoverBytes, coverDestination, relativeName, statMaybe, safeDirectory, destination, activeName, readJson, readInstanceJson, writeJson };
