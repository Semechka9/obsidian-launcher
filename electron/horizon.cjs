'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { URL } = require('node:url');
const { createHash, randomUUID, randomBytes } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline, finished } = require('node:stream/promises');
const { once } = require('node:events');
const { StringDecoder } = require('node:string_decoder');
const childProcess = require('node:child_process');
const AdmZip = require('adm-zip');
const runtime = require('./runtime/index.cjs');
const { responseFor } = require('./runtime/io.cjs');

const build = 'nightly-2026-11-20-0a875da';
const zipUrl = 'https://github.com/horizon-rust/horizon/releases/download/nightly-2026-11-20/horizon-windows-x64.zip';
const zipSha256 = '5514bc94f1d2c9b370f4444726236ad9e303d2d34e1323593393e7ebe07abac3';
const zipSize = 77548753;
const minecraft = '26.3', javaMajor = 25;
const pinnedManifestUrl = 'https://piston-meta.mojang.com/v1/packages/11f1aefe473eefba0af62e3286c33b692807b2eb/26.3.json';
const pinnedManifestSha1 = '11f1aefe473eefba0af62e3286c33b692807b2eb';
const serverSha1 = '33680f5f2ac32864d6d7cf5e56a705fdb3e05f4c';
const serverSize = 62294556;
const receiptName = '.obsidian-horizon.json';
const resourcesRelative = '.local/horizon-client/26.3';
const MAX_ZIP = 128 * 1024 * 1024, MAX_ENTRIES = 5000;
const MAX_FILE = 256 * 1024 * 1024, MAX_TOTAL = 512 * 1024 * 1024;
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const fallbackTarget = { build, url: zipUrl, sha256: zipSha256, size: zipSize };

function normalizeTarget(value) {
  const source = value && typeof value === 'object' ? value : {};
  const target = { ...fallbackTarget };
  if (source.build !== undefined) {
    if (typeof source.build !== 'string' || !source.build.trim() || source.build.length > 120) throw new Error('Некорректная сборка Horizon в манифесте обновления.');
    target.build = source.build.trim();
  }
  if (source.url !== undefined) {
    let url;
    try { url = new URL(source.url); }
    catch { throw new Error('Некорректный адрес сборки Horizon в манифесте обновления.'); }
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
      throw new Error('Адрес сборки Horizon должен быть HTTPS без логина и нестандартного порта.');
    }
    target.url = url.href;
  }
  if (source.sha256 !== undefined) {
    if (typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)) {
      throw new Error('Некорректный SHA-256 сборки Horizon в манифесте обновления.');
    }
    target.sha256 = source.sha256;
  }
  if (source.size !== undefined) {
    if (!Number.isSafeInteger(source.size) || source.size < 1 || source.size > MAX_ZIP) {
      throw new Error('Некорректный размер сборки Horizon в манифесте обновления.');
    }
    target.size = source.size;
  }
  return target;
}

function targetNewer(next, installed) {
  if (typeof next !== 'string' || typeof installed !== 'string' || !next || !installed || next === installed) return false;
  const nightly = /^nightly-(\d{4}-\d{2}-\d{2})-[0-9a-z]+$/i;
  const a = nightly.exec(next), b = nightly.exec(installed);
  if (a && b) return a[1] > b[1];
  const release = /^(\d+)\.(\d+)\.(\d+)$/;
  const c = release.exec(next), d = release.exec(installed);
  if (c && d) {
    for (let index = 1; index <= 3; index++) {
      if (Number(c[index]) !== Number(d[index])) return Number(c[index]) > Number(d[index]);
    }
    return false;
  }
  return true;
}

function engineOutdated(installed, target) {
  const selected = normalizeTarget(target);
  return typeof installed === 'string' && installed !== selected.build ? selected.build : null;
}

function relativeParts(relative) {
  if (typeof relative !== 'string' || !relative || /^[\\/]/.test(relative) || /[\x00-\x1f<>:"|?*]/.test(relative)) {
    throw new Error('Недопустимый путь Horizon.');
  }
  const parts = relative.replaceAll('\\', '/').replace(/\/$/, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || reserved.test(part))) {
    throw new Error('Недопустимый путь Horizon.');
  }
  return parts;
}

