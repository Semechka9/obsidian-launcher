'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { finished } = require('node:stream/promises');
const { once } = require('node:events');
const childProcess = require('node:child_process');
const AdmZip = require('adm-zip');

const RECEIPT = '.obsidian-native.json';
const MAX_ENTRIES = 5000, MAX_TOTAL = 512 * 1024 * 1024, MAX_FILE = 256 * 1024 * 1024;
const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const helper = /^(crashpad_handler|updater|update|uninstall|setup|vc_redist|dxsetup|elevate|notification_helper)(?:[._-].*)?$/i;

function validClientId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && !/[. ]$/.test(id) && !reserved.test(id);
}

function partsOf(relative) {
  if (typeof relative !== 'string' || !relative || /[\x00-\x1f<>:"|?*]/.test(relative) || /^[\\/]/.test(relative)) {
    throw new Error('Недопустимый путь клиента.');
  }
  const parts = relative.replaceAll('\\', '/').replace(/\/$/, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || reserved.test(part))) {
    throw new Error('Недопустимый путь клиента.');
  }
  return parts;
}

function targetPath(dir, relative) {
  const target = path.resolve(dir, ...partsOf(relative));
  if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('Путь выходит за пределы папки клиента.');
  return target;
}

// Check every existing component, not just the final file (also catches Windows junctions).
async function noLinks(target) {
  const absolute = path.resolve(target), base = path.parse(absolute).root;
  let current = base;
  for (const part of absolute.slice(base.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const info = await fsp.lstat(current);
    if (info.isSymbolicLink()) throw new Error('Символические ссылки в путях клиента запрещены.');
  }
  return fsp.lstat(absolute);
}

async function checkedRoot(root) {
  if (!(await noLinks(root)).isDirectory()) throw new Error('Папка клиентов недоступна.');
  return path.resolve(root);
}

async function nativeClientDirectory(clientsRoot, id) {
  if (!validClientId(id)) throw new Error('Некорректный идентификатор клиента.');
  const root = await checkedRoot(clientsRoot), dir = path.resolve(root, id);
  if (path.dirname(dir) !== root || !(await noLinks(dir)).isDirectory()) throw new Error('Недопустимая папка клиента.');
  return dir;
}

async function readReceipt(root, id) {
  const dir = await nativeClientDirectory(root, id);
  const receiptPath = targetPath(dir, RECEIPT);
  const stat = await noLinks(receiptPath);
  if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('Некорректная запись клиента.');
  const data = JSON.parse(await fsp.readFile(receiptPath, 'utf8'));
  const args = data.args === undefined ? [] : data.args;
  if (data.format !== 1 || data.id !== id || typeof data.name !== 'string' || !data.name || data.name.length > 80 ||
      /[\x00-\x1f\x7f-\x9f]/.test(data.name) || typeof data.importedAt !== 'string' || !Number.isFinite(Date.parse(data.importedAt)) ||
      !Number.isSafeInteger(data.sizeBytes) || data.sizeBytes < 0 || !Array.isArray(args) || args.length > 32 ||
      args.some(arg => typeof arg !== 'string' || arg.length > 1024 || arg.includes('\0'))) throw new Error('Некорректная запись клиента.');
  const exe = targetPath(dir, data.executable);
  if (path.extname(exe).toLowerCase() !== '.exe' || !(await noLinks(exe)).isFile()) throw new Error('Исполняемый файл клиента недоступен.');
  return { dir, exe, client: { id, name: data.name, executable: data.executable, args, importedAt: data.importedAt, sizeBytes: data.sizeBytes } };
}

async function listNativeClients(clientsRoot) {
  const root = await checkedRoot(clientsRoot), clients = [];
  const entries = await fsp.readdir(root);
  const counts = new Map();
  for (const name of entries) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) || 0) + 1);
  for (const id of entries) {
    if (!validClientId(id) || counts.get(id.toLowerCase()) !== 1) continue;
    try { clients.push((await readReceipt(root, id)).client); } catch { /* A broken client must not hide the others. */ }
  }
  return clients.sort((a, b) => a.name.localeCompare(b.name));
}

