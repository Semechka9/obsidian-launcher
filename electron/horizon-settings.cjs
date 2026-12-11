'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const fileNames = Object.freeze({ options: 'options.txt', graphics: 'horizon-graphics.txt', extras: 'horizon-extras.txt' });
const number = (min, max, value, integer = true) => ({ type: 'number', min, max, value, integer });
const choice = (choices, value) => ({ type: 'enum', choices, value });
const bool = value => ({ type: 'boolean', value });

// The supported keys are deliberately limited to Horizon 0.2.97.
const groups = {
  options: {
    renderDistance: number(2, 32, 12), simulationDistance: number(2, 32, 12),
    graphicsPreset: choice(['fast', 'fancy', 'fabulous'], 'fancy'),
    maxFps: number(10, 260, 260), enableVsync: bool(true), guiScale: number(0, 4, 0),
    fullscreen: bool(false), gamma: number(0, 1, 0.5, false), particles: number(0, 2, 0),
    renderClouds: choice(['true', 'false', 'fast'], 'true'),
    entityDistanceScaling: number(0.5, 1.5, 1, false), entityShadows: bool(true),
    biomeBlendRadius: number(0, 7, 2), mipmapLevels: number(0, 4, 4),
    cutoutLeaves: bool(true), improvedTransparency: bool(false), ao: bool(true),
    weatherRadius: choice([3, 5, 10], 10),
  },
  graphics: {
    preset: choice(['full_performance', 'performance', 'balanced', 'quality', 'ultra', 'custom'], 'custom'),
    lodDistance: { ...number(64, 4194304, 0), zero: true }, farDetail: choice(['full', 'reduced'], 'full'),
    resolutionScale: number(50, 100, 100), fxaa: bool(false), hdr: bool(false),
    graphicsApi: choice(['auto', 'vulkan', 'dx12', 'opengl'], 'auto'),
    presentMode: choice(['auto', 'fifo', 'mailbox', 'immediate'], 'auto'),
    framePacing: choice(['efficient', 'precise'], 'efficient'), workers: number(0, 64, 0),
    overlay: choice(['off', 'fps', 'graph'], 'off'), caveCulling: bool(true), entityCulling: bool(false),
    sky: bool(true), fog: bool(true), weather: bool(true), animatedTextures: bool(true), batteryMode: bool(false),
  },
  extras: { fullbright: bool(false), dynamicLights: bool(false) },
};
const schema = Object.fromEntries(Object.entries(groups).flatMap(([file, fields]) =>
  Object.entries(fields).map(([key, rule]) => [key, { ...rule, file }])));
const defaults = Object.fromEntries(Object.entries(schema).map(([key, rule]) => [key, rule.value]));
const displayKeys = new Set(['maxFps', 'enableVsync', 'guiScale', 'fullscreen']);
const pending = new Map();

function fieldError(field, detail) {
  const error = new Error(field + ': ' + detail);
  error.field = field;
  return error;
}

function validate(field, value) {
  const rule = schema[field];
  if (!rule || !Object.hasOwn(schema, field)) throw fieldError(field, 'неизвестная настройка Horizon.');
  if (rule.type === 'boolean') {
    if (typeof value !== 'boolean') throw fieldError(field, 'ожидается true или false.');
  } else if (rule.type === 'enum') {
    if (!rule.choices.includes(value)) throw fieldError(field, 'допустимые значения: ' + rule.choices.join(', ') + '.');
  } else if (typeof value !== 'number' || !Number.isFinite(value) || (rule.integer && !Number.isInteger(value)) ||
      !(rule.zero && value === 0) && (value < rule.min || value > rule.max)) {
    throw fieldError(field, 'ожидается ' + (rule.integer ? 'целое ' : '') + 'число ' +
      (rule.zero ? '0 или ' : '') + rule.min + '–' + rule.max + '.');
  }
  return value;
}

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(patch))) {
    throw fieldError('patch', 'ожидается объект настроек.');
  }
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(patch)) {
    if (typeof key !== 'string') throw fieldError('patch', 'допустимы только известные имена настроек.');
    result[key] = validate(key, patch[key]);
  }
  if (result.preset && result.preset !== 'custom' && Object.keys(result).length !== 1) {
    throw fieldError('preset', 'выбирайте пресет отдельно от ручных настроек. Игра применит его после запуска.');
  }
  return result;
}

function settingsPaths(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || /[\x00-\x1f]/.test(root) ||
      root.split(/[\\/]/).includes('..')) throw new Error('Недопустимая папка Horizon.');
  root = path.resolve(root);
  const game = path.join(root, 'game');
  return { root, game, ...Object.fromEntries(Object.entries(fileNames).map(([key, name]) => [key, path.join(game, name)])) };
}

