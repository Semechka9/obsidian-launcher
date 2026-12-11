'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { guid } = require('./state.cjs');
const { scopedDirectory, validId } = require('./library.cjs');
const images = require('./profile-images.cjs');

function validateNickname(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(name)) {
    throw new Error('Ник должен содержать от 3 до 16 латинских букв, цифр или подчёркиваний.');
  }
  return name;
}

function validateModel(model) {
  if (model !== 'classic' && model !== 'slim') throw new Error('Выберите классическую или тонкую модель скина.');
  return model;
}

function mergeCslConfig(config = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      (config.loadlist !== undefined && !Array.isArray(config.loadlist))) {
    throw new Error('Конфигурация CustomSkinLoader повреждена. Исправьте её перед применением скина.');
  }
  const loadlist = config.loadlist || [];
  const local = loadlist.find(item => item && typeof item === 'object' && item.name === 'LocalSkin') || {};
  // A local entry must precede Mojang/other providers to override an existing remote skin.
  return { ...config, loadlist: [
    { ...local, name: 'LocalSkin', type: 'Legacy', skin: 'LocalSkin/skins/{USERNAME}.png', model: 'auto' },
    ...loadlist.filter(item => !item || item.name !== 'LocalSkin'),
  ] };
}

async function statMaybe(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function regularFile(file) {
  const stat = await statMaybe(file);
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('Ожидался обычный файл профиля без ссылок.');
  return stat;
}

async function readFile(file, limit) {
  const info = await regularFile(file);
  if (!info) return null;
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || stat.size > limit) {
      throw new Error('Файл слишком большой или изменился. Выберите его ещё раз.');
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) throw new Error('Файл изменился при чтении. Выберите его ещё раз.');
      offset += result.bytesRead;
    }
    return bytes;
  } finally { await handle.close(); }
}

