const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

function safePath(root, relative) {
  const parts = String(relative).replaceAll('\\', '/').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' ||
    /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
    throw new Error('Некорректный путь в манифесте: ' + relative);
  }
  return path.join(root, ...parts);
}

function validVersionId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_.+~ -]{0,150}$/i.test(id) &&
    !/[. ]$/.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(id);
}

function checkedId(id) {
  if (!validVersionId(id)) {
    throw new Error('Некорректный идентификатор версии: ' + id);
  }
  return id;
}

async function atomicWrite(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.part';
  try {
    await fsp.writeFile(tmp, value, { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, file);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

async function jsonFile(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

async function responseFor(url, timeoutMs = 30000) {
  let target = new URL(url);
  const signal = AbortSignal.timeout(timeoutMs);
  for (let i = 0; i < 8; i++) {
    if (target.protocol !== 'https:' || target.username || target.password) {
      throw new Error('Для загрузки игры нужен HTTPS-адрес');
    }
    let response;
    try {
      response = await fetch(target, {
        redirect: 'manual', signal, headers: { 'User-Agent': 'ObsidianLauncher/1.0' }
      });
    } catch (cause) {
      throw new Error('Не удалось загрузить данные с ' + target.hostname + '. Проверьте подключение к сети.', { cause });
    }
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      target = new URL(response.headers.get('location'), target);
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error('HTTP ' + response.status + ' — ' + target.hostname + target.pathname);
      error.status = response.status;
      throw error;
    }
    return response;
  }
  throw new Error('Слишком много перенаправлений при загрузке: ' + target.hostname);
}

async function getJson(url) {
  const response = await responseFor(url);
  try { return await response.json(); }
  catch (cause) { throw new Error('Не удалось прочитать ответ ' + new URL(url).hostname + '. Повторите загрузку.', { cause }); }
}

async function fileHash(file, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function validFile(job) {
  const stat = await fsp.stat(job.file).catch(() => null);
  if (!stat?.isFile() || (stat.size === 0 && job.size !== 0) || (job.size != null && stat.size !== job.size)) return false;
  const algorithm = job.sha256 ? 'sha256' : 'sha1';
  let expected = job[algorithm];
  if (!expected && job.rememberHash) {
    expected = await fsp.readFile(job.file + '.obsidian-sha1', 'utf8').catch(() => '');
    if (!expected) return false;
  }
  return !expected || (await fileHash(job.file, algorithm)) === expected.toLowerCase();
}

async function download(job, onBytes = () => {}) {
  if (await validFile(job)) return job.file;
  if (!job.url) throw new Error('Файл отсутствует или повреждён: ' + job.file);
  const algorithm = job.sha256 ? 'sha256' : 'sha1';
  const expected = job[algorithm]?.toLowerCase();
  await fsp.mkdir(path.dirname(job.file), { recursive: true });
  const tmp = job.file + '.' + randomUUID() + '.part';
  try {
    const response = await responseFor(job.url, 30 * 60 * 1000);
    const hash = createHash(algorithm);
    let received = 0;
    const total = job.size || Number(response.headers.get('content-length')) || 0;
    const meter = new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        received += chunk.length;
        onBytes(chunk.length, received, total);
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), meter,
      fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    const actual = hash.digest('hex');
    if ((!received && job.size !== 0) || (job.size != null && job.size !== received) || (expected && actual !== expected)) {
      throw new Error('Не совпал размер или хэш файла ' + path.basename(job.file));
    }
    await fsp.rename(tmp, job.file);
    if (!expected && job.rememberHash) await atomicWrite(job.file + '.obsidian-sha1', actual);
    return job.file;
  } finally {
    await fsp.rm(tmp, { force: true });
  }
}

async function batch(jobs, phase, label, onProgress, workers = 8) {
  const unique = [...new Map(jobs.map(job => [job.file, job])).values()];
  const progress = new Map();
  let next = 0, completed = 0, bytes = 0, speed = 0, reported = 0;
  let sampled = Date.now();
  let failure;
  const emit = (force = false) => {
    const now = Date.now();
    if (!force && now - reported < 150) return;
    if (now - sampled >= 500) {
      speed = bytes / 1e6 / ((now - sampled) / 1000);
      bytes = 0;
      sampled = now;
    }
    const partial = [...progress.values()].reduce((sum, n) => sum + n, 0);
    const percent = unique.length ? 100 * (completed + partial) / unique.length : 100;
    onProgress?.({ phase, message: label + ' · ' + completed + ' / ' + unique.length,
      percent: Math.min(100, percent), speedMbps: speed });
    reported = now;
  };
  const run = async () => {
    while (!failure && next < unique.length) {
      const job = unique[next++];
      try {
        await download(job, (delta, done, total) => {
          bytes += delta;
          if (total) progress.set(job.file, Math.min(0.99, done / total));
          emit();
        });
        progress.delete(job.file);
        completed++;
        emit();
      } catch (error) { failure ??= error; }
    }
  };
  emit(true);
  await Promise.all(Array.from({ length: Math.min(workers, unique.length) }, run));
  if (failure) throw failure;
  emit(true);
}

module.exports = { safePath, validVersionId, checkedId, atomicWrite, jsonFile, responseFor, getJson, fileHash, validFile, download, batch };
