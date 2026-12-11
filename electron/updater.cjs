'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, verify } = require('node:crypto');
const { spawn: defaultSpawn } = require('node:child_process');

const MAX_MANIFEST = 256 * 1024;
const MAX_NOTES = 64 * 1024;
const MAX_INSTALLER = 300 * 1024 * 1024;
const MAX_COMPONENT = 128 * 1024 * 1024;
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const SHA256 = /^[a-f0-9]{64}$/;
const COMPONENT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = canonicalize(value[key]);
    return result;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function parseVersion(input) {
  if (typeof input !== 'string') throw new Error('Версия обновления должна быть строкой.');
  const match = VERSION.exec(input);
  if (!match) throw new Error('Некорректная версия обновления: ' + input + '.');
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] || null };
}

function compareIdentifiers(left, right) {
  const a = left.split('.'), b = right.split('.');
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    if (index >= a.length) return -1;
    if (index >= b.length) return 1;
    const x = a[index], y = b[index];
    const xNumeric = /^\d+$/.test(x), yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const difference = Number(x) - Number(y);
      if (difference) return difference < 0 ? -1 : 1;
    } else if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return compareIdentifiers(a.prerelease, b.prerelease);
}

function httpsUrl(value, label) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error(label + ': некорректный адрес.'); }
  if (url.protocol !== 'https:') throw new Error(label + ': разрешён только HTTPS.');
  if (url.username || url.password) throw new Error(label + ': адрес не должен содержать логин или пароль.');
  if (url.port && url.port !== '443') throw new Error(label + ': нестандартный порт запрещён.');
  if (!url.hostname) throw new Error(label + ': адрес без домена.');
  return url.href;
}

function normalizeComponents(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Поле components должно быть объектом.');
  const result = {};
  for (const [name, item] of Object.entries(value)) {
    if (!COMPONENT_NAME.test(name)) throw new Error('Некорректное имя компонента обновления: ' + name + '.');
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Компонент ' + name + ' должен быть объектом.');
    if (typeof item.build !== 'string' || !item.build.trim() || item.build.length > 120) {
      throw new Error('Компонент ' + name + ': некорректная сборка.');
    }
    if (!Number.isSafeInteger(item.size) || item.size < 1 || item.size > MAX_COMPONENT) {
      throw new Error('Компонент ' + name + ': некорректный размер.');
    }
    if (typeof item.sha256 !== 'string' || !SHA256.test(item.sha256)) {
      throw new Error('Компонент ' + name + ': некорректный SHA-256.');
    }
    result[name] = {
      build: item.build.trim(),
      url: httpsUrl(item.url, 'Компонент ' + name),
      size: item.size,
      sha256: item.sha256,
    };
  }
  return Object.keys(result).length ? result : null;
}

function normalizeManifest(manifest, { channel = 'stable' } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Манифест обновления должен быть объектом.');
  if (manifest.format !== 1) throw new Error('Неизвестный формат манифеста обновления.');
  if (manifest.channel !== channel) throw new Error('Манифест относится к другому каналу обновлений.');
  parseVersion(manifest.version);
  if (typeof manifest.publishedAt !== 'string' || Number.isNaN(Date.parse(manifest.publishedAt))) {
    throw new Error('В манифесте указана некорректная дата публикации.');
  }
  if (manifest.notes !== undefined && (typeof manifest.notes !== 'string' || manifest.notes.length > MAX_NOTES)) {
    throw new Error('В манифесте слишком длинное описание обновления.');
  }
  const installer = manifest.installer;
  if (!installer || typeof installer !== 'object' || Array.isArray(installer)) throw new Error('В манифесте нет установщика.');
  if (!Number.isSafeInteger(installer.size) || installer.size < 1 || installer.size > MAX_INSTALLER) {
    throw new Error('В манифесте некорректный размер установщика.');
  }
  if (typeof installer.sha256 !== 'string' || !SHA256.test(installer.sha256)) {
    throw new Error('В манифесте некорректный SHA-256 установщика.');
  }
  return {
    format: 1,
    channel,
    version: manifest.version,
    publishedAt: new Date(manifest.publishedAt).toISOString(),
    notes: manifest.notes || '',
    installer: { url: httpsUrl(installer.url, 'Установщик'), size: installer.size, sha256: installer.sha256 },
    components: normalizeComponents(manifest.components),
  };
}

