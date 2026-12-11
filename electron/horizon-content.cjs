'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REGISTRY_URL = 'https://horizon-rust.github.io/horizon-mods/index.json';
const GAME = '26.3';
const REGISTRY_LIMIT = 8 * 1024 * 1024;
const FILE_LIMIT = 64 * 1024 * 1024;
const TTL = 24 * 60 * 60 * 1000;
const LEDGER_NAME = '.obsidian-horizon-content.json';
const DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const kinds = new Set(['mod', 'native-mod', 'resourcepack', 'shader', 'shaderpack']);
const folders = { mod: 'horizon-mods', resourcepack: 'resourcepacks', shader: 'shaderpacks', shaderpack: 'shaderpacks' };
const extensions = { mod: ['.hmod'], resourcepack: ['.zip'], shader: ['.hshader', '.zip'], shaderpack: ['.zip'] };
const idPattern = /^[a-z0-9][a-z0-9_.-]{0,127}$/i;
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function checkedId(id) {
  if (typeof id !== 'string' || !idPattern.test(id) || id.includes('..')) throw Error('Некорректный идентификатор контента Horizon.');
  return id;
}

function checkedName(name) {
  if (typeof name !== 'string' || !name || name.length > 240 || name !== path.basename(name) ||
      name.includes('..') || /[\\/\x00-\x1f<>:"|?*]/.test(name) || /[. ]$/.test(name) || reserved.test(name)) {
    throw Error('Недопустимое имя файла контента Horizon.');
  }
  return name;
}

function artifactName(kind, name) {
  if (!Object.hasOwn(extensions, kind)) throw Error(kind === 'native-mod' ? 'Нужна сборка Rust: нативные моды нельзя установить из реестра.' : 'Этот формат контента пока не поддерживается.');
  checkedName(name);
  if (!extensions[kind].includes(path.extname(name).toLowerCase())) throw Error('Неподдерживаемое расширение файла контента Horizon.');
  return name;
}

function names(value) {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return values.map(item => typeof item === 'string' ? item : item?.name || item?.login || item?.id || '').filter(item => typeof item === 'string' && item);
}

function normalizeVersion(version) {
  if (!version || typeof version !== 'object') return null;
  const file = version.file;
  return {
    version: typeof version.version === 'string' ? version.version : '',
    published: typeof version.published === 'string' ? version.published : '',
    changelog: typeof version.changelog === 'string' ? version.changelog : '',
    api: typeof version.api === 'string' || typeof version.api === 'number' ? String(version.api) : '',
    game: typeof version.game === 'string' ? version.game : '',
    file: file && typeof file === 'object' ? {
      name: typeof file.name === 'string' ? file.name : '',
      url: typeof file.url === 'string' ? file.url : '',
      size: file.size,
      sha256: typeof file.sha256 === 'string' ? file.sha256.toLowerCase() : '',
      ...(typeof file.signature === 'string' ? { signature: file.signature } : {}),
    } : null,
  };
}

function revokedIds(value) {
  if (Array.isArray(value)) return new Set(value.map(entry => typeof entry === 'string' ? entry : entry?.id || entry?.project || entry?.projectId).filter(Boolean));
  if (value && typeof value === 'object') return new Set(Object.keys(value));
  return new Set();
}

function normalizeRegistry(registry) {
  if (registry?.schema !== 1 || !Array.isArray(registry.projects)) throw Error('Реестр Horizon имеет неподдерживаемый формат.');
  const revoked = revokedIds(registry.revoked);
  const seen = new Set();
  const projects = [];
  for (const project of registry.projects) {
    if (!project || !kinds.has(project.kind) || revoked.has(project.id)) continue;
    try { checkedId(project.id); } catch { continue; }
    if (seen.has(project.id)) throw Error('Реестр Horizon содержит повторяющийся проект.');
    seen.add(project.id);
    const versions = Array.isArray(project.versions) ? project.versions.map(normalizeVersion).filter(Boolean) : [];
    const latest = versions.find(version => version.game === GAME) || null;
    projects.push({
      id: project.id, kind: project.kind,
      name: typeof project.name === 'string' && project.name ? project.name : project.id,
      summary: typeof project.summary === 'string' ? project.summary : '',
      description: typeof project.description === 'string' ? project.description : '',
      authors: names(project.authors), owners: names(project.owners),
      license: typeof project.license === 'string' ? project.license : '',
      source: typeof project.source === 'string' ? project.source : '',
      categories: names(project.categories), tags: names(project.tags),
      downloads: Number.isFinite(project.downloads) && project.downloads >= 0 ? project.downloads : 0,
      versions, latest, available: Boolean(latest),
    });
  }
  return projects;
}

// Inspect ancestors as well as the leaf: a junction must not redirect content into another game or Java pack.
async function inspect(file, missing = false) {
  const absolute = path.resolve(file);
  const volume = path.parse(absolute).root;
  let current = volume;
  let info = await fsp.lstat(volume);
  const parts = absolute.slice(volume.length).split(path.sep).filter(Boolean);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    try { info = await fsp.lstat(current); }
    catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
    if (info.isSymbolicLink()) throw Error('Ссылки и junction в папках контента Horizon запрещены.');
    if (index < parts.length - 1 && !info.isDirectory()) throw Error('Некорректная папка контента Horizon.');
  }
  return info;
}