function inside(root, relative) {
  const base = path.resolve(root), target = path.resolve(base, ...relativeParts(relative));
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  if (!normalize(target).startsWith(normalize(prefix))) throw new Error('Путь выходит за пределы папки Horizon.');
  return target;
}

function horizonDirectory(installDir) { return inside(installDir, 'rust/horizon'); }
function resourcesDirectory(root) { return inside(root, resourcesRelative); }

// lstat every component, including ancestors, so Windows junctions are rejected too.
async function inspect(file, missing = false) {
  const absolute = path.resolve(file), volume = path.parse(absolute).root;
  let current = volume;
  const parts = absolute.slice(volume.length).split(path.sep).filter(Boolean);
  let info = await fsp.lstat(volume);
  for (const [index, part] of parts.entries()) {
    current = path.resolve(current, part);
    try { info = await fsp.lstat(current); }
    catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
    if (info.isSymbolicLink()) throw new Error('Ссылки и junction в папках Horizon запрещены.');
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error('Недопустимая папка Horizon.');
  }
  return info;
}

async function directory(dir) {
  const absolute = path.resolve(dir), existing = await inspect(absolute, true);
  if (existing && !existing.isDirectory()) throw new Error('Недопустимая папка Horizon.');
  if (!existing) await fsp.mkdir(absolute, { recursive: true });
  if (!(await inspect(absolute)).isDirectory()) throw new Error('Недопустимая папка Horizon.');
  return absolute;
}

async function regularFile(file, missing = false) {
  const info = await inspect(file, missing);
  if (info && !info.isFile()) throw new Error('Ожидался обычный файл Horizon: ' + path.basename(file));
  return info;
}

async function treeSize(root) {
  let size = 0;
  for (const name of await fsp.readdir(root)) {
    const file = inside(root, name), info = await inspect(file);
    if (info.isDirectory()) size += await treeSize(file);
    else if (info.isFile()) size += info.size;
    else throw new Error('Недопустимый файл Horizon.');
  }
  return size;
}

async function readJson(file) {
  const info = await regularFile(file);
  if (info.size > 32 * 1024 * 1024) throw new Error('Слишком большой JSON Horizon.');
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

function parseLock(value) {
  const lock = typeof value === 'string' || Buffer.isBuffer(value) ? JSON.parse(String(value)) : value;
  const mc = lock?.minecraft;
  if (mc?.version !== minecraft) throw new Error('Horizon требует Minecraft 26.3.');
  if (mc.java_major !== javaMajor || mc.manifest_sha1 !== pinnedManifestSha1 || mc.server_sha1 !== serverSha1) {
    throw new Error('research-lock.json не соответствует Minecraft 26.3 и Java 25.');
  }
  return mc;
}

async function needsPrepare(root, receipt, buildId = build) {
  if (receipt?.format !== 1 || receipt.build !== buildId || receipt.minecraft !== minecraft) return true;
  const info = await inspect(resourcesDirectory(root), true);
  return !info?.isDirectory();
}

async function horizonStatus(root, target) {
  let selected;
  try { selected = normalizeTarget(target); }
  catch { selected = { ...fallbackTarget }; }
  const empty = { version: selected.build, installed: false, prepared: false, updateAvailable: false, installedVersion: null, sizeBytes: 0 };
  try {
    root = path.resolve(root);
    if (!(await inspect(root, true))?.isDirectory()) return empty;
    const exe = await regularFile(inside(root, 'horizon-client.exe'), true);
    const receiptFile = await regularFile(inside(root, receiptName), true);
    const installed = Boolean(exe && receiptFile);
    const receipt = receiptFile ? await readJson(inside(root, receiptName)) : null;
    return {
      version: selected.build, installed, prepared: installed && !await needsPrepare(root, receipt, selected.build),
      updateAvailable: Boolean(installed && receipt?.build && receipt.build !== selected.build && targetNewer(selected.build, receipt.build)),
      installedVersion: receipt?.build ?? null, sizeBytes: await treeSize(root),
    };
  } catch { return empty; }
}

async function receiptBuild(root) {
  try {
    const file = inside(path.resolve(root), receiptName);
    if (!await regularFile(file, true)) return null;
    const receipt = await readJson(file);
    return typeof receipt?.build === 'string' && receipt.build ? receipt.build : null;
  } catch { return null; }
}

async function atomicWrite(file, value) {
  await directory(path.dirname(file));
  await regularFile(file, true);
  const temp = inside(path.dirname(file), path.basename(file) + '.' + randomUUID() + '.part');
  try {
    await fsp.writeFile(temp, value, { flag: 'wx', mode: 0o600 });
    await regularFile(file, true);
    await inspect(path.dirname(file));
    await fsp.rename(temp, file);
  } finally {
    if (await regularFile(temp, true)) await fsp.unlink(temp);
  }
}

async function download({ url, file, algorithm = 'sha1', expected, size, limit = MAX_FILE, corrupt, onBytes }) {
  await directory(path.dirname(file));
  const old = await regularFile(file, true);
  if (old) await fsp.unlink(file);
  try {
    const response = await responseFor(url, 30 * 60 * 1000);
    const declared = Number(response.headers.get('content-length')) || 0;
    if (declared > limit) { await response.body?.cancel(); throw new Error('Загрузка Horizon превышает допустимый размер.'); }
    if (!response.body) throw new Error('Пустой ответ при загрузке Horizon.');
    const hash = createHash(algorithm);
    let received = 0;
    const meter = new Transform({ transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > limit) return callback(new Error('Загрузка Horizon превышает допустимый размер.'));
      hash.update(chunk);
      onBytes?.(received, size || declared);
      callback(null, chunk);
    } });
    await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    if ((size !== undefined && size !== received) || hash.digest('hex') !== expected) {
      throw new Error(corrupt || 'Не совпал размер или SHA-1 файла ' + path.basename(file));
    }
    return file;
  } catch (error) {
    if (await regularFile(file, true)) await fsp.unlink(file);
    throw error;
  }
}