function validateManifest(raw, { publicKey, currentVersion, channel = 'stable' } = {}) {
  let manifest = raw;
  if (typeof raw === 'string') {
    try { manifest = JSON.parse(raw); }
    catch { throw new Error('Манифест обновления повреждён.'); }
  }
  const normalized = normalizeManifest(manifest, { channel });
  if (typeof manifest.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(manifest.signature)) {
    throw new Error('В манифесте нет подписи.');
  }
  if (typeof publicKey !== 'string' || !publicKey.trim()) throw new Error('Нет публичного ключа для проверки обновлений.');
  const signature = Buffer.from(manifest.signature, 'base64');
  if (signature.length !== 64) throw new Error('Подпись манифеста повреждена.');
  // Verify the received fields, since normalization can change the signed body.
  const { signature: _ignored, ...signed } = manifest;
  if (!verify(null, Buffer.from(canonicalJson(signed), 'utf8'), publicKey, signature)) {
    throw new Error('Подпись манифеста неверна.');
  }
  normalized.signature = manifest.signature;
  if (currentVersion !== undefined) {
    parseVersion(currentVersion);
    normalized.isNewer = compareVersions(normalized.version, currentVersion) > 0;
  }
  return normalized;
}

function cancel(response) {
  return Promise.resolve(response?.body?.cancel?.()).catch(() => {});
}

async function readLimited(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) {
      await cancel(response);
      throw new Error('Ответ сервера обновлений слишком большой.');
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function writeAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + Date.now() + '.part';
  try {
    await fsp.writeFile(temp, value, { flag: 'wx', mode: 0o600 });
    await fsp.rename(temp, file);
  } finally {
    await fsp.rm(temp, { force: true });
  }
}

