'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { scopedDirectory } = require('./library.cjs');
const { coverDestination, isCoverName, isCustomId, maxCoverBytes, readJson, safeDirectory } = require('./packs/paths.cjs');

const publishedLimit = 512 * 1024;
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

function coverImage(name, bytes) {
  if (!isCoverName(name) || !Buffer.isBuffer(bytes)) throw Error('Выберите обложку в формате PNG, JPEG или WebP.');
  if (bytes.length > maxCoverBytes) throw Error('Выберите изображение размером до 20 МБ.');
  const type = imageTypes[path.extname(name).slice(1)];
  const valid = type === 'image/png' ? bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 :
    type === 'image/jpeg' ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 :
      bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) + 8 <= bytes.length &&
        bytes.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16));
  if (!valid) throw Error('Не удалось прочитать обложку. Проверьте формат и содержимое файла.');
  return { name, bytes, type, hash: createHash('sha256').update(bytes).digest('hex') };
}

function decodeCover(source) {
  if (source == null) return null;
  if (typeof source === 'object') return coverImage(source.name, source.bytes);
  if (typeof source !== 'string' || source.length > Math.ceil(maxCoverBytes / 3) * 4 + 32) throw Error('Выберите обложку размером до 20 МБ.');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
  if (!match) throw Error('Выберите обложку в формате PNG, JPEG или WebP.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.toString('base64') !== match[2]) throw Error('Файл обложки повреждён.');
  return coverImage('cover.' + (match[1] === 'jpeg' ? 'jpg' : match[1]), bytes);
}

async function readImage(file, name) {
  if (!isCoverName(name)) throw Error('Выберите обложку в формате PNG, JPEG или WebP.');
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Обложка должна быть обычным файлом.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev) throw Error('Файл обложки изменился. Выберите его ещё раз.');
    if (stat.size > maxCoverBytes) throw Error('Выберите изображение размером до 20 МБ.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw Error('Файл обложки изменился при чтении.');
      offset += bytesRead;
    }
    return coverImage(name, bytes);
  } finally { await handle.close(); }
}

async function readInstanceImage(root, name) {
  const { file, stat } = await coverDestination(root, name);
  if (!stat) throw Error('Файл обложки отсутствует. Выберите изображение в настройках сборки.');
  return readImage(file, name);
}

class CoverPicker {
  async choose(dialog, parent) {
    const result = await dialog.showOpenDialog(parent, {
      title: 'Обложка сборки', properties: ['openFile'],
      filters: [{ name: 'Изображения PNG, JPEG и WebP', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const selected = result.filePaths[0];
    this.image = await readImage(await fs.realpath(selected), 'cover' + path.extname(selected).toLowerCase());
    this.url = 'obsidian-cover://draft/' + randomUUID();
    return this.url;
  }

  resolve(value) {
    if (value == null || (typeof value === 'string' && value.startsWith('data:image/'))) return value;
    if (this.image && value === this.url) return this.image;
    throw Error('Выберите обложку ещё раз.');
  }
}

async function coverResponse(request, installDir, picker) {
  try {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.protocol !== 'obsidian-cover:' || url.username || url.password || url.port || url.hash) {
      return new Response(null, { status: 404 });
    }
    const [, id, name, ...rest] = url.pathname.split('/');
    let image;
    if (url.href === picker.url) image = picker.image;
    else if (url.hostname === 'instance' && !rest.length && isCustomId(id) && isCoverName(name)) {
      const root = await scopedDirectory(installDir, ['instances', id]);
      if (!root || !await safeDirectory(path.join(root, '.obsidian'), false)) return new Response(null, { status: 404 });
      const record = await readJson(path.join(root, '.obsidian', 'instance.json'));
      if (record?.format === 2 && record.id === id && record.cover === name) image = await readInstanceImage(root, name);
    }
    if (image) return new Response(image.bytes, { headers: {
      'Content-Type': image.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    } });
  } catch { /* Missing, replaced and invalid images use the artwork fallback in the renderer. */ }
  return new Response(null, { status: 404 });
}

// Runs inside a sandboxed Chromium renderer. Its raster decoder handles WebP on every desktop platform.
async function resizePublishedImage(source, limit) {
  const img = new Image();
  img.src = source;
  await img.decode();
  const canvas = document.createElement('canvas');
  let longest = Math.min(1024, Math.max(img.naturalWidth, img.naturalHeight));
  while (longest >= 1) {
    const scale = longest / Math.max(img.naturalWidth, img.naturalHeight);
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#201b2b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    if (dataUrl.length <= 23 + 4 * Math.floor(limit / 3)) return dataUrl;
    longest = Math.floor(longest * 0.7);
  }
  throw Error('Не удалось подготовить обложку для публикации.');
}

async function portableCover(image) {
  if (!image) return null;
  const data = 'data:' + image.type + ';base64,' + image.bytes.toString('base64');
  if (image.bytes.length <= publishedLimit) return data;
  const { BrowserWindow } = require('electron');
  const worker = new BrowserWindow({ show: false, skipTaskbar: true, width: 128, height: 128,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'obsidian-cover-images' } });
  try {
    await worker.loadURL('about:blank');
    const result = await worker.webContents.executeJavaScript('(' + resizePublishedImage.toString() + ')(' + JSON.stringify(data) + ',' + publishedLimit + ')');
    if (decodeCover(result).bytes.length > publishedLimit) throw Error('Слишком большая обложка.');
    return result;
  } catch (cause) { throw Error('Не удалось подготовить уменьшенную обложку для публикации.', { cause }); }
  finally { worker.destroy(); }
}

module.exports = { CoverPicker, coverResponse, decodeCover, readInstanceImage, portableCover, publishedLimit };