async function atomicWrite(file, bytes) {
  await regularFile(file);
  const temporary = path.join(path.dirname(file), '.profile-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

async function removeOwnedSkin(file, expected, currentFile) {
  if (!expected) return;
  const previous = await regularFile(file);
  if (!previous || previous.size !== expected.length) return;
  if (currentFile) {
    const current = await regularFile(currentFile);
    // A case-only rename refers to one file on Windows but two on Linux.
    if (current && previous.ino === current.ino && previous.dev === current.dev) return;
  }
  const bytes = await readFile(file, 1024 * 1024);
  if (bytes?.equals(expected)) await fs.rm(file, { force: true });
}

async function hasCustomSkinLoader(mods, cache) {
  const jars = (await fs.readdir(mods, { withFileTypes: true })).filter(mod =>
    mod.isFile() && !mod.isSymbolicLink() && /\.jar$/i.test(mod.name));
  if (jars.some(mod => /^customskinloader/i.test(mod.name))) return true;
  // Users can rename an imported JAR. Inspect only its ZIP directory, without
  // extracting files or executing mod code; cache unchanged files between launches.
  for (const mod of jars) {
    const file = path.join(mods, mod.name);
    try {
      const stat = await regularFile(file);
      if (!stat || stat.size > 64 * 1024 * 1024) continue;
      const key = stat.size + ':' + stat.mtimeMs;
      let found = cache.get(file);
      if (!found || found.key !== key) {
        const AdmZip = require('adm-zip');
        const archive = new AdmZip(await readFile(file, 64 * 1024 * 1024));
        found = { key, installed: !!archive.getEntry('customskinloader/CustomSkinLoader.class') };
        cache.set(file, found);
      }
      if (found.installed) return true;
    } catch { /* Unrelated or invalid JARs do not establish that CSL is installed. */ }
  }
  return false;
}

// CSL's automatic model follows alpha.
// Only the derived CSL copy is adjusted; the user's original skin.png remains byte-for-byte intact.
function cslSkin(bytes, model) {
  const prepared = images.prepareSkin(bytes);
  const { pixels } = images.decodePng(prepared.bytes);
  const alpha = model === 'slim' ? 0 : 255;
  let changed = false;
  for (const [x, y, height] of [[50, 16, 4], [54, 20, 12], [42, 48, 4], [46, 52, 12]]) {
    for (let row = y; row < y + height; row++) for (let column = x; column < x + 2; column++) {
      const index = (row * 64 + column) * 4 + 3;
      if (pixels[index] === alpha) continue;
      pixels[index] = alpha;
      changed = true;
    }
  }
  return changed ? images.encodePng(64, 64, pixels) : prepared.bytes;
}

class ProfileManager {
  constructor({ userDir, store, accounts, nativeImage, getInstallDir }) {
    Object.assign(this, { userDir, store, accounts, nativeImage, getInstallDir });
    this.cache = new Map();
    this.modCache = new Map();
  }

  records() {
    const profiles = this.store.read().account?.profiles;
    return profiles && typeof profiles === 'object' && !Array.isArray(profiles) ? profiles : {};
  }

  async directory(uuid) {
    if (!guid.test(uuid)) throw new Error('Некорректный идентификатор профиля.');
    return scopedDirectory(this.userDir, ['profiles', uuid], true);
  }

  async initialize() {
    for (const [uuid, record] of Object.entries(this.records())) {
      if (!guid.test(uuid) || !record || typeof record !== 'object') continue;
      let dir;
      try { dir = await scopedDirectory(this.userDir, ['profiles', uuid]); }
      catch { continue; }
      if (!dir) continue;
      const cached = {};
      try {
        if (record.avatar === 'avatar.png') {
          const avatar = await readFile(path.join(dir, 'avatar.png'), 48 * 1024);
          if (avatar) {
            const image = images.decodePng(avatar);
            if (image.width === 128 && image.height === 128 && 22 + Math.ceil(avatar.length / 3) * 4 <= 65536) cached.avatar = avatar;
          }
        }
      } catch { /* A corrupt avatar must not hide an otherwise valid skin. */ }
      try {
        if (record.skin && ['classic', 'slim'].includes(record.skin.model)) {
          const skin = await readFile(path.join(dir, 'skin.png'), 1024 * 1024);
          if (skin && createHash('sha1').update(skin).digest('hex') === record.skin.sha1) cached.skin = images.prepareSkin(skin);
        }
      } catch { /* Missing/corrupt local skins use the existing mc-heads fallback. */ }
      this.cache.set(uuid, cached);
    }
  }

  public(profile) {
    const cached = this.cache.get(profile.uuid);
    const record = this.records()[profile.uuid];
    return { ...profile,
      ...(cached?.avatar && record?.avatar === 'avatar.png' && {
        avatarUrl: 'data:image/png;base64,' + cached.avatar.toString('base64'), customAvatar: true,
      }),
      ...(cached?.skin && record?.skin && {
        skinUrl: 'data:image/png;base64,' + cached.skin.bytes.toString('base64'), customSkin: true,
        skinModel: record.skin.model, skinUpdatedAt: record.skin.updatedAt,
      }),
    };
  }

  snapshot() {
    const profile = this.accounts.public();
    return { profile, revision: this.accounts.revision };
  }

  check(snapshot) {
    if (snapshot.revision !== this.accounts.revision || snapshot.profile.uuid !== this.accounts.public().uuid) {
      throw new Error('Профиль изменился. Повторите действие.');
    }
  }

  async save(snapshot, kind, bytes, metadata) {
    this.check(snapshot);
    const { uuid } = snapshot.profile;
    const file = path.join(await this.directory(uuid), kind + '.png');
    const before = await readFile(file, kind === 'skin' ? 1024 * 1024 : 48 * 1024);
    this.check(snapshot);
    if (bytes) await atomicWrite(file, bytes);
    try {
      await this.store.update(state => {
        this.check(snapshot);
        const profiles = { ...this.records() };
        const record = { ...profiles[uuid] };
        if (metadata) record[kind] = metadata;
        else delete record[kind];
        profiles[uuid] = record;
        return { ...state, account: { ...state.account, profiles } };
      });
    } catch (error) {
      if (bytes) {
        if (before) await atomicWrite(file, before);
        else await fs.rm(file, { force: true });
      }
      throw error;
    }
    const cached = { ...this.cache.get(uuid) };
    if (bytes) cached[kind] = kind === 'skin' ? images.prepareSkin(bytes) : bytes;
    else delete cached[kind];
    this.cache.set(uuid, cached);
    if (!bytes) await fs.rm(file, { force: true });
  }

  async chooseAvatar(dialog, parent) {
    const snapshot = this.snapshot();
    const result = await dialog.showOpenDialog(parent, {
      title: 'Аватар профиля', properties: ['openFile'],
      filters: [{ name: 'PNG, JPEG, WebP — до 5 МБ', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    this.check(snapshot);
    if (result.canceled || !result.filePaths[0]) return this.accounts.public();
    const bytes = await readFile(result.filePaths[0], 5 * 1024 * 1024);
    await this.save(snapshot, 'avatar', await images.prepareAvatar(bytes, this.nativeImage), 'avatar.png');
    return this.accounts.public();
  }

  async resetAvatar() {
    await this.save(this.snapshot(), 'avatar', null, null);
    return this.accounts.public();
  }

  async applySkin(snapshot, original, model) {
    validateModel(model);
    images.prepareSkin(original);
    const previous = this.records()[snapshot.profile.uuid]?.skin;
    await this.save(snapshot, 'skin', original, {
      model, sha1: createHash('sha1').update(original).digest('hex'),
      updatedAt: Math.max(Date.now(), (Number(previous?.updatedAt) || 0) + 1),
    });
    if (snapshot.profile.type === 'offline') await this.syncOffline(snapshot.profile);
    return this.accounts.public();
  }

  async chooseSkin(dialog, parent) {
    const snapshot = this.snapshot();
    const result = await dialog.showOpenDialog(parent, {
      title: 'Скин Minecraft', properties: ['openFile'], filters: [{ name: 'PNG-скин — до 1 МБ', extensions: ['png'] }],
    });
    this.check(snapshot);
    if (result.canceled || !result.filePaths[0]) return this.accounts.public();
    const original = await readFile(result.filePaths[0], 1024 * 1024);
    return this.applySkin(snapshot, original, images.prepareSkin(original).model);
  }

  async setSkinModel(model) {
    validateModel(model);
    const snapshot = this.snapshot();
    const original = this.cache.get(snapshot.profile.uuid)?.skin?.original;
    if (!original) throw new Error('Сначала загрузите скин.');
    if (this.records()[snapshot.profile.uuid]?.skin?.model === model) return this.accounts.public();
    return this.applySkin(snapshot, original, model);
  }

  async resetSkin() {
    const snapshot = this.snapshot();
    const cached = this.cache.get(snapshot.profile.uuid)?.skin;
    const record = this.records()[snapshot.profile.uuid]?.skin;
    const removedSkin = cached && record ? cslSkin(cached.original, record.model) : null;
    if (snapshot.profile.type === 'offline') await this.syncOffline(snapshot.profile, { removedSkin });
    await this.save(snapshot, 'skin', null, null);
    return this.accounts.public();
  }

  async syncOffline(profile, { previousName, removedSkin } = {}) {
    if (profile.type !== 'offline') return;
    validateNickname(profile.name);
    if (previousName !== undefined) validateNickname(previousName);
    const installDir = this.getInstallDir();
    const instances = await scopedDirectory(installDir, ['instances']);
    if (!instances) return;
    const cached = this.cache.get(profile.uuid)?.skin;
    const record = this.records()[profile.uuid]?.skin;
    const bytes = !removedSkin && cached && record ? cslSkin(cached.original, record.model) : null;
    for (const entry of await fs.readdir(instances, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !validId(entry.name)) continue;
      const base = ['instances', entry.name];
      const mods = await scopedDirectory(installDir, [...base, 'mods']);
      if (!mods) continue;
      if (!await hasCustomSkinLoader(mods, this.modCache)) continue;
      const root = await scopedDirectory(installDir, [...base, 'CustomSkinLoader'], !!bytes);
      if (!root) continue;
      const skins = await scopedDirectory(installDir, [...base, 'CustomSkinLoader', 'LocalSkin', 'skins'], !!bytes);
      if (bytes) {
        const configFile = path.join(root, 'CustomSkinLoader.json');
        const raw = await readFile(configFile, 1024 * 1024);
        let config;
        try { config = raw ? JSON.parse(raw.toString('utf8')) : {}; }
        catch { throw new Error('Конфигурация CustomSkinLoader повреждена. Исправьте её перед применением скина.'); }
        const merged = mergeCslConfig(config);
        await atomicWrite(path.join(skins, profile.name + '.png'), bytes);
        if (JSON.stringify(config) !== JSON.stringify(merged)) await atomicWrite(configFile, JSON.stringify(merged, null, 2));
      } else if (skins && removedSkin) {
        // A normal launch with no custom skin must preserve manually managed CSL files.
        await removeOwnedSkin(path.join(skins, profile.name + '.png'), removedSkin);
      }
      if (skins && bytes && previousName && previousName !== profile.name) {
        const file = path.join(skins, previousName + '.png');
        await removeOwnedSkin(file, bytes, path.join(skins, profile.name + '.png'));
      }
    }
  }

  async migrateOffline(previous, next, commit) {
    validateNickname(previous.name);
    validateNickname(next.name);
    const oldRecord = this.records()[previous.uuid];
    const cached = this.cache.get(previous.uuid);
    const patch = {};
    const rollback = [];
    try {
      if (previous.uuid !== next.uuid && oldRecord && cached) {
        const record = { ...this.records()[next.uuid] };
        const dir = await this.directory(next.uuid);
        for (const [kind, bytes, metadata, limit] of [
          ['avatar', cached.avatar, oldRecord.avatar, 48 * 1024],
          ['skin', cached.skin?.original, oldRecord.skin, 1024 * 1024],
        ]) {
          if (!bytes || !metadata) continue;
          const file = path.join(dir, kind + '.png');
          const before = await readFile(file, limit);
          await atomicWrite(file, bytes);
          rollback.push({ file, before });
          record[kind] = kind === 'skin' ? { ...metadata } : 'avatar.png';
        }
        patch[next.uuid] = record;
      }
      await commit(patch);
    } catch (error) {
      for (const { file, before } of rollback.reverse()) {
        if (before) await atomicWrite(file, before);
        else await fs.rm(file, { force: true });
      }
      throw error;
    }
    if (patch[next.uuid]) this.cache.set(next.uuid, { ...this.cache.get(next.uuid), ...cached });
    await this.syncOffline(next, { previousName: previous.name });
  }
}

module.exports = { ProfileManager, mergeCslConfig, validateNickname, ...images };