async function importNativeClient(clientsRoot, sourcePath) {
  const root = await checkedRoot(clientsRoot);
  const temp = path.join(root, '.import-' + randomUUID());
  await fsp.mkdir(temp);
  try {
    const source = path.resolve(sourcePath), info = await noLinks(source);
    if (info.isDirectory() && (root === source || root.startsWith(source + path.sep))) {
      throw new Error('Нельзя импортировать папку, содержащую библиотеку клиентов.');
    }
    const files = [], seen = new Map();
    let total = 0, count = 0;
    function register(relative, directory, size) {
      const parts = partsOf(relative), key = parts.join('/').toLowerCase();
      if (++count > MAX_ENTRIES || size > MAX_FILE || !Number.isSafeInteger(size) || size < 0 || (total += size) > MAX_TOTAL) {
        throw new Error('Клиент превышает лимиты: 5000 записей, 512 МБ всего, 256 МБ на файл.');
      }
      if (seen.has(key)) throw new Error('Повторяющиеся имена файлов клиента.');
      for (let i = 1; i < parts.length; i++) {
        if (seen.get(parts.slice(0, i).join('/').toLowerCase()) === false) throw new Error('Конфликт путей клиента.');
      }
      if (!directory && [...seen.keys()].some(name => name.startsWith(key + '/'))) throw new Error('Конфликт путей клиента.');
      if (!directory && /\.(bat|cmd|ps1)$/i.test(relative)) throw new Error('Скрипты .bat, .cmd и .ps1 запрещены.');
      seen.set(key, directory);
      return parts.join('/');
    }
    let rootName = path.basename(source, path.extname(source));
    if (info.isDirectory()) {
      rootName = path.basename(source);
      async function walk(dir, prefix = '') {
        for (const entry of await fsp.readdir(dir)) {
          const file = path.join(dir, entry), stat = await noLinks(file);
          if (!stat.isDirectory() && !stat.isFile()) throw new Error('Недопустимый тип файла клиента.');
          const relative = register(prefix + entry, stat.isDirectory(), stat.isDirectory() ? 0 : stat.size);
          if (stat.isDirectory()) await walk(file, relative + '/');
          else files.push({ relative, size: stat.size, source: file });
        }
      }
      await walk(source);
    } else if (info.isFile() && path.extname(source).toLowerCase() === '.exe') {
      files.push({ relative: register(path.basename(source), false, info.size), size: info.size, source });
    } else if (info.isFile() && path.extname(source).toLowerCase() === '.zip') {
      const entries = new AdmZip(source).getEntries();
      if (entries.length > MAX_ENTRIES) throw new Error('В ZIP больше 5000 записей.');
      const records = entries.map(entry => {
        if ((entry.header.flags & 1) || ((entry.attr >>> 16 & 0o170000) === 0o120000)) throw new Error('Зашифрованные файлы и ссылки ZIP запрещены.');
        return { entry, relative: register(entry.entryName, entry.isDirectory, entry.isDirectory ? 0 : entry.header.size) };
      });
      const first = records[0]?.relative.split('/')[0];
      const common = first && records.every(row => row.relative.startsWith(first + '/') || (row.entry.isDirectory && row.relative === first));
      if (common) rootName = first;
      for (const row of records) {
        if (row.entry.isDirectory) continue;
        files.push({ relative: common ? row.relative.slice(first.length + 1) : row.relative, size: row.entry.header.size, entry: row.entry });
      }
    } else throw new Error('Выберите .exe, .zip или папку клиента.');

    const candidates = files.filter(file => file.relative.split('/').length <= 4 && /\.exe$/i.test(file.relative) &&
      !helper.test(path.posix.basename(file.relative).slice(0, -4)));
    let choices = candidates;
    if (choices.length > 1) {
      choices = candidates.filter(file => {
        const name = path.posix.basename(file.relative).slice(0, -4).toLowerCase();
        return name === rootName.toLowerCase() || /client|launcher|game|minecraft/.test(name);
      });
    }
    if (choices.length !== 1) throw new Error(candidates.length ?
      'Найдено несколько exe: ' + candidates.map(file => file.relative).join(', ') + '. Оставьте один исполняемый файл клиента.' : 'В клиенте не найден подходящий .exe (глубина до 3 папок).');
    const executable = choices[0].relative;
    const name = path.posix.basename(executable).slice(0, -4).replace(/[\x00-\x1f\x7f-\x9f]/g, '').slice(0, 80);
    const id = path.posix.basename(executable).slice(0, -4).toLowerCase();
    if (!validClientId(id)) throw new Error('Имя exe не подходит для идентификатора клиента.');
    async function checkCollision() {
      if ((await fsp.readdir(root)).some(entry => entry.toLowerCase() === id)) throw new Error('Клиент с таким идентификатором уже импортирован.');
    }
    await checkCollision();
    let sizeBytes = 0;
    for (const file of files) {
      if (file.relative.toLowerCase() === RECEIPT) throw new Error('В клиенте уже есть служебная запись импорта.');
      const target = targetPath(temp, file.relative);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await noLinks(path.dirname(target));
      if (file.entry) {
        const buffer = file.entry.getData();
        if (buffer.length !== file.size || buffer.length > MAX_FILE) throw new Error('Размер файла ZIP не совпадает с заголовком.');
        await fsp.writeFile(target, buffer, { flag: 'wx', mode: 0o600 });
      } else {
        await noLinks(file.source);
        await fsp.copyFile(file.source, target, fs.constants.COPYFILE_EXCL);
      }
      const written = (await noLinks(target)).size;
      if (written > MAX_FILE || (sizeBytes += written) > MAX_TOTAL) throw new Error('Превышен размер клиента.');
    }
    const client = { id, name, executable, args: [], importedAt: new Date().toISOString(), sizeBytes };
    await fsp.writeFile(targetPath(temp, RECEIPT), JSON.stringify({ format: 1, ...client }, null, 2), { flag: 'wx', mode: 0o600 });
    await checkCollision();
    await fsp.rename(temp, targetPath(root, id));
    return client;
  } finally {
    await fsp.rm(temp, { recursive: true, force: true });
  }
}