async function verifiedDownload(job) {
  const part = inside(path.dirname(job.file), path.basename(job.file) + '.' + randomUUID() + '.part');
  try {
    await download({ ...job, file: part });
    await regularFile(job.file, true);
    await inspect(path.dirname(job.file));
    await fsp.rename(part, job.file);
  } finally {
    if (await regularFile(part, true)) await fsp.unlink(part);
  }
}

async function hasHash(file, expected, size, algorithm = 'sha1') {
  const stat = await regularFile(file, true);
  if (!stat || (size !== undefined && stat.size !== size)) return false;
  const hash = createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === expected;
}

async function safeExtract(source, destination) {
  const zip = source && typeof source.getEntries === 'function' ? source : new AdmZip(source);
  const entries = zip.getEntries();
  if (entries.length > MAX_ENTRIES) throw new Error('В архиве Horizon больше 5000 записей.');
  let total = 0;
  const seen = new Map();
  const records = entries.map(entry => {
    if ((entry.header.flags & 1) || ((entry.attr >>> 16 & 0o170000) === 0o120000)) {
      throw new Error('Зашифрованные записи и ссылки в ZIP Horizon запрещены.');
    }
    const parts = relativeParts(entry.entryName), relative = parts.join('/'), key = relative.toLowerCase();
    const size = entry.header.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FILE || (total += size) > MAX_TOTAL) {
      throw new Error('Архив Horizon превышает лимиты: 256 МБ на файл, 512 МБ всего.');
    }
    if (seen.has(key)) throw new Error('Повторяющиеся имена файлов в архиве Horizon.');
    for (let index = 1; index < parts.length; index++) {
      if (seen.get(parts.slice(0, index).join('/').toLowerCase()) === false) throw new Error('Конфликт путей ZIP Horizon.');
    }
    if (!entry.isDirectory && [...seen.keys()].some(name => name.startsWith(key + '/'))) throw new Error('Конфликт путей ZIP Horizon.');
    seen.set(key, entry.isDirectory);
    return { entry, relative, size };
  });
  const prefix = 'horizon-windows-x64';
  const common = records.length && records.every(({ entry, relative }) => relative.startsWith(prefix + '/') || (entry.isDirectory && relative === prefix));
  await directory(destination);
  for (const record of records) {
    if (common && record.relative === prefix) continue;
    const relative = common ? record.relative.slice(prefix.length + 1) : record.relative;
    const file = inside(destination, relative);
    if (record.entry.isDirectory) { await directory(file); continue; }
    await directory(path.dirname(file));
    const bytes = record.entry.getData();
    if (bytes.length !== record.size || bytes.length > MAX_FILE) throw new Error('Размер записи ZIP Horizon не соответствует заголовку.');
    await fsp.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  }
}

