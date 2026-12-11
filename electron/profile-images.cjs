'use strict';

const { deflateSync, inflateSync } = require('node:zlib');

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxSkinBytes = 1024 * 1024;
const maxAvatarBytes = 5 * 1024 * 1024;
const maxAvatarUrlBytes = 64 * 1024;
const channelsFor = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const depthsFor = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function invalidPng() { return new Error('PNG-файл повреждён или имеет неподдерживаемую структуру.'); }

function pngHeader(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') throw invalidPng();
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  const depth = bytes[24], color = bytes[25], interlace = bytes[28];
  if (!width || !height || width > 16384 || height > 16384 || width * height > 40_000_000 ||
      !depthsFor[color]?.includes(depth) || bytes[26] !== 0 || bytes[27] !== 0 || interlace > 1) throw invalidPng();
  return { width, height, depth, color, interlace };
}

function parsePng(bytes) {
  const header = pngHeader(bytes);
  let palette, transparency, ended = false, inData = false, dataEnded = false;
  const data = [];
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw invalidPng();
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) throw invalidPng();
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw invalidPng();
    const chunk = bytes.subarray(offset + 8, end - 4);
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw invalidPng();
    } else if (type === 'PLTE') {
      if (palette || inData || dataEnded || !length || length % 3 || length > 768 || [0, 4].includes(header.color) ||
          (header.color === 3 && length / 3 > 2 ** header.depth)) throw invalidPng();
      palette = chunk;
    } else if (type === 'tRNS') {
      if (transparency || inData || dataEnded || !length ||
          (header.color === 0 ? length !== 2 : header.color === 2 ? length !== 6 :
            header.color === 3 ? !palette || length > palette.length / 3 : true)) throw invalidPng();
      transparency = chunk;
    } else if (type === 'IDAT') {
      if (dataEnded || (header.color === 3 && !palette)) throw invalidPng();
      inData = true;
      data.push(chunk);
    } else if (type === 'IEND') {
      if (length || !data.length || end !== bytes.length) throw invalidPng();
      ended = true;
    } else {
      if (type[0] === type[0].toUpperCase()) throw invalidPng();
      if (inData) { inData = false; dataEnded = true; }
    }
    offset = end;
    if (ended) break;
  }
  if (!ended || !data.length || (header.color === 3 && !palette)) throw invalidPng();
  return { ...header, palette, transparency, data: Buffer.concat(data) };
}

function passSize(size, start, step) { return Math.max(0, Math.ceil((size - start) / step)); }

function paeth(left, above, upperLeft) {
  const prediction = left + above - upperLeft;
  const a = Math.abs(prediction - left), b = Math.abs(prediction - above), c = Math.abs(prediction - upperLeft);
  return a <= b && a <= c ? left : b <= c ? above : upperLeft;
}

