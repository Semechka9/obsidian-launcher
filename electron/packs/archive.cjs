'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { Readable, Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { relativeName } = require('./paths.cjs');
const { MAX_FILE, MAX_ARCHIVE } = require('./transport.cjs');
const { fileSet } = require('./catalog.cjs');

const utf8 = new TextDecoder('utf-8', { fatal: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n >>> 0;
});

function crc32(value, previous = 0) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(value, previous);
  let crc = previous ^ 0xffffffff;
  for (const byte of value) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function bytes(handle, offset, size) {
  const buffer = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const chunk = await handle.read(buffer, read, size - read, offset + read);
    if (!chunk.bytesRead) throw Error('Архив обрезан.');
    read += chunk.bytesRead;
  }
  return buffer;
}

// Standard single-disk ZIP32 archives with stored or deflated UTF-8 members.
async function archiveEntries(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const size = (await handle.stat()).size;
    if (size > MAX_ARCHIVE || size < 22) throw Error('Некорректный размер ZIP.');
    const length = Math.min(size, 65557);
    const tail = await bytes(handle, size - length, length);
    let eocd = length - 22;
    while (eocd >= 0 && (tail.readUInt32LE(eocd) !== 0x06054b50 || eocd + 22 + tail.readUInt16LE(eocd + 20) !== length)) eocd--;
    if (eocd < 0) throw Error('Отсутствует каталог ZIP.');
    const count = tail.readUInt16LE(eocd + 10);
    const centralSize = tail.readUInt32LE(eocd + 12);
    const centralOffset = tail.readUInt32LE(eocd + 16);
    if (tail.readUInt32LE(eocd + 4) || tail.readUInt16LE(eocd + 8) !== count || count > 10000 ||
        centralSize > 16 * 1024 ** 2 || centralOffset + centralSize !== size - length + eocd) throw Error('Формат или размер ZIP не поддерживается.');
    const central = await bytes(handle, centralOffset, centralSize);
    const entries = [];
    let offset = 0, total = 0;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > central.length || central.readUInt32LE(offset) !== 0x02014b50) throw Error('Повреждён каталог ZIP.');
      const flags = central.readUInt16LE(offset + 8), method = central.readUInt16LE(offset + 10);
      const crc = central.readUInt32LE(offset + 16), compressed = central.readUInt32LE(offset + 20), expanded = central.readUInt32LE(offset + 24);
      const nameLength = central.readUInt16LE(offset + 28), extra = central.readUInt16LE(offset + 30), comment = central.readUInt16LE(offset + 32);
      const kind = (central.readUInt32LE(offset + 38) >>> 16) & 0xf000;
      const local = central.readUInt32LE(offset + 42);
      const end = offset + 46 + nameLength + extra + comment;
      if (end > central.length || flags & ~0x80e || ![0,8].includes(method) || ![0,0x4000,0x8000].includes(kind) ||
          central.readUInt16LE(offset + 34) || local + 30 > centralOffset || expanded > MAX_FILE || (method === 0 && expanded !== compressed)) throw Error('Недопустимая запись в ZIP.');
      const rawName = utf8.decode(central.subarray(offset + 46, offset + 46 + nameLength));
      const directory = rawName.endsWith('/');
      const name = relativeName(directory ? rawName.slice(0, -1) : rawName, directory);
      if (directory ? (expanded || kind === 0x8000) : kind === 0x4000) throw Error('Недопустимый каталог ZIP.');
      total += expanded;
      if (total > 2 * 1024 ** 3) throw Error('Распакованный архив слишком велик.');
      if (!directory) {
        const header = await bytes(handle, local, 30);
        if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(6) !== flags || header.readUInt16LE(8) !== method ||
            header.readUInt16LE(26) !== nameLength) throw Error('Заголовки члена ZIP расходятся.');
        const localName = await bytes(handle, local + 30, nameLength);
        if (utf8.decode(localName) !== name) throw Error('Имя члена ZIP расходится с каталогом.');
        const start = local + 30 + nameLength + header.readUInt16LE(28);
        if (start + compressed > centralOffset) throw Error('Данные члена ZIP вне архива.');
        entries.push({ path: name, file, start, compressed, size: expanded, method, crc });
      }
      offset = end;
    }
    if (offset !== central.length) throw Error('Повреждён размер каталога ZIP.');
    fileSet(entries);
    return entries;
  } finally { await handle.close(); }
}

async function readEntry(entry, output) {
  const hash = createHash('sha1');
  let size = 0, crc = 0;
  const verify = new Transform({
    transform(chunk, enc, done) {
      size += chunk.length;
      if (size > entry.size) return done(Error('Превышен заявленный размер: ' + entry.path));
      hash.update(chunk);
      crc = crc32(chunk, crc);
      done(null, chunk);
    },
  });
  const input = entry.compressed
    ? fs.createReadStream(entry.file, { start: entry.start, end: entry.start + entry.compressed - 1 })
    : Readable.from([]);
  const target = output ? fs.createWriteStream(output, { flags: 'wx', mode: 0o600 }) : new Writable({ write(c, e, done) { done(); } });
  await pipeline(input, ...(entry.method === 8 ? [zlib.createInflateRaw()] : []), verify, target);
  if (size !== entry.size || crc !== entry.crc) throw Error('Неверный размер или CRC: ' + entry.path);
  return hash.digest('hex');
}

module.exports = { archiveEntries, readEntry, crc32 };