async function assetPlan(index, assetsDir) {
  if (!index?.objects || typeof index.objects !== 'object' || Array.isArray(index.objects)) throw new Error('Некорректный индекс ресурсов Minecraft.');
  const unique = new Map();
  for (const item of Object.values(index.objects)) {
    if (!item || typeof item.hash !== 'string' || !/^[a-f0-9]{40}$/.test(item.hash) || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > MAX_FILE) {
      throw new Error('Некорректный hash или размер в индексе ресурсов Minecraft.');
    }
    const relative = item.hash.slice(0, 2) + '/' + item.hash;
    const previous = unique.get(item.hash);
    if (previous && previous.size !== item.size) throw new Error('Размеры объекта ресурсов Minecraft не совпадают.');
    unique.set(item.hash, { hash: item.hash, size: item.size, file: inside(assetsDir, 'objects/' + relative), url: 'https://resources.download.minecraft.net/' + relative });
  }
  const plan = [];
  for (const job of unique.values()) {
    const info = await regularFile(job.file, true);
    if (!info) plan.push(job);
  }
  return plan;
}

async function libraryPlan(libraries, librariesDir) {
  if (!Array.isArray(libraries)) return [];
  const invalid = () => new Error('Некорректный список библиотек Minecraft 26.3.');
  if (libraries.length > 512) throw invalid();
  const platform = { win32: 'windows', darwin: 'osx' }[process.platform] || 'linux';
  const arch = { x64: 'x86_64', ia32: 'x86', arm64: 'arm64' }[process.arch] || process.arch;
  const matches = rule => {
    if (!rule || typeof rule !== 'object' || 'features' in rule) return false;
    if (rule.os?.name !== undefined && rule.os.name !== platform) return false;
    if (rule.os?.arch !== undefined && rule.os.arch !== arch) return false;
    if (rule.os?.version !== undefined) {
      try { if (!new RegExp(rule.os.version).test(os.release())) return false; }
      catch { return false; }
    }
    return true;
  };
  const unique = new Map();
  for (const library of libraries) {
    if (!library || typeof library !== 'object') throw invalid();
    let allowed = library.rules == null;
    if (library.rules != null) {
      if (!Array.isArray(library.rules)) throw invalid();
      for (const rule of library.rules) if (matches(rule)) allowed = rule.action === 'allow';
    }
    if (!allowed || library.downloads?.artifact === undefined) continue;
    const artifact = library.downloads.artifact;
    if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact) ||
        typeof artifact.path !== 'string' || !artifact.path || artifact.path.includes('\0') || artifact.path.includes('..') ||
        path.isAbsolute(artifact.path) || /^[a-z]:/i.test(artifact.path) ||
        typeof artifact.sha1 !== 'string' || !/^[a-f0-9]{40}$/.test(artifact.sha1) ||
        !Number.isInteger(artifact.size) || artifact.size < 0 || artifact.size > MAX_FILE || typeof artifact.url !== 'string') throw invalid();
    let url;
    try { url = new URL(artifact.url); } catch { throw invalid(); }
    if (url.protocol !== 'https:' || url.username || url.password) throw invalid();
    const file = inside(librariesDir, artifact.path);
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    const previous = unique.get(key);
    if (previous && (previous.sha1 !== artifact.sha1 || previous.size !== artifact.size)) throw invalid();
    if (!previous) unique.set(key, { file, url: artifact.url, sha1: artifact.sha1, size: artifact.size,
      label: typeof library.name === 'string' ? library.name : path.basename(file) });
  }
  const jobs = [];
  for (const job of unique.values()) if (!await hasHash(job.file, job.sha1, job.size)) jobs.push(job);
  return jobs;
}