function decodePng(bytes) {
  const image = parsePng(bytes);
  const { width, height, depth, color, palette, transparency } = image;
  const channels = channelsFor[color], bitsPerPixel = channels * depth;
  const passes = image.interlace ? adam7 : [[0, 0, 1, 1]];
  const filteredSize = passes.reduce((total, [x, y, dx, dy]) => {
    const w = passSize(width, x, dx), h = passSize(height, y, dy);
    return total + (w && h ? (Math.ceil(w * bitsPerPixel / 8) + 1) * h : 0);
  }, 0);
  let filtered;
  try { filtered = inflateSync(image.data, { maxOutputLength: filteredSize }); }
  catch { throw invalidPng(); }
  if (filtered.length !== filteredSize) throw invalidPng();
  const pixels = Buffer.alloc(width * height * 4);
  const filterBytes = Math.max(1, Math.ceil(bitsPerPixel / 8)), sampleMax = 2 ** depth - 1;
  let offset = 0;
  for (const [startX, startY, stepX, stepY] of passes) {
    const passWidth = passSize(width, startX, stepX), passHeight = passSize(height, startY, stepY);
    if (!passWidth || !passHeight) continue;
    const rowBytes = Math.ceil(passWidth * bitsPerPixel / 8);
    let previous = Buffer.alloc(rowBytes);
    for (let y = 0; y < passHeight; y++) {
      const filter = filtered[offset++];
      if (filter > 4) throw invalidPng();
      const row = Buffer.from(filtered.subarray(offset, offset + rowBytes));
      offset += rowBytes;
      for (let byte = 0; byte < rowBytes; byte++) {
        const left = byte >= filterBytes ? row[byte - filterBytes] : 0;
        const above = previous[byte], upperLeft = byte >= filterBytes ? previous[byte - filterBytes] : 0;
        const predictor = filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) :
          filter === 4 ? paeth(left, above, upperLeft) : 0;
        row[byte] = (row[byte] + predictor) & 255;
      }
      function sample(index) {
        if (depth === 16) return row.readUInt16BE(index * 2);
        if (depth === 8) return row[index];
        const bit = index * depth;
        return (row[bit >>> 3] >>> (8 - depth - (bit & 7))) & sampleMax;
      }
      const byteSample = value => Math.round(value * 255 / sampleMax);
      for (let x = 0; x < passWidth; x++) {
        const position = ((startY + y * stepY) * width + startX + x * stepX) * 4;
        const index = x * channels;
        const first = sample(index);
        let red, green, blue, alpha = 255;
        if (color === 3) {
          if (first * 3 + 2 >= palette.length) throw invalidPng();
          [red, green, blue] = palette.subarray(first * 3, first * 3 + 3);
          alpha = transparency?.[first] ?? 255;
        } else if (color === 0 || color === 4) {
          red = green = blue = byteSample(first);
          if (color === 4) alpha = byteSample(sample(index + 1));
          else if (transparency && first === transparency.readUInt16BE(0)) alpha = 0;
        } else {
          const second = sample(index + 1), third = sample(index + 2);
          red = byteSample(first); green = byteSample(second); blue = byteSample(third);
          if (color === 6) alpha = byteSample(sample(index + 3));
          else if (transparency && first === transparency.readUInt16BE(0) && second === transparency.readUInt16BE(2) &&
              third === transparency.readUInt16BE(4)) alpha = 0;
        }
        pixels[position] = red; pixels[position + 1] = green; pixels[position + 2] = blue; pixels[position + 3] = alpha;
      }
      previous = row;
    }
  }
  return { width, height, pixels };
}

function pngChunk(type, content) {
  const chunk = Buffer.alloc(content.length + 12);
  chunk.writeUInt32BE(content.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  content.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, chunk.length - 4)), chunk.length - 4);
  return chunk;
}

function encodePng(width, height, pixels) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 40_000_000 ||
      !Buffer.isBuffer(pixels) || pixels.length !== width * height * 4) throw invalidPng();
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([pngSignature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

function validateSkin(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maxSkinBytes) throw new Error('Выберите PNG-скин размером до 1 МБ.');
  const { width, height } = pngHeader(bytes);
  if (width !== 64 || (height !== 32 && height !== 64)) throw new Error('Скин должен иметь размер 64×32 или 64×64 пикселя.');
  decodePng(bytes);
  return { width, height };
}

function legacyToModern(image) {
  const pixels = Buffer.alloc(64 * 64 * 4);
  image.pixels.copy(pixels);
  // Vanilla's six mirrored cuboid faces, first for the left leg, then the left arm.
  const faces = [
    [4, 16, 20, 48, 4, 4], [8, 16, 24, 48, 4, 4], [8, 20, 16, 52, 4, 12],
    [4, 20, 20, 52, 4, 12], [0, 20, 24, 52, 4, 12], [12, 20, 28, 52, 4, 12],
    [44, 16, 36, 48, 4, 4], [48, 16, 40, 48, 4, 4], [48, 20, 32, 52, 4, 12],
    [44, 20, 36, 52, 4, 12], [40, 20, 40, 52, 4, 12], [52, 20, 44, 52, 4, 12],
  ];
  for (const [sx, sy, dx, dy, width, height] of faces) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const source = ((sy + y) * 64 + sx + width - 1 - x) * 4;
      image.pixels.copy(pixels, ((dy + y) * 64 + dx + x) * 4, source, source + 4);
    }
  }
  function alphaRect(x, y, width, height, alpha) {
    for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) {
      pixels[(row * 64 + column) * 4 + 3] = alpha;
    }
  }
  // Match vanilla's legacy processing: old editors often wrote the unused hat
  // area as fully opaque. Preserve an intentional transparent hat, but clear
  // that area when every pixel is opaque, then restore the base body layers.
  let opaqueOverlay = true;
  for (let y = 0; y < 32 && opaqueOverlay; y++) for (let x = 32; x < 64; x++) {
    if (pixels[(y * 64 + x) * 4 + 3] < 128) { opaqueOverlay = false; break; }
  }
  if (opaqueOverlay) alphaRect(32, 0, 32, 32, 0);
  alphaRect(0, 0, 32, 16, 255);
  alphaRect(0, 16, 64, 16, 255);
  alphaRect(16, 48, 32, 16, 255);
  return encodePng(64, 64, pixels);
}