async function directory(dir) {
  const info = await inspect(dir, true);
  if (info && !info.isDirectory()) throw Error('Некорректная папка контента Horizon.');
  if (!info) await fsp.mkdir(dir, { recursive: true });
  if (!(await inspect(dir)).isDirectory()) throw Error('Некорректная папка контента Horizon.');
}

async function regularFile(file, missing = true) {
  const info = await inspect(file, missing);
  if (info && !info.isFile()) throw Error('Ожидался обычный файл контента Horizon.');
  return info;
}

function rootPath(root) {
  if (typeof root !== 'string' || !root.trim() || !path.isAbsolute(root)) throw Error('Некорректная папка Horizon.');
  return path.resolve(root);
}

async function readText(file, limit = 1024 * 1024) {
  const info = await regularFile(file);
  if (!info) return null;
  if (info.size > limit) throw Error('Слишком большой служебный файл контента Horizon.');
  return fsp.readFile(file, 'utf8');
}

function parseLedger(text) {
  if (text === null) return [];
  const parsed = JSON.parse(text);
  const entries = Array.isArray(parsed) ? parsed : parsed?.entries;
  if (!Array.isArray(entries) || entries.length > 10000) throw Error('Повреждён список установленного контента Horizon.');
  const seen = new Set();
  return entries.map(entry => {
    checkedId(entry?.id);
    artifactName(entry.kind, entry.file);
    if (seen.has(entry.id) || typeof entry.version !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256) || typeof entry.installedAt !== 'string') {
      throw Error('Повреждён список установленного контента Horizon.');
    }
    seen.add(entry.id);
    return { id: entry.id, kind: entry.kind, version: entry.version, file: entry.file, sha256: entry.sha256.toLowerCase(), installedAt: entry.installedAt };
  });
}

function updateMods(text, id, enabled) {
  checkedId(id);
  const newline = text?.includes('\r\n') ? '\r\n' : '\n';
  const lines = (text || '').split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const prefix = 'mod.' + id + ':';
  let found = false;
  const output = [];
  for (const line of lines) {
    if (line.trim().startsWith(prefix)) {
      if (!found) output.push(prefix + String(enabled));
      found = true;
    } else output.push(line);
  }
  if (!found && enabled) output.push(prefix + 'true');
  return output.join(newline) + newline;
}

async function stageText(target, text) {
  await regularFile(target);
  const temp = target + '.' + randomUUID() + '.part';
  await fsp.writeFile(temp, text, { flag: 'wx', mode: 0o600 });
  return { target, temp };
}

// All replacements are staged first. Backups allow a failed ledger/mod-list commit to restore the artifact too.
async function commitChanges(changes) {
  const applied = [];
  const backups = [];
  const retainedBackups = new Set();
  try {
    for (const change of changes) {
      await inspect(path.dirname(change.target));
      const old = await regularFile(change.target);
      const backup = old ? change.target + '.' + randomUUID() + '.backup' : null;
      if (backup) await fsp.copyFile(change.target, backup, fs.constants.COPYFILE_EXCL);
      backups.push(backup);
      if (change.temp) await fsp.rename(change.temp, change.target);
      else if (old) await fsp.unlink(change.target);
      applied.push({ ...change, backup });
    }
  } catch (error) {
    let rollbackFailed = false;
    for (const change of applied.reverse()) {
      try {
        if (change.backup) await fsp.rename(change.backup, change.target);
        else await fsp.rm(change.target, { force: true });
      } catch {
        rollbackFailed = true;
        if (change.backup) retainedBackups.add(change.backup);
      }
    }
    if (rollbackFailed) throw Error('Не удалось завершить установку и восстановить все файлы. Исходные файлы сохранены рядом с расширением .backup.', { cause: error });
    throw error;
  } finally {
    for (const file of [...changes.map(change => change.temp), ...backups].filter(file => file && !retainedBackups.has(file))) await fsp.rm(file, { force: true });
  }
}