async function pinnedLibraries(manifest, gameRoot, report) {
  const jobs = await libraryPlan(manifest.libraries, inside(gameRoot, 'libraries'));
  if (!jobs.length) return;
  let next = 0, completed = 0, lastReport = 0, failure;
  const progress = () => {
    const now = Date.now();
    if (lastReport && now - lastReport < 100) return;
    lastReport = now;
    report({ phase: 'libraries', message: 'Библиотеки Minecraft 26.3 — ' + completed + ' / ' + jobs.length,
      percent: completed / jobs.length * 100, speedMbps: 0 });
  };
  progress();
  await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, async () => {
    while (!failure && next < jobs.length) {
      const job = jobs[next++];
      try {
        await verifiedDownload({ url: job.url, file: job.file, expected: job.sha1, size: job.size });
        completed++;
        if (!failure) progress();
      } catch (error) {
        failure ??= new Error('Библиотека ' + path.basename(job.file) + ': ' + error.message, { cause: error });
      }
    }
  }));
  if (failure) throw failure;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, 100 - (Date.now() - lastReport))));
  progress();
}

async function pinnedFiles(root, gameRoot, report) {
  report({ phase: 'metadata', message: 'Закреплённый манифест Minecraft 26.3', percent: 0, speedMbps: 0 });
  const manifestFile = inside(root, '.local/minecraft/26.3/manifest.json');
  await verifiedDownload({ url: pinnedManifestUrl, file: manifestFile, expected: pinnedManifestSha1, limit: 16 * 1024 * 1024 });
  const manifest = await readJson(manifestFile);
  const index = manifest.assetIndex;
  if (manifest.id !== minecraft || typeof index?.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,150}$/i.test(index.id) ||
      !/^[a-f0-9]{40}$/.test(index.sha1 || '') || typeof index.url !== 'string') throw new Error('Некорректный закреплённый манифест Minecraft 26.3.');
  const assetsDir = inside(gameRoot, 'assets'), indexFile = inside(assetsDir, 'indexes/' + index.id + '.json');
  await verifiedDownload({ url: index.url, file: indexFile, expected: index.sha1, limit: 32 * 1024 * 1024 });
  const jobs = await assetPlan(await readJson(indexFile), assetsDir);
  let next = 0, completed = 0, lastReport = 0, failure;
  const progress = () => {
    const now = Date.now();
    if (now - lastReport < 100) return;
    lastReport = now;
    report({ phase: 'assets', message: 'Ресурсы Minecraft · ' + completed + ' / ' + jobs.length, percent: jobs.length ? completed / jobs.length * 100 : 100, speedMbps: 0 });
  };
  progress();
  await Promise.all(Array.from({ length: Math.min(8, jobs.length) }, async () => {
    while (!failure && next < jobs.length) {
      const job = jobs[next++];
      try { await verifiedDownload({ ...job, expected: job.hash }); completed++; progress(); }
      catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
  if (jobs.length) {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 100 - (Date.now() - lastReport))));
    progress();
  }
  await pinnedLibraries(manifest, gameRoot, report);
  const server = manifest.downloads?.server;
  if (!server || server.sha1 !== serverSha1 || server.size !== serverSize || typeof server.url !== 'string') throw new Error('Сервер Minecraft не соответствует закреплённому SHA-1.');
  const serverJar = inside(root, '.local/minecraft/26.3/server.jar');
  report({ phase: 'server', message: 'Проверка сервера Minecraft 26.3', percent: 0, speedMbps: 0 });
  if (!await hasHash(serverJar, serverSha1, serverSize)) {
    await verifiedDownload({ url: server.url, file: serverJar, expected: serverSha1, size: serverSize });
  }
  return serverJar;
}

function prepareFailure(message, lines, logPath) {
  const lastError = lines.findLast(line => /^error:/i.test(line));
  if (lastError) return new Error('Подготовка Horizon не удалась: ' + lastError.slice(0, 300) + '\nЛог: ' + logPath);
  const prefix = message.slice(0, 300);
  const tail = lines.join('\n').slice(-(1200 - prefix.length - 1));
  return new Error(prefix + (tail ? '\n' + tail : ''));
}