function createLauncherUpdater(options = {}) {
  const manifestUrl = typeof options.manifestUrl === 'string' ? options.manifestUrl.trim() : '';
  const publicKey = typeof options.publicKey === 'string' ? options.publicKey : '';
  const currentVersion = options.currentVersion || '0.0.0';
  const channel = options.channel || 'stable';
  const packaged = Boolean(options.packaged);
  const platform = options.platform || process.platform;
  const userDataPath = options.userDataPath || '';
  const fetcher = options.fetch || ((...args) => fetch(...args));
  const spawn = options.spawn || defaultSpawn;
  const app = options.app || { quit() {} };
  const isBusy = options.isBusy || (() => false);
  const onEvent = options.onEvent || (() => {});
  const now = options.now || Date.now;
  const updatesDir = userDataPath ? path.join(userDataPath, 'updates') : '';
  const manifestFile = updatesDir ? path.join(updatesDir, 'manifest.json') : '';
  const stateFile = updatesDir ? path.join(updatesDir, 'state.json') : '';

  let manifest = null;
  let dismissedVersion = null;
  let checkedAt = null;
  let timer = null, interval = null;
  let lastEmit = 0;
  let checkRequest = null;

  const disabled = !manifestUrl || !publicKey;
  let status = disabled ? 'disabled' : platform !== 'win32' ? 'unsupported' : 'idle';
  let error = disabled
    ? !manifestUrl ? 'Обновления не настроены: укажите VITE_UPDATE_URL.' : 'Нет публичного ключа обновлений.'
    : platform !== 'win32' ? 'Автообновление сейчас только для Windows.' : null;
  let errorOperation = null;
  let percent = 0;

  function snapshot() {
    return {
      status,
      currentVersion,
      version: manifest?.version || null,
      channel,
      notes: manifest?.notes || '',
      publishedAt: manifest?.publishedAt || null,
      sizeBytes: manifest?.installer?.size || 0,
      percent,
      error,
      errorOperation,
      checkedAt,
      dismissedVersion,
      canInstall: status === 'ready' && packaged && platform === 'win32',
      manifestUrl,
    };
  }

  function emit(force = false) {
    const timestamp = Date.now();
    if (!force && timestamp - lastEmit < 100) return;
    lastEmit = timestamp;
    try { onEvent(snapshot()); } catch { /* A failing listener must not stop the updater. */ }
  }

  function setStatus(next, message = null, operation = null) {
    status = next;
    error = message;
    errorOperation = operation;
    emit(true);
  }

  function installerPath(version) {
    return path.join(updatesDir, version, 'Obsidian-Launcher-Setup.exe');
  }

  async function fileMatches(file, installer) {
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size !== installer.size) return false;
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
      return hash.digest('hex') === installer.sha256;
    } catch { return false; }
  }

  async function sizeMatches(file, installer) {
    try {
      const stat = await fsp.stat(file);
      return stat.isFile() && stat.size === installer.size;
    } catch { return false; }
  }

  function requestHeaders(accept) {
    return { 'User-Agent': 'Obsidian-Launcher/' + currentVersion, Accept: accept };
  }

  async function fetchFollowing(url, limit, init = {}) {
    let target = httpsUrl(url, 'Адрес обновления');
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await fetcher(target, {
        redirect: 'manual',
        signal: AbortSignal.timeout(init.timeout || 15000),
        headers: requestHeaders(init.accept || 'application/json'),
      });
      if (response.url) httpsUrl(response.url, 'Адрес обновления');
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await cancel(response);
        if (!location) throw new Error('Пустое перенаправление при проверке обновлений.');
        target = httpsUrl(new URL(location, target).href, 'Перенаправление обновления');
        continue;
      }
      if (!response.ok) {
        await cancel(response);
        throw new Error('Не удалось проверить обновления (HTTP ' + response.status + ').');
      }
      if (!response.body) throw new Error('Пустой ответ сервера обновлений.');
      return response;
    }
    throw new Error('Слишком много перенаправлений при проверке обновлений.');
  }

  async function check() {
    if (status === 'disabled' || status === 'unsupported') { emit(true); return snapshot(); }
    if (checkRequest) return checkRequest;
    checkRequest = (async () => {
      status = 'checking';
      error = null;
      errorOperation = null;
      emit(true);
      try {
        const response = await fetchFollowing(manifestUrl, MAX_MANIFEST);
        const body = await readLimited(response, MAX_MANIFEST);
        const next = validateManifest(body.toString('utf8'), { publicKey, currentVersion, channel });
        manifest = next;
        if (manifestFile) await writeAtomic(manifestFile, JSON.stringify(next, null, 2) + '\n');
        if (compareVersions(next.version, currentVersion) <= 0) {
          status = 'current';
          error = null;
          percent = 0;
        } else if (await sizeMatches(installerPath(next.version), next.installer)) {
          status = 'ready';
          error = null;
        } else {
          status = 'available';
          error = null;
          percent = 0;
        }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        errorOperation = 'check';
        if (manifest && compareVersions(manifest.version, currentVersion) > 0) {
          status = await sizeMatches(installerPath(manifest.version), manifest.installer) ? 'ready' : 'available';
          error = message;
        } else {
          status = 'error';
          error = message;
        }
      } finally {
        checkedAt = new Date(now()).toISOString();
        emit(true);
      }
      return snapshot();
    })().finally(() => { checkRequest = null; });
    return checkRequest;
  }

  async function download() {
    if (!manifest || compareVersions(manifest.version, currentVersion) <= 0) {
      setStatus(status, 'Нет доступного обновления.', 'download');
      throw new Error(error);
    }
    if (status === 'downloading') throw new Error('Обновление уже скачивается.');
    if (status === 'ready' && await fileMatches(installerPath(manifest.version), manifest.installer)) {
      setStatus('ready');
      return snapshot();
    }
    const target = installerPath(manifest.version);
    const part = target + '.part';
    status = 'downloading';
    error = null;
    errorOperation = null;
    percent = 0;
    emit(true);
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const response = await fetchFollowing(manifest.installer.url, manifest.installer.size, { accept: 'application/octet-stream', timeout: 30 * 60 * 1000 });
      const declared = Number(response.headers.get('content-length'));
      if (declared && declared !== manifest.installer.size) {
        await cancel(response);
        throw new Error('Размер установщика не совпадает с манифестом.');
      }
      const hash = createHash('sha256');
      let received = 0;
      await fsp.rm(part, { force: true });
      const stream = fs.createWriteStream(part, { flags: 'wx', mode: 0o600 });
      try {
        for await (const chunk of response.body) {
          const bytes = Buffer.from(chunk);
          received += bytes.length;
          if (received > manifest.installer.size) throw new Error('Установщик больше, чем указано в манифесте.');
          hash.update(bytes);
          if (!stream.write(bytes)) await new Promise((resolve, reject) => {
            stream.once('drain', resolve);
            stream.once('error', reject);
          });
          percent = Math.min(99, Math.floor(received / manifest.installer.size * 100));
          emit();
        }
        await new Promise((resolve, reject) => stream.end(error => error ? reject(error) : resolve()));
      } catch (failure) {
        stream.destroy();
        throw failure;
      }
      if (received !== manifest.installer.size || hash.digest('hex') !== manifest.installer.sha256) {
        throw new Error('Установщик повреждён: не совпал размер или SHA-256.');
      }
      await fsp.rm(target, { force: true });
      await fsp.rename(part, target);
      percent = 100;
      status = 'ready';
      error = null;
      errorOperation = null;
    } catch (failure) {
      status = 'error';
      error = failure instanceof Error ? failure.message : String(failure);
      errorOperation = 'download';
      percent = 0;
      await fsp.rm(part, { force: true }).catch(() => {});
    }
    emit(true);
    return snapshot();
  }

  async function install() {
    if (!manifest || status !== 'ready') {
      setStatus(status, 'Обновление ещё не скачано.', 'install');
      throw new Error(error);
    }
    if (!packaged || platform !== 'win32') {
      setStatus(status, 'Установка обновления доступна только в установленной версии для Windows.', 'install');
      throw new Error(error);
    }
    if (isBusy()) {
      setStatus(status, 'Закрой игру и дождись завершения операций.', 'install');
      throw new Error(error);
    }
    const target = installerPath(manifest.version);
    if (!await fileMatches(target, manifest.installer)) {
      status = 'error';
      error = 'Установщик повреждён. Скачайте обновление заново.';
      errorOperation = 'install';
      emit(true);
      throw new Error(error);
    }
    status = 'installing';
    error = null;
    errorOperation = null;
    emit(true);
    await new Promise((resolve, reject) => {
      const child = spawn(target, ['/S', '--updated'], { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
      child.once('spawn', () => { child.unref?.(); resolve(); });
      child.once('error', reject);
    }).catch(failure => {
      status = 'ready';
      error = 'Не удалось запустить установщик: ' + (failure instanceof Error ? failure.message : String(failure));
      errorOperation = 'install';
      emit(true);
      throw new Error(error);
    });
    app.quit();
    return snapshot();
  }

  async function dismiss(version) {
    if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('Некорректная версия обновления.');
    dismissedVersion = version;
    if (stateFile) await writeAtomic(stateFile, JSON.stringify({ dismissedVersion }, null, 2) + '\n');
    emit(true);
    return snapshot();
  }

  async function loadState() {
    if (!stateFile) return;
    try {
      const parsed = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
      if (typeof parsed?.dismissedVersion === 'string' && VERSION.test(parsed.dismissedVersion)) dismissedVersion = parsed.dismissedVersion;
    } catch { /* No saved state yet. */ }
  }

  async function cleanup() {
    if (!updatesDir) return;
    let entries = [];
    try { entries = await fsp.readdir(updatesDir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === manifest?.version) continue;
      await fsp.rm(path.join(updatesDir, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }

  function start() {
    if (!packaged || disabled || platform !== 'win32') return;
    void loadState().then(cleanup).catch(() => {});
    timer = setTimeout(() => { void check(); }, 5000);
    interval = setInterval(() => { void check(); }, 6 * 60 * 60 * 1000);
    timer.unref?.();
    interval.unref?.();
  }

  function stop() {
    if (timer) clearTimeout(timer);
    if (interval) clearInterval(interval);
    timer = interval = null;
  }

  function component(name) {
    if (typeof name !== 'string' || !manifest?.components) return null;
    return manifest.components[name] || null;
  }

  return { state: snapshot, check, download, install, dismiss, start, stop, component };
}

module.exports = { canonicalJson, compareVersions, parseVersion, normalizeManifest, validateManifest, createLauncherUpdater };