async function launchNativeClient(clientsRoot, id, { onExit } = {}) {
  const { dir, exe, client } = await readReceipt(clientsRoot, id);
  const logs = targetPath(dir, 'logs');
  try { await fsp.mkdir(logs); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!(await noLinks(logs)).isDirectory()) throw new Error('Недопустимая папка логов.');
  const logPath = targetPath(dir, 'logs/native-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex') + '.log');
  const stream = fs.createWriteStream(logPath, { flags: 'wx', mode: 0o600 });
  await new Promise((resolve, reject) => { stream.once('open', resolve); stream.once('error', reject); });
  const flushed = finished(stream).catch(() => {});
  let child;
  try { child = childProcess.spawn(exe, client.args, { cwd: path.dirname(exe), windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { stream.end(); await flushed; throw error; }
  const copy = async source => {
    try {
      for await (const chunk of source) {
        if (!stream.destroyed && !stream.write(chunk)) await once(stream, 'drain').catch(() => {});
      }
    }
    catch { source.resume(); }
  };
  const copied = Promise.all([copy(child.stdout), copy(child.stderr)]);
  let started = false;
  child.once('close', async (code, signal) => {
    await copied;
    stream.end();
    await flushed;
    if (started) onExit?.({ code, signal, logPath });
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', () => { started = true; resolve(); });
    child.once('error', reject);
  });
  return { pid: child.pid, logPath };
}

module.exports = { validClientId, listNativeClients, importNativeClient, launchNativeClient, nativeClientDirectory };