async function prepareResources(root, gameRoot, java, serverJar, report, buildId = build) {
  const executable = inside(root, 'horizon-prepare.exe');
  await regularFile(executable);
  await regularFile(java);
  const javaHome = path.dirname(path.dirname(java));
  const lines = [];
  await directory(inside(root, 'logs'));
  const logPath = inside(root, 'logs/horizon-prepare-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex') + '.log');
  const log = fs.createWriteStream(logPath, { flags: 'wx', mode: 0o600 });
  await new Promise((resolve, reject) => { log.once('open', resolve); log.once('error', reject); });
  const flushed = finished(log).catch(() => {});
  let logClosed = false;
  report({ phase: 'prepare', message: 'Подготовка ресурсов Horizon', percent: 0, speedMbps: 0 });
  try { await new Promise((resolve, reject) => {
    let child;
    try {
      child = childProcess.spawn(executable, ['--prepare', '--server-jar', serverJar, '--minecraft-dir', gameRoot, '--root', root], {
        cwd: root, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, JAVA_HOME: javaHome, PATH: path.dirname(java) + path.delimiter + (process.env.PATH || '') },
      });
    } catch (error) { reject(error); return; }
    log.on('error', () => { child.stdout.resume(); child.stderr.resume(); });
    let settled = false;
    const finish = error => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(); };
    const timer = setTimeout(() => {
      child.kill();
      finish(prepareFailure('Подготовка Horizon заняла слишком много времени', lines, logPath));
    }, 45 * 60 * 1000);
    const line = text => {
      if (settled) return;
      const message = text.slice(0, 200);
      lines.push(text.slice(0, 1200));
      if (lines.length > 30) lines.shift();
      if (!logClosed && !log.destroyed && !log.write(text + '\n')) {
        child.stdout.pause(); child.stderr.pause();
        log.once('drain', () => { child.stdout.resume(); child.stderr.resume(); });
      }
      const match = /(?:^|[^\d])(\d{1,3}(?:\.\d+)?)\s*%/.exec(message);
      report({ phase: 'prepare', message, ...(match ? { percent: Math.min(100, Number(match[1])) } : {}), speedMbps: 0 });
    };
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      const consume = text => {
        if (settled) return;
        pending += text;
        let index;
        while ((index = pending.search(/[\r\n]/)) !== -1) {
          const text = pending.slice(0, index);
          pending = pending.slice(index + 1);
          if (text) line(text);
        }
        // Keep untrusted output bounded even when a process never emits a newline.
        if (pending.length > 16384) { line(pending); pending = ''; }
      };
      stream.on('data', chunk => consume(decoder.write(chunk)));
      stream.on('end', () => { consume(decoder.end()); if (pending) line(pending); });
      stream.on('error', error => { child.kill(); finish(prepareFailure(error.message, lines, logPath)); });
    }
    child.once('error', error => finish(prepareFailure('Не удалось запустить подготовку Horizon: ' + error.message, lines, logPath)));
    child.once('close', (code, signal) => {
      finish(code === 0 ? null : prepareFailure('Подготовка Horizon завершилась с кодом ' + code + (signal ? ' (' + signal + ')' : ''), lines, logPath));
    });
  }); } catch (error) {
    error.logPath = logPath;
    throw error;
  } finally {
    logClosed = true;
    log.end();
    await flushed;
  }
  if (!(await inspect(resourcesDirectory(root), true))?.isDirectory()) {
    const error = prepareFailure('Horizon не создал папку ресурсов.', lines, logPath);
    error.logPath = logPath;
    throw error;
  }
  await treeSize(resourcesDirectory(root));
  await atomicWrite(inside(root, receiptName), JSON.stringify({ format: 1, build: buildId, minecraft, preparedAt: new Date().toISOString(), resources: resourcesDirectory(root) }, null, 2));
}