// Inspect only the fixed path and its ancestors; never enumerate the game tree.
async function inspect(file, missing = false) {
  const absolute = path.resolve(file), volume = path.parse(absolute).root;
  let current = volume, info = await fsp.lstat(volume);
  const parts = absolute.slice(volume.length).split(path.sep).filter(Boolean);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try { info = await fsp.lstat(current); }
    catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
    if (info.isSymbolicLink()) throw new Error('Ссылки и junction в папках настроек Horizon запрещены.');
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error('Недопустимая папка настроек Horizon.');
  }
  return info;
}

async function regularFile(file) {
  const info = await inspect(file, true);
  if (info && !info.isFile()) throw new Error('Ожидался обычный файл настроек Horizon: ' + path.basename(file));
  return info;
}

async function readFile(file) {
  const info = await regularFile(file);
  if (!info) return { bytes: null, path: file, exists: false, sizeBytes: 0 };
  if (info.size > MAX_FILE_BYTES) throw new Error('Слишком большой файл настроек Horizon: ' + path.basename(file));
  const bytes = await fsp.readFile(file);
  if (bytes.length > MAX_FILE_BYTES) throw new Error('Слишком большой файл настроек Horizon: ' + path.basename(file));
  return { bytes, path: file, exists: true, sizeBytes: bytes.length };
}

function lines(bytes) {
  const result = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] !== 10 && bytes[index] !== 13) continue;
    let end = index + 1;
    if (bytes[index] === 13 && bytes[index + 1] === 10) end++;
    result.push({ body: bytes.subarray(start, index), ending: bytes.subarray(index, end) });
    index = end - 1;
    start = end;
  }
  if (start < bytes.length) result.push({ body: bytes.subarray(start), ending: Buffer.alloc(0) });
  return result;
}

function entry(line, index) {
  const offset = index === 0 && line.body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0;
  const colon = line.body.indexOf(58, offset);
  if (colon < 0) return null;
  const key = line.body.subarray(offset, colon).toString('utf8').trim();
  if (!Object.hasOwn(schema, key)) return null;
  return { key, colon, text: line.body.subarray(colon + 1).toString('utf8').trim() };
}

function parseValue(key, text) {
  const rule = schema[key];
  let value = text;
  // Minecraft's options format quotes string enums; Horizon's own files do not.
  if (rule.file === 'options' && rule.type === 'enum' && typeof rule.choices[0] === 'string' && text.startsWith('"')) {
    try { value = JSON.parse(text); } catch { throw fieldError(key, 'некорректная строка в options.txt.'); }
  }
  if (rule.type === 'boolean') value = text === 'true' ? true : text === 'false' ? false : text;
  if (rule.type === 'number' || rule.type === 'enum' && typeof rule.choices[0] === 'number') {
    value = text === '' ? NaN : Number(text);
  }
  return validate(key, value);
}

function serialize(key, value) {
  return key === 'graphicsPreset' || key === 'renderClouds' ? JSON.stringify(value) : String(value);
}

function readValues(records) {
  const values = { ...defaults };
  for (const [group, record] of Object.entries(records)) {
    if (!record.bytes) continue;
    lines(record.bytes).forEach((line, index) => {
      const item = entry(line, index);
      if (item && schema[item.key].file === group) values[item.key] = parseValue(item.key, item.text);
    });
  }
  return values;
}

function patchBytes(bytes, group, patch) {
  const rows = lines(bytes || Buffer.alloc(0)), found = new Set();
  const newline = rows.find(row => row.ending.length)?.ending || Buffer.from('\n');
  const chunks = rows.map((line, index) => {
    const item = entry(line, index);
    if (!item || schema[item.key].file !== group || !Object.hasOwn(patch, item.key)) {
      return Buffer.concat([line.body, line.ending]);
    }
    found.add(item.key);
    if (parseValue(item.key, item.text) === patch[item.key]) return Buffer.concat([line.body, line.ending]);
    const tail = line.body.subarray(item.colon + 1);
    let left = 0, right = tail.length;
    while (left < right && (tail[left] === 32 || tail[left] === 9)) left++;
    while (right > left && (tail[right - 1] === 32 || tail[right - 1] === 9)) right--;
    return Buffer.concat([line.body.subarray(0, item.colon + 1), tail.subarray(0, left),
      Buffer.from(serialize(item.key, patch[item.key])), tail.subarray(right), line.ending]);
  });
  const additions = Object.keys(patch).filter(key => schema[key].file === group && !found.has(key));
  if (additions.length && chunks.length && !rows.at(-1).ending.length) chunks.push(newline);
  for (const key of additions) chunks.push(Buffer.from(key + ':' + serialize(key, patch[key])), newline);
  return Buffer.concat(chunks);
}