async function atomicText(target, text) {
  await directory(path.dirname(target));
  await commitChanges([await stageText(target, text)]);
}

function allowedUrl(value, allowedHosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowedHosts.has(url.hostname)) {
    throw Error('Недопустимый адрес загрузки контента Horizon.');
  }
  return url;
}

async function cancel(response) { try { await response.body?.cancel(); } catch {} }

function createHorizonContent(options = {}) {
  const fetcher = options.fetch || ((...args) => fetch(...args));
  const now = options.now || Date.now;
  const rootLocks = new Map();
  let memoryCache = null;
  let registryRequest = null;

  function userData() {
    const configured = typeof options.userDataPath === 'function' ? options.userDataPath() : options.userDataPath;
    return configured || require('electron').app.getPath('userData');
  }

  async function responseFor(value, allowedHosts) {
    let target = allowedUrl(value, allowedHosts);
    const signal = AbortSignal.timeout(30000);
    for (let redirects = 0; redirects <= 8; redirects++) {
      const response = await fetcher(target.href, { redirect: 'manual', signal, headers: { 'User-Agent': 'ObsidianLauncher/1.0' } });
      // Check every response URL too, even if a fetch adapter followed redirects itself.
      if (response.url) {
        try { allowedUrl(response.url, allowedHosts); }
        catch (error) { await cancel(response); throw error; }
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await cancel(response);
        if (!location) throw Error('Пустое перенаправление при загрузке контента Horizon.');
        target = allowedUrl(new URL(location, target).href, allowedHosts);
        continue;
      }
      if (!response.ok) { await cancel(response); throw Error('Не удалось скачать файл (HTTP ' + response.status + ').'); }
      if (!response.body) throw Error('Не удалось скачать файл: пустой ответ сервера.');
      return { response, signal };
    }
    throw Error('Слишком много перенаправлений при загрузке контента Horizon.');
  }

  async function fetchRegistry() {
    const { response, signal } = await responseFor(REGISTRY_URL, new Set(['horizon-rust.github.io']));
    const declared = Number(response.headers.get('content-length'));
    if (declared > REGISTRY_LIMIT) { await cancel(response); throw Error('Реестр Horizon превышает 8 МБ.'); }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > REGISTRY_LIMIT) { await cancel(response); throw Error('Реестр Horizon превышает 8 МБ.'); }
      chunks.push(bytes);
    }
    const registry = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const projects = normalizeRegistry(registry);
    const timestamp = now();
    await atomicText(path.join(userData(), 'horizon-registry.json'), JSON.stringify({ timestamp, registry }));
    memoryCache = { projects, timestamp };
    return projects;
  }

  async function loadHorizonRegistry({ force = false } = {}) {
    if (!force) {
      if (memoryCache && now() >= memoryCache.timestamp && now() - memoryCache.timestamp < TTL) return memoryCache.projects;
      try {
        const text = await readText(path.join(userData(), 'horizon-registry.json'), REGISTRY_LIMIT + 1024);
        const cached = text && JSON.parse(text);
        if (cached && Number.isFinite(cached.timestamp) && now() >= cached.timestamp && now() - cached.timestamp < TTL) {
          memoryCache = { projects: normalizeRegistry(cached.registry), timestamp: cached.timestamp };
          return memoryCache.projects;
        }
      } catch { /* Invalid cache is replaced only by a validated registry. */ }
    }
    if (!registryRequest) registryRequest = fetchRegistry().finally(() => { registryRequest = null; });
    return registryRequest;
  }

  async function horizonContentStatus(root) {
    root = rootPath(root);
    const game = path.join(root, 'game');
    const lists = await Promise.all(['horizon-mods', 'resourcepacks', 'shaderpacks'].map(async folder => {
      const dir = path.join(game, folder);
      const info = await inspect(dir, true);
      if (!info) return [];
      if (!info.isDirectory()) throw Error('Некорректная папка контента Horizon.');
      return (await fsp.readdir(dir, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name);
    }));
    const [ledgerText, modsText] = await Promise.all([
      readText(path.join(game, LEDGER_NAME)), readText(path.join(game, 'horizon-mods.txt')),
    ]);
    const ledger = parseLedger(ledgerText);
    const files = { mods: lists[0], resourcepacks: lists[1], shaderpacks: lists[2] };
    const byFolder = { 'horizon-mods': files.mods, resourcepacks: files.resourcepacks, shaderpacks: files.shaderpacks };
    const installedIds = ledger.filter(entry => byFolder[folders[entry.kind]].includes(entry.file)).map(entry => entry.id);
    const enabledMods = {};
    for (const line of (modsText || '').split(/\r?\n/)) {
      const match = /^\s*mod\.([a-z0-9_.-]+):(true|false)\s*$/i.exec(line);
      if (match) Object.defineProperty(enabledMods, match[1], { value: match[2].toLowerCase() === 'true', enumerable: true, configurable: true, writable: true });
    }
    return { installedIds, files, enabledMods, ledger };
  }

  async function withRoot(root, action) {
    root = rootPath(root);
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    const previous = rootLocks.get(key) || Promise.resolve();
    const request = previous.catch(() => {}).then(() => action(root));
    rootLocks.set(key, request);
    try { return await request; }
    finally { if (rootLocks.get(key) === request) rootLocks.delete(key); }
  }

  async function downloadFile(file, temp) {
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > FILE_LIMIT || !/^[a-f0-9]{64}$/i.test(file.sha256)) {
      throw Error('В реестре указан некорректный размер или SHA-256 файла.');
    }
    const { response, signal } = await responseFor(file.url, DOWNLOAD_HOSTS);
    const declared = Number(response.headers.get('content-length'));
    if (declared > FILE_LIMIT) { await cancel(response); throw Error('Файл контента Horizon превышает 64 МБ.'); }
    let received = 0;
    const hash = createHash('sha256');
    const meter = new Transform({ transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > FILE_LIMIT) return callback(Error('Файл контента Horizon превышает 64 МБ.'));
      hash.update(chunk);
      callback(null, chunk);
    } });
    await pipeline(Readable.from(response.body), meter, fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 }), { signal });
    if (received !== file.size) throw Error('Не совпал размер файла контента Horizon.');
    if (hash.digest('hex') !== file.sha256.toLowerCase()) throw Error('Не совпал SHA-256 файла контента Horizon.');
  }

  async function hashFile(file) {
    const hash = createHash('sha256');
    for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
    return hash.digest('hex');
  }

  async function installHorizonContent(root, { id } = {}, options = {}) {
    checkedId(id);
    const project = (await loadHorizonRegistry()).find(project => project.id === id);
    if (!project) throw Error('Проект отсутствует в реестре Horizon или отозван.');
    if (!Object.hasOwn(folders, project.kind)) artifactName(project.kind, '');
    const version = project.latest;
    if (!version || !version.file) throw Error('Нет версии контента для Horizon 26.3.');
    const file = version.file;
    const name = artifactName(project.kind, file.name);
    // Reject invalid addresses and manifest metadata before creating directories.
    allowedUrl(file.url, DOWNLOAD_HOSTS);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > FILE_LIMIT || !/^[a-f0-9]{64}$/i.test(file.sha256)) {
      throw Error('В реестре указан некорректный размер или SHA-256 файла.');
    }
    return withRoot(root, async root => {
      const game = path.join(root, 'game');
      if (options.requiredBuild && project.kind !== 'resourcepack') {
        let installed = null;
        try {
          const text = await readText(path.join(root, '.obsidian-horizon.json'), 1024 * 1024);
          if (text) installed = JSON.parse(text)?.build ?? null;
        } catch { installed = null; }
        if (typeof installed === 'string' && installed !== options.requiredBuild) {
          throw Error('Сначала обновите движок Horizon до ' + options.requiredBuild + '.');
        }
      }
      const destination = path.join(game, folders[project.kind]);
      await directory(destination);
      const target = path.join(destination, name);
      const ledgerFile = path.join(game, LEDGER_NAME);
      const ledger = parseLedger(await readText(ledgerFile));
      const previous = ledger.find(entry => entry.id === id);
      if (ledger.some(entry => entry.id !== id && folders[entry.kind] === folders[project.kind] && entry.file.toLowerCase() === name.toLowerCase())) {
        throw Error('Файл уже принадлежит другому проекту Horizon.');
      }
      const existing = await regularFile(target);
      if (existing) {
        if (existing.size > FILE_LIMIT) throw Error('В папке уже есть другой файл с таким именем.');
        const currentHash = await hashFile(target);
        const owned = previous && previous.file === name && folders[previous.kind] === folders[project.kind];
        if (!owned && currentHash !== file.sha256) throw Error('В папке уже есть другой файл с таким именем.');
        if (owned && currentHash !== previous.sha256 && currentHash !== file.sha256) throw Error('Установленный файл контента изменён. Удалите его вручную перед обновлением.');
      }
      const temp = target + '.' + randomUUID() + '.part';
      const changes = [];
      try {
        await downloadFile(file, temp);
        changes.push({ target, temp });
        if (previous && (previous.file !== name || folders[previous.kind] !== folders[project.kind])) {
          const previousFile = path.join(game, folders[previous.kind], previous.file);
          const previousInfo = await regularFile(previousFile);
          if (previousInfo && (previousInfo.size > FILE_LIMIT || await hashFile(previousFile) !== previous.sha256)) throw Error('Предыдущий файл контента изменён. Удалите его вручную перед обновлением.');
          if (previousInfo) changes.push({ target: previousFile, temp: null });
        }
        let enabled = false;
        if (project.kind === 'mod') {
          const modsFile = path.join(game, 'horizon-mods.txt');
          changes.push(await stageText(modsFile, updateMods(await readText(modsFile), id, true)));
          enabled = true;
        }
        const entry = { id, kind: project.kind, version: version.version, file: name, sha256: file.sha256, installedAt: new Date(now()).toISOString() };
        changes.push(await stageText(ledgerFile, JSON.stringify([...ledger.filter(entry => entry.id !== id), entry], null, 2) + '\n'));
        await commitChanges(changes);
        return { id, kind: project.kind, version: version.version, file: name, enabled };
      } finally {
        for (const staged of [temp, ...changes.map(change => change.temp)].filter(Boolean)) await fsp.rm(staged, { force: true });
      }
    });
  }

  async function removeHorizonContent(root, { id } = {}) {
    checkedId(id);
    return withRoot(root, async root => {
      const game = path.join(root, 'game');
      const ledgerFile = path.join(game, LEDGER_NAME);
      const ledger = parseLedger(await readText(ledgerFile));
      const entry = ledger.find(entry => entry.id === id);
      if (!entry) throw Error('Удалить можно только контент из списка установок лаунчера.');
      const target = path.join(game, folders[entry.kind], entry.file);
      const info = await regularFile(target);
      if (info && (info.size > FILE_LIMIT || await hashFile(target) !== entry.sha256)) throw Error('Файл контента изменён. Удалите его вручную, чтобы сохранить ваши изменения.');
      if (ledger.some(other => other.id !== id && folders[other.kind] === folders[entry.kind] && other.file.toLowerCase() === entry.file.toLowerCase())) {
        throw Error('Этот файл используется другим проектом Horizon.');
      }
      const changes = info ? [{ target, temp: null }] : [];
      try {
        if (entry.kind === 'mod') {
          const modsFile = path.join(game, 'horizon-mods.txt');
          const modsText = await readText(modsFile);
          if (modsText !== null) changes.push(await stageText(modsFile, updateMods(modsText, id, false)));
        }
        changes.push(await stageText(ledgerFile, JSON.stringify(ledger.filter(entry => entry.id !== id), null, 2) + '\n'));
        await commitChanges(changes);
        return { id, removed: Boolean(info) };
      } finally {
        for (const temp of changes.map(change => change.temp).filter(Boolean)) await fsp.rm(temp, { force: true });
      }
    });
  }

  return { loadHorizonRegistry, horizonContentStatus, installHorizonContent, removeHorizonContent };
}

const content = createHorizonContent();
module.exports = { ...content, createHorizonContent, normalizeRegistry, updateMods, REGISTRY_URL, GAME };