function detectModel(image) {
  if (image.height === 32) return 'classic';
  // The two columns beyond a three-pixel arm are unused in the slim UV layout.
  for (const [startX, startY, height] of [[50, 16, 4], [54, 20, 12], [42, 48, 4], [46, 52, 12]]) {
    for (let y = startY; y < startY + height; y++) for (let x = startX; x < startX + 2; x++) {
      if (image.pixels[(y * 64 + x) * 4 + 3] !== 0) return 'classic';
    }
  }
  return 'slim';
}

function prepareSkin(bytes) {
  validateSkin(bytes);
  const image = decodePng(bytes);
  return { original: bytes, bytes: image.height === 32 ? legacyToModern(image) : bytes, model: detectModel(image) };
}

function avatarType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maxAvatarBytes) throw new Error('Выберите аватар размером до 5 МБ.');
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature)) { pngHeader(bytes); return 'png'; }
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if (bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) + 8 <= bytes.length &&
      bytes.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))) return 'webp';
  throw new Error('Выберите изображение PNG, JPEG или WebP. Содержимое файла не соответствует формату.');
}

function makeAvatar(bytes, nativeImage) {
  avatarType(bytes);
  return renderAvatar(bytes, nativeImage);
}

function renderAvatar(bytes, nativeImage) {
  let png;
  try {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw invalidPng();
    const { width, height } = image.getSize();
    if (!width || !height || width * height > 40_000_000) throw invalidPng();
    const size = Math.min(width, height);
    png = image.crop({ x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), width: size, height: size })
      .resize({ width: 128, height: 128, quality: 'best' }).toPNG();
  } catch { throw new Error('Не удалось прочитать аватар. Выберите другое изображение PNG, JPEG или WebP.'); }
  const urlSize = value => 22 + Math.ceil(value.length / 3) * 4;
  if (urlSize(png) <= maxAvatarUrlBytes) return png;
  const { pixels } = decodePng(png);
  // Keep the exact 128×128 canvas and alpha channel, reducing RGB precision only for noisy images.
  for (const bits of [6, 5, 4, 3, 2]) {
    const reduced = Buffer.from(pixels), maximum = 2 ** bits - 1;
    for (let i = 0; i < reduced.length; i++) if ((i & 3) !== 3) reduced[i] = Math.round(Math.round(reduced[i] * maximum / 255) * 255 / maximum);
    png = encodePng(128, 128, reduced);
    if (urlSize(png) <= maxAvatarUrlBytes) return png;
  }
  throw new Error('Не удалось уменьшить аватар до 64 КБ. Выберите другое изображение.');
}

// nativeImage's platform decoder does not support WebP on Windows. Decode only
// this format with Chromium in a hidden sandbox; nativeImage still performs
// the crop, resize and final PNG export. No file URL or remote URL is loaded.
async function webpToPng(bytes) {
  const { BrowserWindow } = require('electron');
  const worker = new BrowserWindow({ show: false, skipTaskbar: true, width: 128, height: 128,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'obsidian-profile-images' } });
  let timeout;
  try {
    worker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const decoded = await Promise.race([(async () => {
      const html = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; script-src \'none\'">';
      await worker.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      worker.webContents.on('will-navigate', event => event.preventDefault());
      const source = 'data:image/webp;base64,' + bytes.toString('base64');
      return worker.webContents.executeJavaScript('(' + (async function decode(source) {
        const image = new Image();
        image.src = source;
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 16384 || image.naturalHeight > 16384 ||
            image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('image dimensions');
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/png');
      }).toString() + ')(' + JSON.stringify(source) + ')');
    })(), new Promise((_, reject) => { timeout = setTimeout(() => reject(invalidPng()), 15_000); })]);
    if (typeof decoded !== 'string' || !decoded.startsWith('data:image/png;base64,')) throw invalidPng();
    return Buffer.from(decoded.slice(22), 'base64');
  } finally { clearTimeout(timeout); worker.destroy(); }
}

async function prepareAvatar(bytes, nativeImage, decodeWebp = webpToPng) {
  const type = avatarType(bytes);
  try { return renderAvatar(type === 'webp' ? await decodeWebp(bytes) : bytes, nativeImage); }
  catch { throw new Error('Не удалось прочитать аватар. Выберите другое изображение PNG, JPEG или WebP.'); }
}

module.exports = { validateSkin, decodePng, encodePng, prepareSkin, makeAvatar, prepareAvatar };