function presentKeys(records) {
  const present = new Set();
  for (const [group, record] of Object.entries(records)) {
    if (!record.bytes) continue;
    lines(record.bytes).forEach((line, index) => {
      const item = entry(line, index);
      if (item && schema[item.key].file === group) present.add(item.key);
    });
  }
  return present;
}

async function atomicWrite(file, bytes, previous) {
  // Every destination is chosen internally from fileNames, inside the checked game directory.
  const parent = path.dirname(file), backup = file + '.obsidian-bak';
  const temp = path.join(parent, '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  if (!(await inspect(parent))?.isDirectory()) throw new Error('Папка game отсутствует.');
  await regularFile(file);
  if (previous !== null) {
    const existingBackup = await regularFile(backup);
    if (!existingBackup) {
      try { await fsp.writeFile(backup, previous, { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; await regularFile(backup); }
    }
  }
  try {
    await fsp.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    await inspect(parent);
    await regularFile(file);
    await fsp.rename(temp, file);
  } finally {
    if (await regularFile(temp)) await fsp.unlink(temp);
  }
}

async function load(paths, createGraphics) {
  const rootInfo = await inspect(paths.root, true), gameInfo = await inspect(paths.game, true);
  if (rootInfo && !rootInfo.isDirectory() || gameInfo && !gameInfo.isDirectory()) throw new Error('Недопустимая папка Horizon.');
  const receiptRecord = await readFile(path.join(paths.root, '.obsidian-horizon.json'));
  let receipt = null;
  if (receiptRecord.bytes) {
    try { receipt = JSON.parse(receiptRecord.bytes.toString('utf8')); }
    catch { throw new Error('Не удалось прочитать .obsidian-horizon.json.'); }
  }
  const exe = await regularFile(path.join(paths.root, 'horizon-client.exe'));
  const records = Object.fromEntries(await Promise.all(Object.keys(fileNames).map(async key => [key, await readFile(paths[key])])));
  let created = false;
  if (createGraphics && gameInfo?.isDirectory() && !records.graphics.exists) {
    const bytes = patchBytes(null, 'graphics', defaults);
    await atomicWrite(paths.graphics, bytes, null);
    records.graphics = { bytes, path: paths.graphics, exists: true, sizeBytes: bytes.length };
    created = true;
  }
  const state = {
    installed: Boolean(exe && receiptRecord.exists), ready: Boolean(gameInfo?.isDirectory() && records.options.exists),
    build: typeof receipt?.build === 'string' ? receipt.build : null,
    minecraft: typeof receipt?.minecraft === 'string' ? receipt.minecraft : null,
    values: readValues(records),
    files: Object.fromEntries(Object.entries(records).map(([key, { bytes, ...record }]) => [key, record])), paths,
  };
  return { state, records, created };
}

function serial(root, operation) {
  const previous = pending.get(root) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  pending.set(root, next);
  void next.finally(() => { if (pending.get(root) === next) pending.delete(root); }).catch(() => {});
  return next;
}

async function readHorizonSettings(root) {
  const paths = settingsPaths(root);
  return serial(paths.root, async () => (await load(paths, true)).state);
}

async function writeHorizonSettings(root, patch) {
  const paths = settingsPaths(root), validated = validatePatch(patch);
  return serial(paths.root, async () => {
    const { state, records } = await load(paths, false);
    if (!state.ready) throw new Error('options.txt отсутствует. Один раз запусти Horizon, затем закрой игру и открой настройки снова.');
    const present = presentKeys(records);
    const effective = Object.fromEntries(Object.entries(validated).filter(([key, value]) => value !== state.values[key] ||
      !present.has(key)));
    if (Object.keys(effective).some(key => key !== 'preset' && !displayKeys.has(key))) effective.preset = 'custom';
    let changed = false;
    for (const group of Object.keys(fileNames)) {
      const record = records[group];
      let bytes = patchBytes(record.bytes, group, effective);
      if (group === 'graphics' && !record.exists) bytes = patchBytes(patchBytes(null, group, defaults), group, effective);
      if (record.bytes ? record.bytes.equals(bytes) : bytes.length === 0) continue;
      await atomicWrite(paths[group], bytes, record.bytes);
      records[group] = { bytes, path: paths[group], exists: true, sizeBytes: bytes.length };
      changed = true;
    }
    return { values: readValues(records), changed };
  });
}

module.exports = { readHorizonSettings, writeHorizonSettings };
