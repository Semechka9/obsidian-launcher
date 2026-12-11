'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { statMaybe } = require('./paths.cjs');

const bundleDir = path.resolve(__dirname, '../../catalog');
const MAX_FILE = 256 * 1024 * 1024;
const MAX_ARCHIVE = 1024 * 1024 * 1024;
const jobs = new Map();

function checkedUrl(input, base, allowBundle = false) {
  const url = new URL(input, base);
  if (url.username || url.password || url.hash) throw Error('Недопустимый адрес ресурса.');
  if (allowBundle && url.protocol === 'bundle:' && !url.host) {
    const names = decodeURIComponent(url.pathname).slice(1).split('/');
    if (!names.length || names.some(name => !name || !/^[a-zA-Z0-9._-]+$/.test(name) || name === '..' || name === '.')) throw Error('Недопустимый путь локального ресурса.');
    return url.href;
  }
  const loopback = host => ['localhost','127.0.0.1','[::1]'].includes(host);
  const localBase = !base || (new URL(base).protocol === 'http:' && loopback(new URL(base).hostname));
  if (url.protocol !== 'https:' && !(localBase && url.protocol === 'http:' && loopback(url.hostname))) throw Error('Каталог и его файлы должны использовать HTTPS.');
  return url.href;
}

async function responseFor(url, timeout, jsonBody) {
  let address = url;
  for (let redirects = 0; redirects <= 5; redirects++) {
    let response;
    try {
      response = await fetch(address, {
        redirect: 'manual', signal: AbortSignal.timeout(timeout),
        ...(jsonBody !== undefined && { method: 'POST', body: JSON.stringify(jsonBody) }),
        headers: { 'User-Agent': 'Obsidian-Launcher/1.0 (Minecraft desktop launcher)', 'Accept-Encoding': 'identity',
          ...(jsonBody !== undefined && { 'Content-Type': 'application/json' }) },
      });
    } catch (cause) {
      throw new Error('Не удалось подключиться к ' + new URL(address).hostname + '. Проверьте подключение к сети.', { cause });
    }
    if ([301,302,303,307,308].includes(response.status)) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw Error('Сервер вернул пустой редирект.');
      const redirected = checkedUrl(next, address);
      if (jsonBody !== undefined && (new URL(redirected).origin !== new URL(address).origin || ![307, 308].includes(response.status))) {
        throw Error('Неожиданное перенаправление запроса Modrinth.');
      }
      address = redirected;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error('HTTP ' + response.status + ' — ' + new URL(address).hostname);
    }
    return response;
  }
  throw Error('Слишком много перенаправлений.');
}

async function jsonFrom(url, max = 8 * 1024 * 1024, body) {
  const response = await responseFor(checkedUrl(url), 15000, body);
  const pieces = [];
  let bytes = 0;
  for await (const piece of Readable.fromWeb(response.body)) {
    bytes += piece.length;
    if (bytes > max) throw Error('Слишком большой JSON.');
    pieces.push(piece);
  }
  return JSON.parse(Buffer.concat(pieces).toString('utf8'));
}

async function hashFile(file) {
  const hash = createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function hexSha1(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)) throw Error('В каталоге указан недопустимый SHA1.');
  return value.toLowerCase();
}

// Content-addressed cache. All network and bundled bytes pass through the same size/hash checks.
function objectPath(cacheDir, hash) {
  return path.join(path.resolve(cacheDir), 'packs-v1', 'objects', hexSha1(hash));
}

async function getObject(source, cacheDir, limit, progress = () => {}) {
  const hash = source.sha1 != null ? hexSha1(source.sha1) : null;
  const dir = path.join(path.resolve(cacheDir), 'packs-v1', 'objects');
  const target = hash && path.join(dir, hash);
  const key = target || JSON.stringify([dir, source.url, source.size, limit]);
  if (jobs.has(key)) return jobs.get(key);
  const task = (async () => {
    await fsp.mkdir(dir, { recursive: true });
    const existing = target && await statMaybe(target);
    if (existing && !existing.isSymbolicLink() && existing.isFile() && existing.size <= limit &&
        (source.size == null || source.size === existing.size) && await hashFile(target) === hash) return target;
    const temporary = path.join(dir, randomUUID() + '.partial');
    try {
      const address = new URL(source.url);
      let stream, total;
      if (address.protocol === 'bundle:') {
        checkedUrl(address.href, undefined, true);
        const file = path.join(bundleDir, decodeURIComponent(address.pathname).slice(1));
        total = (await fsp.stat(file)).size;
        stream = fs.createReadStream(file);
      } else {
        const res = await responseFor(checkedUrl(address.href), 10 * 60 * 1000);
        stream = Readable.fromWeb(res.body);
        total = Number(res.headers.get('content-length')) || 0;
      }
      const cap = source.size ?? limit;
      // A header is only a hint. Limit the actual bytes accepted as well.
      if (total > limit || (cap !== limit && total > cap)) { stream.destroy(); throw Error('Файл превышает разрешённый размер.'); }
      const digest = createHash('sha1');
      let received = 0;
      const start = performance.now();
      let last = start;
      const speed = now => address.protocol === 'bundle:' ? 0 : received * 1000 / (Math.max(1, now - start) * 1024 * 1024);
      const verify = new Transform({
        transform(chunk, enc, next) {
          received += chunk.length;
          if (received > cap || received > limit) return next(Error('Файл превышает разрешённый размер.'));
          digest.update(chunk);
          const now = performance.now();
          if (now - last >= 160) {
            progress(received, source.size ?? total, speed(now));
            last = now;
          }
          next(null, chunk);
        },
      });
      await pipeline(stream, verify, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
      const actual = digest.digest('hex');
      if ((source.size != null && received !== source.size) || (hash && actual !== hash)) throw Error('SHA1 или размер файла не совпадает: ' + (source.path || 'архив сборки'));
      const object = path.join(dir, actual);
      await fsp.rename(temporary, object);
      progress(received, received, speed(performance.now()));
      return object;
    } finally { await fsp.rm(temporary, { force: true }); }
  })();
  jobs.set(key, task);
  try { return await task; } finally { jobs.delete(key); }
}

module.exports = { bundleDir, MAX_FILE, MAX_ARCHIVE, checkedUrl, jsonFrom, getObject, hashFile, hexSha1, objectPath };