async function preservePrepared(root, stage, moves, buildId = build) {
  const receiptFile = inside(root, receiptName);
  let receipt = null;
  if (await regularFile(receiptFile, true)) {
    try { receipt = await readJson(receiptFile); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  const move = async relative => {
    const source = inside(root, relative), target = inside(stage, relative);
    if (await inspect(target, true)) return false;
    await directory(path.dirname(target));
    await inspect(source);
    await fsp.rename(source, target);
    moves.push(relative);
    return true;
  };
  if (await inspect(inside(root, 'game'), true)) await move('game');
  if (!await needsPrepare(root, receipt, buildId) && !await inspect(inside(stage, receiptName), true)) {
    await treeSize(resourcesDirectory(root));
    if (await move(resourcesRelative)) await atomicWrite(inside(stage, receiptName), JSON.stringify(receipt, null, 2));
  }
  const relativeServer = '.local/minecraft/26.3/server.jar';
  if (await hasHash(inside(root, relativeServer), serverSha1, serverSize)) await move(relativeServer);
}

async function installHorizon({ root, gameRoot, runtimeDir, settings, report = () => {}, target }) {
  const selected = normalizeTarget(target);
  if (selected.size > MAX_ZIP) throw new Error('Сборка Horizon превышает допустимый размер.');
  root = await directory(path.resolve(root));
  gameRoot = await directory(path.resolve(gameRoot));
  const part = inside(root, '.cache/horizon-' + selected.build + '.zip.part');
  const cacheRelative = '.cache/horizon-' + selected.build + '.zip', cached = inside(root, cacheRelative);
  const token = randomUUID(), stage = inside(root, '.install-' + token);
  const parent = path.dirname(root), ready = inside(parent, '.horizon-install-' + token);
  let stageMoved = false, installed = false;
  const preserved = [];
  try {
    const cachedInfo = await regularFile(cached, true);
    if (!cachedInfo || cachedInfo.size > MAX_ZIP || !await hasHash(cached, selected.sha256, undefined, 'sha256')) {
      let lastDownload = 0;
      report({ phase: 'horizon-download', message: 'Загрузка Horizon с официального GitHub', percent: 0, speedMbps: 0 });
      await download({ url: selected.url, file: part, algorithm: 'sha256', expected: selected.sha256, size: selected.size, limit: MAX_ZIP, corrupt: 'Архив Horizon повреждён',
        onBytes(received, total) {
          if (Date.now() - lastDownload < 100) return;
          lastDownload = Date.now();
          report({ phase: 'horizon-download', message: 'Загрузка Horizon с официального GitHub', percent: total ? Math.min(100, received / total * 100) : 0, speedMbps: 0 });
        },
      });
      await regularFile(cached, true);
      await inspect(path.dirname(cached));
      await fsp.rename(part, cached);
    }
    report({ phase: 'horizon-extract', message: 'Проверка и распаковка Horizon', percent: 0, speedMbps: 0 });
    await safeExtract(cached, stage);
    for (const name of ['horizon-client.exe', 'horizon-prepare.exe', 'research-lock.json']) await regularFile(inside(stage, name));
    parseLock(await readJson(inside(stage, 'research-lock.json')));
    await treeSize(root); // Refuse links anywhere before moving or removing old files.
    await preservePrepared(root, stage, preserved, selected.build);
    // Keep the verified archive through root replacement and use the existing
    // rollback path to restore it if a directory rename fails.
    const stagedCache = inside(stage, cacheRelative);
    if (await inspect(stagedCache, true)) throw new Error('Архив Horizon содержит служебный путь кэша.');
    await directory(path.dirname(stagedCache));
    await regularFile(cached);
    await fsp.rename(cached, stagedCache);
    preserved.push(cacheRelative);
    // A child cannot be renamed over its parent. Move the verified stage beside root
    // first, then remove the previous installation and atomically rename into place.
    await inspect(root);
    await inspect(parent);
    if (await inspect(ready, true)) throw new Error('Временная папка Horizon уже существует.');
    await fsp.rename(stage, ready);
    stageMoved = true;
    await fsp.rm(root, { recursive: true, force: true });
    await inspect(parent);
    await fsp.rename(ready, root);
    stageMoved = false;
    installed = true;
  } catch (error) {
    if (preserved.length) {
      const staged = stageMoved ? ready : stage;
      try {
        await directory(root);
        for (const relative of preserved) {
          const source = inside(staged, relative), target = inside(root, relative);
          if (await inspect(source, true) && !await inspect(target, true)) {
            await directory(path.dirname(target));
            await fsp.rename(source, target);
          }
        }
      } catch {
        // Retain staged resources if recovery is prevented by a locked path.
        error.message += '\nСохранённые ресурсы: ' + staged;
        throw error;
      }
    }
    throw error;
  } finally {
    const safeCleanup = async target => {
      if (!await inspect(target, true)) return;
      if (!installed) {
        for (const relative of preserved) if (await inspect(inside(target, relative), true)) return;
      }
      await treeSize(target);
      await fsp.rm(target, { recursive: true, force: true });
    };
    await safeCleanup(stage);
    if (stageMoved) await safeCleanup(ready);
    if (await regularFile(part, true)) await fsp.unlink(part);
  }
  // Inspect shared and runtime trees before handing them to the existing runtime,
  // which downloads into these directories and may reuse cached files.
  await treeSize(gameRoot);
  if (runtimeDir) { await directory(path.resolve(runtimeDir)); await treeSize(path.resolve(runtimeDir)); }
  const preparedGame = await runtime.prepareGame({ pack: { mcVersion: minecraft, loader: 'vanilla' }, instanceDir: inside(root, 'game'), gameRoot, runtimeDir, settings, onProgress: report });
  if (preparedGame.major !== undefined && preparedGame.major !== javaMajor) throw new Error('Для подготовки Horizon нужна Java 25.');
  const serverJar = await pinnedFiles(root, gameRoot, report);
  const receiptFile = inside(root, receiptName);
  const receipt = await regularFile(receiptFile, true) ? await readJson(receiptFile) : null;
  if (await needsPrepare(root, receipt, selected.build)) await prepareResources(root, gameRoot, preparedGame.java, serverJar, report, selected.build);
  report({ phase: 'ready', message: 'Horizon установлен', percent: 100, speedMbps: 0 });
  return horizonStatus(root, selected);
}

function launchArgs(root, settings, name) {
  return ['--resources', resourcesDirectory(root), '--name', name, '--width', String(settings.width), '--height', String(settings.height)];
}

async function launchHorizon(root, { settings, name, onExit, target } = {}) {
  const selected = normalizeTarget(target);
  root = path.resolve(root);
  if (!(await inspect(root)).isDirectory()) throw new Error('Horizon не установлен.');
  const receipt = await readJson(inside(root, receiptName));
  if (await needsPrepare(root, receipt, selected.build)) throw new Error('Horizon ещё не подготовлен. Переустановите клиент.');
  const executable = inside(root, 'horizon-client.exe');
  await regularFile(executable);
  await treeSize(resourcesDirectory(root));
  const cwd = await directory(inside(root, 'game'));
  await directory(inside(root, 'logs'));
  const logPath = inside(root, 'logs/horizon-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex') + '.log');
  const log = fs.createWriteStream(logPath, { flags: 'wx', mode: 0o600 });
  await new Promise((resolve, reject) => { log.once('open', resolve); log.once('error', reject); });
  const flushed = finished(log).catch(() => {});
  let child;
  try { child = childProcess.spawn(executable, launchArgs(root, settings, name), { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { log.end(); await flushed; throw error; }
  const copy = async stream => {
    try {
      for await (const chunk of stream) {
        if (!log.destroyed && !log.write(chunk)) await once(log, 'drain').catch(() => {});
      }
    } catch { stream.resume(); }
  };
  const copied = Promise.all([copy(child.stdout), copy(child.stderr)]);
  let started = false;
  child.once('close', async (code, signal) => {
    await copied;
    log.end();
    await flushed;
    if (started) onExit?.({ code, signal, logPath });
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', () => { started = true; resolve(); });
    child.once('error', reject);
  });
  return { pid: child.pid, logPath };
}

module.exports = { horizonStatus, installHorizon, launchHorizon, horizonDirectory, parseLock, assetPlan, libraryPlan, launchArgs, needsPrepare, safeExtract, normalizeTarget, targetNewer, engineOutdated, receiptBuild };
