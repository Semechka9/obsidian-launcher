# Аватар и скин профиля

Реализация доработана в существующей архитектуре Electron/React, без новых npm-зависимостей.

## Принятые решения

- Аватар хранится в <userData>/profiles/<uuid>/avatar.png. Main проверяет сигнатуру PNG/JPEG/WebP и лимит 5 МиБ, кадрирует по центру, использует nativeImage для размера 128×128 и PNG. Renderer получает data URL до 64 КиБ. Для шумных изображений при необходимости уменьшается точность RGB, прозрачность сохраняется.
- На Windows nativeImage не декодирует WebP. Для него используется скрытый sandboxed Chromium renderer без Node, сети, preload и привилегированных схем, затем nativeImage выполняет кадрирование/resize/toPNG. CSP основного окна не изменена.
- Исходный скин сохраняется побайтно в <userData>/profiles/<uuid>/skin.png, SHA-1 относится к исходнику. Legacy 64×32 превращается в производный PNG 64×64: зеркальные грани левых конечностей и обработка alpha как в vanilla. Современный исходник не перекодируется для Mojang.
- Slim определяется по прозрачности четырёх областей UV рук: (50,16,2,4), (54,20,2,12), (42,48,2,4), (46,52,2,12). Legacy автоматически classic. Ручной выбор модели отправляется Mojang как variant; для CSL alpha этих областей нормализуется только в производной копии.
- CSL обнаруживается по включённому JAR; переименованный JAR — по ZIP entry customskinloader/CustomSkinLoader.class через уже установленный adm-zip. Отсутствующий мод пропускается. LocalSkin с type Legacy/model auto перемещается первым в loadlist, его skin path обновляется; остальные ключи и провайдеры сохраняются. Невалидный JSON не перезаписывается.
- Раскладка выполняется при изменении скина и перед каждым запуском, включая автономные клиенты. Сброс удаляет только совпадающие управляемые копии, не затрагивая независимо заменённые ручные CSL-файлы.
- Метаданные находятся в state.account.profiles[uuid]; старые состояния без profiles читаются. Перенос офлайн-ника копирует данные в новый UUID и удаляет прежнее управляемое CSL-имя, учитывая регистр и файловую систему. Ошибка записи state откатывает файлы назначения. Microsoft и офлайн изолированы по UUID.
- Access token остаётся только в памяти; в vault сохраняются зашифрованные refresh credentials. Публичный Account не содержит токенов. В публикацию передаются только name/type, локальные изображения и метаданные туда не попадают.

## Файлы и размещение

Пути ниже относительны корню D:/Minicraft. В исходной рабочей папке часть реализации уже присутствовала; ниже перечислен окончательный комплект функции.

| Путь | Назначение |
| --- | --- |
| electron/profile.cjs | Новый модуль профилей: файлы, Mojang, CSL, миграция |
| electron/profile-images.cjs | Новый модуль валидации/PNG/legacy/аватара |
| electron/profile.test.cjs | Тесты файлов, изображений, модели, состояния, Mojang |
| electron/profile-ipc.test.cjs | Новые интеграционные тесты IPC и блокировки операций |
| electron/account.cjs | Метаданные профилей, миграция и сохранение refresh credentials |
| electron/main.cjs | Инициализация, trusted IPC, раскладка при launch, граница публикации |
| electron/preload.cjs | Пять команд через существующий bridge |
| src/types.ts | Тип Account и LauncherAPI |
| src/client.ts | Настольные команды в browser preview API |
| src/components/ProfileDialog.tsx | Камера, загрузка/сброс, модель, обратная связь |
| src/components/ui.tsx | Отображение своего аватара с прежним fallback |
| src/components/settings.css | Стили профиля и превью |

state.cjs, package.json и package-lock.json менять не потребовалось. Модерация, Supabase, community_packs, communityTelemetry.ts и Telegram-бот не изменялись.

## Проверка

1. Выполнить npm run typecheck — успешно.
2. Выполнить npm test — все тесты проходят, включая profile.test.cjs и profile-ipc.test.cjs.
3. Выполнить npm run dist:win. В текущей среде стандартная команда упирается в запрет сети при получении Electron. Сборка успешно выполнена с уже установленной дистрибуцией: npm run dist:win -- --config.electronDist=node_modules/electron/dist. Готовый файл: release/Obsidian-Launcher-Setup.exe. Модули внутри app.asar сверены с исходниками; тесты исключены из пакета. Сертификат подписи в проекте не настроен.
4. Запустить npm run dev или установленный лаунчер. В профиле нажать камеру, по очереди выбрать PNG/JPEG/WebP до 5 МиБ. Проверить квадрат 128×128 в диалоге и боковой панели без перезагрузки; перезапустить лаунчер; проверить сохранение и «Сбросить аватар».
5. Отменить диалог выбора: Account/state должны остаться прежними. Проверить повреждённые изображения и превышение лимитов; одновременно повторная операция и launch блокируются.
6. В офлайн-профиле загрузить classic 64×64, slim 64×64 и legacy 64×32. Проверить PNG-превью, автоопределение и переключатель. Оригинал skin.png должен остаться побайтно неизменным.
7. В экземпляре с CSL проверить CustomSkinLoader/CustomSkinLoader.json и LocalSkin/skins/<nickname>.png. Существующие сторонние ключи должны сохраниться. Повторить launch: конфиг не должен дублироваться. Удалить производную копию и запустить снова — она восстановится. Экземпляр без CSL не должен получить каталог мода.
8. Сменить офлайн-ник, затем только регистр ника. Проверить перенос аватара и скина, новый UUID, новую CSL-копию и удаление прежнего управляемого имени. Сбросить скин и проверить mc-heads fallback. Ручной файл CSL, заменённый независимо после загрузки, при сбросе сохраняется.
9. Войти в Microsoft, загрузить скин и сменить модель. Ожидается сообщение «Скин обновлён. Изменения появятся в игре в течение нескольких минут». Выйти — офлайн должен вернуть свои данные. Ошибки 400/401/429 проверены автоматическими тестами; для реального запроса нужен действующий аккаунт и доступ к Minecraft Services.
10. В игре проверить внешний вид на локальном/совместимом сервере и клиенте с CSL. После переустановки/обновления экземпляра снова выполнить launch и проверить восстановление файлов.

Фактический nativeImage pipeline PNG/JPEG/WebP проверен в Electron: 128×128, data URL 502/550/898 байт на контрольных изображениях. В этой ограниченной среде sandbox renderer не запускается (exit 49), поэтому диагностический WebP smoke потребовал CLI --no-sandbox; эта опция НЕ добавлена в приложение. Полная ручная проверка штатного sandbox, настоящего Mojang API и отображения в Minecraft здесь не выполнялась.

## За рамками

- Автоматическая установка CSL в произвольные кастомные версии и подбор совместимой версии мода.
- Принудительное обновление кеша скина внутри уже работающей игры; файлы синхронизируются перед следующим launch.
- Отображение офлайн-скина на клиентах/серверах без поддержки CSL и распространение локального файла другим игрокам.
- Плащи, elytra, редактор скинов и 3D-превью.
- Реальные запросы изменения скина лицензированного аккаунта: проверены форма запроса и ошибки на mock-ответах, удалённый профиль пользователя не изменялся.

## Полный код

Все блоки ниже — полные файлы без диффов, кроме main.cjs: для него приведены изменённые участки с контекстом. Полный main.cjs также включён в архив Profile-feature-sources.zip.


### electron/profile.cjs

```js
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

async function uploadSkin(profile, bytes, model, reset = false) {
  if (profile.type !== 'microsoft' || !profile.accessToken) throw new Error('Войдите в аккаунт Microsoft заново.');
  let body;
  if (!reset) {
    validateModel(model);
    images.validateSkin(bytes);
    body = new FormData();
    body.set('variant', model);
    body.set('file', new Blob([bytes], { type: 'image/png' }), 'skin.png');
  }
  let response;
  try {
    response = await fetch('https://api.minecraftservices.com/minecraft/profile/skins' + (reset ? '/active' : ''), {
      method: reset ? 'DELETE' : 'PUT', headers: { Authorization: 'Bearer ' + profile.accessToken },
      ...(body && { body }), redirect: 'error', signal: AbortSignal.timeout(25_000),
    });
  } catch { throw new Error('Minecraft Services недоступен. Проверьте интернет-соединение и повторите попытку.'); }
  if (response.ok) { await response.body?.cancel().catch(() => {}); return; }
  let data = null;
  try { data = await response.json(); } catch { /* Error bodies may be empty. */ }
  if (response.status === 401) throw new Error('Сессия Microsoft истекла. Войдите в аккаунт заново и повторите загрузку скина.');
  if (response.status === 429) {
    const retry = response.headers.get('retry-after') || data?.retry_after;
    const seconds = retry !== undefined && retry !== null && String(retry).trim() !== '' ? Number(retry) : NaN;
    const date = typeof retry === 'string' ? Date.parse(retry) : NaN;
    const remaining = Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) :
      Number.isFinite(date) ? Math.max(1, Math.ceil((date - Date.now()) / 1000)) : null;
    throw new Error('Превышен лимит смены скина.' + (remaining !== null ? ` Повторите через ${remaining} с (retry_after).` : ' Повторите позже.'));
  }
  if (response.status === 400) throw new Error('Minecraft Services отклонил скин. Используйте корректный PNG 64×32 или 64×64.');
  throw new Error('Minecraft Services не смог обновить скин. Повторите позже.');
}

// CSL's automatic model follows alpha, while Mojang receives an explicit variant.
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
    const prepared = images.prepareSkin(original);
    if (snapshot.profile.type === 'microsoft') {
      const session = await this.accounts.forLaunch();
      this.check(snapshot);
      await uploadSkin(session, prepared.bytes, model);
    }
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
    if (snapshot.profile.type === 'microsoft' && this.records()[snapshot.profile.uuid]?.skin) {
      const session = await this.accounts.forLaunch();
      this.check(snapshot);
      await uploadSkin(session, null, null, true);
    }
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

module.exports = { ProfileManager, mergeCslConfig, validateNickname, uploadSkin, ...images };
```


### electron/profile-images.cjs

```js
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
```


### electron/account.cjs

```js
'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { guid } = require('./state.cjs');

const oauth = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const minecraft = 'https://api.minecraftservices.com';
const scope = 'XboxLive.signin offline_access';
const username = /^[A-Za-z0-9_]{3,16}$/;

function uuidText(hex) {
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function offlineProfile(name) {
  if (typeof name !== 'string' || !username.test(name)) {
    throw new Error('Ник должен содержать от 3 до 16 латинских букв, цифр или подчёркиваний.');
  }
  const digest = createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  digest[6] = (digest[6] & 15) | 0x30;
  digest[8] = (digest[8] & 63) | 0x80;
  return {
    type: 'offline', name, uuid: uuidText(digest.toString('hex')),
    avatarUrl: `https://mc-heads.net/avatar/${name}/64`,
    skinUrl: `https://mc-heads.net/skin/${name}`,
  };
}

async function request(url, init, signal) {
  const timeout = AbortSignal.timeout(25_000);
  let response, data;
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    data = await response.json();
  } catch {
    if (signal?.aborted) throw new Error('Вход Microsoft отменён.');
    throw new Error('Служба авторизации недоступна. Проверьте интернет-соединение.');
  }
  if (signal?.aborted) throw new Error('Вход Microsoft отменён.');
  return { response, data };
}

function postForm(url, body, signal) {
  return request(url, { method: 'POST', body: new URLSearchParams(body) }, signal);
}

function postJson(url, body, signal) {
  return request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  }, signal);
}

function oauthError(code) {
  const messages = {
    authorization_declined: 'Пользователь отклонил вход Microsoft.',
    access_denied: 'Доступ к аккаунту Microsoft отклонён.',
    expired_token: 'Срок действия кода истёк. Начните вход заново.',
    invalid_grant: 'Сеанс Microsoft истёк. Войдите в аккаунт заново.',
    invalid_client: 'Проверьте Client ID и разрешение public client flows в регистрации приложения.',
    unauthorized_client: 'Приложению недоступен вход по коду. Проверьте настройки регистрации Microsoft.',
  };
  return new Error(messages[code] || 'Microsoft не подтвердил вход. Проверьте настройки приложения и попробуйте снова.');
}

function verificationLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        ['www.microsoft.com', 'microsoft.com', 'login.microsoftonline.com', 'login.live.com'].includes(url.hostname)) return url.href;
  } catch { /* Older Microsoft responses omit verification_uri. */ }
  return 'https://www.microsoft.com/link';
}

async function deviceAuthorization(clientId, onCode, signal) {
  const start = await postForm(oauth + '/devicecode', { client_id: clientId, scope }, signal);
  const device = start.data;
  if (!start.response.ok || !device.device_code || !device.user_code) throw oauthError(device.error);
  const expiresAt = Date.now() + Math.min(3600, Number(device.expires_in) || 900) * 1000;
  onCode({ userCode: device.user_code, verificationUri: verificationLink(device.verification_uri), expiresAt });
  let interval = Math.max(1, Number(device.interval) || 5);
  while (Date.now() < expiresAt) {
    try { await delay(interval * 1000, undefined, { signal }); }
    catch { throw new Error('Вход Microsoft отменён.'); }
    if (Date.now() >= expiresAt) break;
    const poll = await postForm(oauth + '/token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: device.device_code,
    }, signal);
    if (poll.response.ok && poll.data.access_token && poll.data.refresh_token) return poll.data;
    if (poll.data.error === 'slow_down') interval += 5;
    else if (poll.data.error !== 'authorization_pending') throw oauthError(poll.data.error);
  }
  throw oauthError('expired_token');
}

async function gameSession(clientId, oauthToken, signal) {
  const xbox = await postJson('https://user.auth.xboxlive.com/user/authenticate', {
    RelyingParty: 'http://auth.xboxlive.com', TokenType: 'JWT',
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 'd=' + oauthToken.access_token },
  }, signal);
  if (!xbox.response.ok || !xbox.data.Token) throw new Error('Xbox Live не подтвердил вход. Проверьте игровой профиль Microsoft.');

  const xsts = await postJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
    RelyingParty: 'rp://api.minecraftservices.com/', TokenType: 'JWT',
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbox.data.Token] },
  }, signal);
  const xboxUser = xsts.data.DisplayClaims?.xui?.[0];
  if (!xsts.response.ok || !xsts.data.Token || !xboxUser?.uhs) {
    const reasons = {
      2148916233: 'Для этого аккаунта требуется создать профиль Xbox.',
      2148916235: 'Служба Xbox Live недоступна для региона аккаунта.',
      2148916236: 'Xbox запрашивает проверку возраста аккаунта.',
      2148916237: 'Xbox запрашивает проверку возраста аккаунта.',
      2148916238: 'Разрешите доступ к Xbox в семейных настройках аккаунта Microsoft.',
    };
    throw new Error(reasons[xsts.data.XErr] || 'Xbox не подтвердил доступ к Minecraft.');
  }
  const login = await postJson(minecraft + '/authentication/login_with_xbox', {
    identityToken: `XBL3.0 x=${xboxUser.uhs};${xsts.data.Token}`,
  }, signal);
  if (!login.response.ok || !login.data.access_token) {
    throw new Error('Minecraft Services отклонил вход. Проверьте доступ приложения к Minecraft Java Edition.');
  }
  const profile = await request(minecraft + '/minecraft/profile', {
    headers: { Authorization: 'Bearer ' + login.data.access_token },
  }, signal);
  if (profile.response.status === 404) {
    throw new Error('У аккаунта нет активного профиля Minecraft Java Edition. Проверьте лицензию и игровой ник.');
  }
  if (!profile.response.ok || !/^[0-9a-f]{32}$/i.test(profile.data.id || '') || !username.test(profile.data.name || '')) {
    throw new Error('Не удалось получить профиль Minecraft Java Edition.');
  }
  const id = profile.data.id;
  return {
    profile: {
      type: 'microsoft', name: profile.data.name, uuid: uuidText(id),
      avatarUrl: `https://mc-heads.net/avatar/${id}/64`, skinUrl: `https://mc-heads.net/skin/${id}`,
    },
    refreshToken: oauthToken.refresh_token, accessToken: login.data.access_token, clientId,
    expiresAt: Date.now() + Math.max(0, Number(login.data.expires_in) || 0) * 1000,
    xuid: String(xboxUser.xid || ''),
  };
}

class AccountManager {
  constructor(store, safeStorage, profiles = null) {
    this.store = store;
    this.safeStorage = safeStorage;
    this.profiles = profiles;
    const saved = store.read().account;
    this.offlineName = username.test(saved?.offlineName || '') ? saved.offlineName : 'Obsidian';
    this.revision = 0;
    this.session = null;
    if (saved?.vault && this.canPersist()) {
      try {
        const restored = JSON.parse(safeStorage.decryptString(Buffer.from(saved.vault, 'base64')));
        if (restored.profile?.type === 'microsoft' && username.test(restored.profile.name) &&
            guid.test(restored.profile.uuid) && guid.test(restored.clientId) &&
            typeof restored.refreshToken === 'string' &&
            (restored.accessToken === undefined || typeof restored.accessToken === 'string')) this.session = restored;
      } catch { /* A different OS user or keychain cannot decrypt this session. */ }
    }
  }

  canPersist() {
    try {
      return this.safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || this.safeStorage.getSelectedStorageBackend() !== 'basic_text');
    } catch { return false; }
  }

  public() {
    const profile = this.session ? { ...this.session.profile } : offlineProfile(this.offlineName);
    return this.profiles ? this.profiles.public(profile) : profile;
  }

  async commit(session, name, revision, profilePatch = {}) {
    let vault = null;
    if (session && this.canPersist()) {
      const { accessToken: _accessToken, ...persisted } = session;
      try { vault = this.safeStorage.encryptString(JSON.stringify(persisted)).toString('base64'); }
      catch { /* A locked keychain leaves this session in memory. */ }
    }
    const check = () => { if (revision !== this.revision) throw new Error('Профиль изменился. Повторите действие.'); };
    await this.store.update(state => {
      check();
      const profiles = state.account?.profiles;
      return { ...state, account: { offlineName: name, vault,
        profiles: { ...(profiles && typeof profiles === 'object' && !Array.isArray(profiles) ? profiles : {}), ...profilePatch },
      } };
    });
    check();
    this.session = session;
    this.offlineName = name;
  }

  cancel() {
    if (this.device) {
      this.revision++;
      this.device.abort();
    }
  }

  async setOffline(name) {
    const profile = offlineProfile(name);
    const previous = offlineProfile(this.offlineName);
    this.cancel();
    const revision = ++this.revision;
    const commit = patch => this.commit(null, profile.name, revision, patch);
    if (this.profiles) await this.profiles.migrateOffline(previous, profile, commit);
    else await commit();
    return this.public();
  }

  signOut() {
    return this.setOffline(this.offlineName);
  }

  async signIn(clientId, onCode) {
    if (!guid.test(clientId || '')) throw new Error('Укажите Client ID приложения Microsoft в настройках лаунчера.');
    if (this.device) throw new Error('Подтвердите уже открытый запрос Microsoft или отмените вход.');
    const revision = ++this.revision;
    const device = new AbortController();
    this.device = device;
    try {
      const token = await deviceAuthorization(clientId, onCode, device.signal);
      const session = await gameSession(clientId, token, device.signal);
      if (device.signal.aborted) throw new Error('Вход Microsoft отменён.');
      await this.commit(session, this.offlineName, revision);
      return this.public();
    } finally {
      if (this.device === device) this.device = null;
    }
  }

  async forLaunch() {
    let session = this.session;
    if (!session) return offlineProfile(this.offlineName);
    if (session.expiresAt <= Date.now() + 60_000 || !session.accessToken) {
      const revision = this.revision;
      const token = await postForm(oauth + '/token', {
        grant_type: 'refresh_token', client_id: session.clientId, refresh_token: session.refreshToken, scope,
      });
      if (!token.response.ok || !token.data.access_token) throw oauthError(token.data.error);
      // Microsoft can rotate the refresh token before the Xbox exchange completes.
      const refreshToken = token.data.refresh_token || session.refreshToken;
      await this.commit({ ...session, refreshToken }, this.offlineName, revision);
      session = await gameSession(session.clientId, { ...token.data, refresh_token: refreshToken });
      await this.commit(session, this.offlineName, revision);
    }
    return { ...session.profile, accessToken: session.accessToken, clientId: session.clientId, xuid: session.xuid };
  }
}

module.exports = { AccountManager, offlineProfile };
```


### electron/main.cjs

```js
'use strict';

const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, protocol, safeStorage, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const { AccountManager } = require('./account.cjs');
const { ProfileManager } = require('./profile.cjs');
const { createStore, totalRamGb, validateSettings } = require('./state.cjs');
const library = require('./library.cjs');
const { randomUUID } = require('node:crypto');
const { CoverPicker, coverResponse } = require('./cover.cjs');
const content = require('./content.cjs');
const { formatFor } = require('./content-types.cjs');
const community = require('./community.cjs');
const packs = require('./packs/index.cjs');
const runtime = require('./runtime/index.cjs');
const customVersions = require('../dist/services/customVersions.js');

app.setName('Obsidian Launcher');
app.setAppUserModelId('dev.obsidian.minecraft.launcher');
const userDir = app.getPath('userData');
const runtimeDir = path.join(userDir, 'runtime');
const storagePolicy = { userDir, packaged: app.isPackaged };
protocol.registerSchemesAsPrivileged(['obsidian-shot', 'obsidian-cover'].map(scheme => ({
  scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
})));

let mainWindow;
let store, accounts, cacheDir;
let profiles, profileTask = false;
let catalog, task, game, activity, authCode;
let communityService, publication;
const coverPicker = new CoverPicker();
const catalogRequests = new Map();
const gallery = new library.ScreenshotLibrary();
```

```js
async function withTask(kind, packId, action) {
  if (profileTask) throw new Error('Дождитесь завершения изменения профиля.');
  if (task) throw new Error('Дождитесь завершения текущей операции.');
  if (game) throw new Error('Закройте запущенную игру, чтобы изменить её файлы.');
  task = { kind, packId };
  let lastSent = 0, lastPhase = '';
  const report = update => {
    const phase = String(update.phase || kind);
    const percent = Math.max(0, Math.min(100, Number(update.percent) || 0));
    activity = { phase, message: String(update.message || ''), percent, speedMbps: Math.max(0, Number(update.speedMbps) || 0), packId,
      ...(kind.startsWith('community') ? { subject: 'Сборки игроков' } :
        kind.startsWith('client') ? { subject: 'Автономные клиенты' } : {}) };
    if (Date.now() - lastSent >= 90 || phase !== lastPhase || percent === 100) {
      emit('progress', activity);
      lastSent = Date.now();
      lastPhase = phase;
    }
  };
  let failure;
  try { return await action(report); }
  catch (error) {
    failure = typeof error?.message === 'string' && error.message ? error.message.slice(0, 1200) : 'Операция не завершена.';
    throw error;
  } finally {
    task = null;
    activity = null;
    emit('task-end', { kind, packId, ok: failure === undefined, ...(failure && { message: failure }) });
    quitIfIdle();
  }
}

function quitIfIdle() {
  if (!mainWindow && !task && !game && !profileTask && process.platform !== 'darwin') app.quit();
}
```

```js
async function startGame(pack, instanceDir, preferences, report) {
  const account = await accounts.forLaunch();
  try { await profiles.syncOffline(account); }
  catch (error) {
    if (error?.code) throw new Error('Не удалось применить скин. Проверьте доступ к папке лаунчера и экземпляров.');
    throw error;
  }
  const gameRoot = await library.scopedDirectory(preferences.installDir, ['shared'], true);
  const session = { packId: pack.id };
  let exited = false;
  const result = await runtime.launchGame({
    pack, instanceDir, gameRoot, runtimeDir, settings: preferences, account, onProgress: report,
    onExit(exit) {
      exited = true;
      if (game === session) game = null;
      emit('game-exit', { ...exit, packId: pack.id });
      quitIfIdle();
    },
  });
  if (!exited) {
    game = Object.assign(session, result);
    report({ phase: 'running', message: 'Minecraft запущен', percent: 100 });
  }
  return result;
}
```

```js
  const changeProfile = async action => {
    if (profileTask || task || accounts.device) throw new Error('Дождитесь завершения текущей операции или отмените вход Microsoft.');
    profileTask = true;
    try { return await action(); }
    catch (error) {
      // Native filesystem failures must not expose user paths in IPC errors or Electron logs.
      if (error?.code) throw new Error('Не удалось сохранить данные профиля. Проверьте доступ к папке лаунчера и экземпляров.');
      throw error;
    } finally { profileTask = false; quitIfIdle(); }
  };
  bind('setOffline', name => changeProfile(() => accounts.setOffline(name)));
  bind('signOut', () => changeProfile(() => accounts.signOut()));
  bind('chooseAvatar', () => changeProfile(() => profiles.chooseAvatar(dialog, mainWindow)));
  bind('resetAvatar', () => changeProfile(() => profiles.resetAvatar()));
  bind('chooseSkin', () => changeProfile(() => profiles.chooseSkin(dialog, mainWindow)));
  bind('resetSkin', () => changeProfile(() => profiles.resetSkin()));
  bind('setSkinModel', model => changeProfile(() => profiles.setSkinModel(model)));
  bind('cancelSignIn', () => accounts.cancel());
  bind('signInMicrosoft', async () => {
    if (profileTask) throw new Error('Дождитесь завершения изменения профиля.');
    try {
      return await accounts.signIn(settings().microsoftClientId || process.env.OBSIDIAN_MICROSOFT_CLIENT_ID, code => {
        authCode = code;
        emit('auth-code', code);
        shell.openExternal(code.verificationUri).catch(() => {});
      });
    } finally { if (!accounts.device) authCode = null; }
  });
```

```js
  bind('publishCommunity', (token, description, omitUnrecognized) => withTask('community-publish', null, async () => {
    let account = null;
    try {
      const { name, type } = accounts.public();
      // Local profile images and metadata never cross the publication boundary.
      account = { name, type };
    } catch { /* Optional publication telemetry must not block sending. */ }
    if (!publication || publication.token !== token || publication.installDir !== settings().installDir ||
        (account && publication.manifest.author !== account.name)) throw Error('Откройте окно публикации заново.');
    if (typeof description !== 'string' || !description.trim()) throw Error('Введите описание сборки.');
    if (publication.unrecognized.length && omitUnrecognized !== true) throw Error('Подтвердите исключение файлов без версии Modrinth.');
    const service = await playerCatalog();
    await service.submitPackForReview({ ...publication.manifest, description: description.trim() }, account);
    publication = null;
  }));
```

```js
  app.whenReady().then(async () => {
    store = await createStore(userDir, storagePolicy);
    app.setAppLogsPath(path.join(userDir, 'logs'));
    cacheDir = path.join(userDir, 'cache');
    accounts = new AccountManager(store, safeStorage);
    profiles = new ProfileManager({ userDir, store, accounts, nativeImage,
      getInstallDir: () => settings().installDir });
    accounts.profiles = profiles;
    await profiles.initialize();
    configureSession();
    registerCommands();
    await createWindow();
    app.on('activate', () => { if (!mainWindow) createWindow().catch(startupError); });
  }).catch(startupError);
```


### electron/preload.cjs

```js
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function command(name) {
  return (...args) => ipcRenderer.invoke('obsidian:' + name, ...args).catch(error => {
    const message = String(error.message).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
    throw new Error(message);
  });
}

function subscription(name) {
  return callback => {
    if (typeof callback !== 'function') throw new TypeError('Ожидается функция события.');
    const channel = 'obsidian:' + name;
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('obsidian', {
  bootstrap: command('bootstrap'),
  saveSettings: command('saveSettings'),
  chooseDirectory: command('chooseDirectory'),
  chooseJava: command('chooseJava'),
  findJava: command('findJava'),
  installJava: command('installJava'),
  setOffline: command('setOffline'),
  signInMicrosoft: command('signInMicrosoft'),
  signOut: command('signOut'),
  chooseAvatar: command('chooseAvatar'),
  resetAvatar: command('resetAvatar'),
  chooseSkin: command('chooseSkin'),
  resetSkin: command('resetSkin'),
  setSkinModel: command('setSkinModel'),
  cancelSignIn: command('cancelSignIn'),
  openAuthPage: command('openAuthPage'),
  copyAuthCode: command('copyAuthCode'),
  refreshCatalog: command('refreshCatalog'),
  chooseCover: command('chooseCover'),
  createInstance: command('createInstance'),
  editInstance: command('editInstance'),
  deleteInstance: command('deleteInstance'),
  launch: command('launch'),
  install: command('install'),
  listMods: command('listMods'),
  importMods: command('importMods'),
  toggleMod: command('toggleMod'),
  removeMod: command('removeMod'),
  searchModrinth: command('searchModrinth'),
  installModrinth: command('installModrinth'),
  openModsFolder: command('openModsFolder'),
  listCustomVersions: command('listCustomVersions'),
  importCustomVersion: command('importCustomVersion'),
  launchCustomVersion: command('launchCustomVersion'),
  listContent: command('listContent'),
  importContent: command('importContent'),
  removeContent: command('removeContent'),
  searchContent: command('searchContent'),
  installContent: command('installContent'),
  openContentFolder: command('openContentFolder'),
  listCommunity: command('listCommunity'),
  previewPublication: command('previewPublication'),
  publishCommunity: command('publishCommunity'),
  installCommunity: command('installCommunity'),
  listScreenshots: command('listScreenshots'),
  openScreenshotsFolder: command('openScreenshotsFolder'),
  openScreenshot: command('openScreenshot'),
  removeScreenshot: command('removeScreenshot'),
  listVersions: command('listVersions'),
  listLoaderVersions: command('listLoaderVersions'),
  windowControl: command('windowControl'),
  onProgress: subscription('progress'),
  onAuthCode: subscription('auth-code'),
  onGameExit: subscription('game-exit'),
  onTaskEnd: subscription('task-end'),
});
```


### src/types.ts

```ts
import type { CommunityEntry, CommunityPage } from '../electron/communityService'
import type { CommunityFile } from '../electron/community-manifest.mjs'
import type { CustomVersion } from '../electron/customVersions'
export type { CommunityEntry, CommunityPage }
export type { CustomVersion }
export type ContentKind = CommunityFile['type']
export interface PublicationPreview {
  token: string; counts: Record<ContentKind, number>; unrecognized: string[]; mode: CommunityPage['mode']; author: string
}
export type PackStatus = 'installed' | 'update' | 'available'
export type Tab = 'packs' | 'community' | 'content' | 'clients' | 'screenshots' | 'settings'
export type Loader = 'fabric' | 'forge' | 'vanilla'
export interface MinecraftVersion { id: string; type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha'; releaseTime: string }
export interface RuntimeChoice { mcVersion: string; loader: Loader; loaderVersion: string }
export interface InstanceDraft extends RuntimeChoice { name: string; cover?: string | null }

export interface Pack extends RuntimeChoice {
  id: string
  name: string
  version?: string
  packVersion?: string
  custom?: boolean
  author?: string
  description: string
  bannerUrl: string
  archiveUrl?: string
  sha1?: string
  tags: string[]
  mods: string[]
}
export interface Account {
  type: 'offline' | 'microsoft'
  name: string
  uuid: string
  avatarUrl?: string
  skinUrl?: string
  skinModel?: 'classic' | 'slim'
  skinUpdatedAt?: number
  customAvatar?: boolean
  customSkin?: boolean
}
export interface Settings {
  ramGb: number
  width: number
  height: number
  javaPath: string
  jvmArgs: string
  installDir: string
  catalogUrl: string
  microsoftClientId: string
}
export interface SystemInfo { totalRamGb: number }
export interface Progress { phase: string; message: string; percent: number; speedMbps?: number; packId?: string | null; subject?: string }
export interface GameSession { packId: string; pid: number; logPath: string }
export interface GameExit { packId: string; code: number | null; signal: string | null; logPath: string }
export interface Screenshot { id: string; url: string; name: string; createdAt: string; packId: string }
export interface ModFile { id: string; name: string; fileName: string; enabled: boolean; managed: boolean; version?: string; projectId?: string; versionId?: string }
export interface ModrinthHit { id: string; title: string; description: string; iconUrl: string; downloads: number }
export interface AuthCode { userCode: string; verificationUri: string; expiresAt: number }
export interface Catalog { packs: Pack[]; statuses: Record<string, PackStatus>; warnings?: string[] }
export interface Bootstrap extends Catalog {
  settings: Settings
  account: Account
  system: SystemInfo
  screenshots: Screenshot[]
  activity?: Progress | null
  game?: GameSession | null
}
export interface LauncherAPI {
  bootstrap(): Promise<Bootstrap>
  refreshCatalog(refresh?: boolean): Promise<Catalog>
  chooseCover(): Promise<string | null>
  createInstance(draft: InstanceDraft): Promise<Pack>
  editInstance(id: string, draft: InstanceDraft): Promise<Pack>
  deleteInstance(id: string): Promise<void>
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  chooseDirectory(): Promise<string | null>
  chooseJava(): Promise<string | null>
  findJava(major: number): Promise<string | null>
  installJava(major: number): Promise<string>
  setOffline(name: string): Promise<Account>
  signInMicrosoft(): Promise<Account>
  signOut(): Promise<Account>
  chooseAvatar(): Promise<Account>
  resetAvatar(): Promise<Account>
  chooseSkin(): Promise<Account>
  resetSkin(): Promise<Account>
  setSkinModel(model: 'classic' | 'slim'): Promise<Account>
  cancelSignIn(): Promise<void>
  openAuthPage(): Promise<void>
  copyAuthCode(): Promise<void>
  launch(id: string): Promise<{pid: number; logPath: string} | {status: 'update'; packId: string}>
  install(id: string): Promise<unknown>
  listMods(id: string): Promise<ModFile[]>
  importMods(id: string): Promise<ModFile[]>
  toggleMod(packId: string, id: string, enabled: boolean): Promise<ModFile[]>
  removeMod(packId: string, id: string): Promise<ModFile[]>
  searchModrinth(packId: string, query: string, offset?: number): Promise<{ hits: ModrinthHit[]; nextOffset: number | null }>
  installModrinth(packId: string, projectId: string): Promise<ModFile[]>
  openModsFolder(id: string): Promise<void>
  listCustomVersions(): Promise<CustomVersion[]>
  importCustomVersion(kind: 'zip' | 'folder'): Promise<CustomVersion | null>
  launchCustomVersion(id: string): Promise<{ packId: string; pid: number; logPath: string }>
  listContent(packId: string, kind: ContentKind): Promise<ModFile[]>
  importContent(packId: string, kind: ContentKind): Promise<ModFile[]>
  removeContent(packId: string, kind: ContentKind, fileId: string): Promise<ModFile[]>
  installContent(packId: string, kind: ContentKind, projectId: string): Promise<ModFile[]>
  searchContent(packId: string, kind: ContentKind, query: string, offset?: number): Promise<{ hits: ModrinthHit[]; nextOffset: number | null }>
  openContentFolder(packId: string, kind: ContentKind): Promise<void>
  listCommunity(offset?: number): Promise<CommunityPage>
  previewPublication(packId: string): Promise<PublicationPreview>
  publishCommunity(token: string, description: string, omitUnrecognized: boolean): Promise<void>
  installCommunity(publicationId: string): Promise<Pack>
  listScreenshots(): Promise<Screenshot[]>
  openScreenshotsFolder(packId?: string): Promise<void>
  openScreenshot(id: string): Promise<void>
  removeScreenshot(id: string): Promise<unknown>
  listVersions(): Promise<MinecraftVersion[]>
  listLoaderVersions(loader: string, mcVersion: string): Promise<string[]>
  windowControl(action: 'minimize' | 'maximize' | 'close'): Promise<void>
  onProgress(fn: (progress: Progress) => void): () => void
  onAuthCode(fn: (code: AuthCode) => void): () => void
  onGameExit(fn: (exit: GameExit) => void): () => void
  onTaskEnd(fn: (task: {kind: string; packId?: string; ok: boolean; message?: string}) => void): () => void
}
declare global { interface Window { obsidian?: LauncherAPI } }
```


### src/client.ts

```ts
import catalog from '../catalog/modpacks.json'
import type { Account, Bootstrap, CommunityPage, LauncherAPI, MinecraftVersion, ModrinthHit, Pack, Settings } from './types'

export const isDesktop = Boolean(window.obsidian)
const bundledPacks = catalog.packs as Pack[]
const initialSettings: Settings = {
  javaPath: '', jvmArgs: '', catalogUrl: '', microsoftClientId: '',
  ramGb: 4, width: 1280, height: 720, installDir: ''
}
const initialAccount: Account = { type: 'offline', name: 'Obsidian', uuid: '' }
export const initialState: Bootstrap = {
  packs: bundledPacks, statuses: {}, account: initialAccount, settings: initialSettings,
  system: { totalRamGb: 0 }, screenshots: []
}

// Browser users can explore the bundled catalog and retain local interface preferences.
function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem('obsidian.preview.' + key) || 'null') ?? fallback }
  catch { return fallback }
}
function writeLocal<T>(key: string, value: T) {
  localStorage.setItem('obsidian.preview.' + key, JSON.stringify(value))
  return value
}
const desktopAction = async (): Promise<never> => {
  throw new Error('Эта команда доступна в настольном Obsidian Launcher. Для запуска выполните npm run dev в папке проекта.')
}
async function catalogRead<T>(section: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL('./api/launcher-catalog/' + section, document.baseURI)
  url.search = new URLSearchParams(params).toString()
  let response: Response
  try { response = await fetch(url) }
  catch { throw new Error('Не удалось подключиться к серверу веб-просмотра.') }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Для просмотра каталога запустите npm run dev:web в папке лаунчера.')
  }
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Не удалось загрузить каталог.')
  return data
}
const preview: LauncherAPI = {
  async bootstrap() {
    return { ...initialState, settings: readLocal('settings', initialSettings), account: readLocal('account', initialAccount) }
  },
  async refreshCatalog() { return { packs: bundledPacks, statuses: {} } },
  async saveSettings(patch) {
    if (patch.catalogUrl || patch.installDir || patch.javaPath) return desktopAction()
    return writeLocal('settings', { ...readLocal('settings', initialSettings), ...patch })
  },
  async setOffline(name) {
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(name)) throw new Error('Используйте от 3 до 16 латинских букв, цифр или символов подчёркивания.')
    return writeLocal('account', { ...initialAccount, name })
  },
  async signOut() { return writeLocal('account', initialAccount) },
  async listMods() { return [] }, async listScreenshots() { return [] },
  chooseDirectory: desktopAction, chooseJava: desktopAction, findJava: desktopAction, installJava: desktopAction,
  signInMicrosoft: desktopAction, openAuthPage: desktopAction, copyAuthCode: desktopAction, cancelSignIn: desktopAction,
  chooseAvatar: desktopAction, resetAvatar: desktopAction, chooseSkin: desktopAction, resetSkin: desktopAction, setSkinModel: desktopAction,
  launch: desktopAction, install: desktopAction, importMods: desktopAction, toggleMod: desktopAction, openModsFolder: desktopAction,
  chooseCover: desktopAction, createInstance: desktopAction, editInstance: desktopAction, deleteInstance: desktopAction,
  removeMod: desktopAction, installModrinth: desktopAction,
  async listCustomVersions() { return [] },
  importCustomVersion: desktopAction, launchCustomVersion: desktopAction,
  async listContent() { return [] }, importContent: desktopAction, removeContent: desktopAction,
  installContent: desktopAction, openContentFolder: desktopAction,
  searchContent: (pack, kind, query, offset = 0) => catalogRead<{ hits: ModrinthHit[]; nextOffset: number | null }>('mods', { pack, kind, query, offset: String(offset) }),
  listCommunity: (offset = 0) => catalogRead<CommunityPage>('community', { offset: String(offset) }),
  previewPublication: desktopAction, publishCommunity: desktopAction, installCommunity: desktopAction,
  searchModrinth: (pack, query, offset = 0) => catalogRead<{ hits: ModrinthHit[]; nextOffset: number | null }>('mods', { pack, query, offset: String(offset) }),
  openScreenshotsFolder: desktopAction, openScreenshot: desktopAction, removeScreenshot: desktopAction,
  listVersions: () => catalogRead<MinecraftVersion[]>('versions'),
  listLoaderVersions: (loader, version) => catalogRead<string[]>('loaders', { loader, version }),
  windowControl: desktopAction,
  onProgress: () => () => {}, onAuthCode: () => () => {}, onGameExit: () => () => {}, onTaskEnd: () => () => {}
}
export const api: LauncherAPI = window.obsidian ?? preview
export function errorMessage(error: unknown) { return error instanceof Error ? error.message : String(error) }
export const loaderName = (loader: string) => ({ fabric: 'Fabric', forge: 'Forge', vanilla: 'Vanilla' })[loader] ?? loader
```


### src/components/ProfileDialog.tsx

```tsx
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, ArrowUpRight, Camera, Check, CheckCircle2, Copy, ExternalLink, LoaderCircle, LogOut, RotateCcw, Upload, UserRound } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { Account, AuthCode, Settings } from '../types'
import { Avatar, Dialog } from './ui'
import './settings.css'

interface Props {
  account: Account
  settings: Settings
  onAccount: (value: Account) => void
  onClose: () => void
  onSettings: () => void
}

const nickname = /^[A-Za-z0-9_]{3,16}$/
const tap = { scale: 0.97 }
type MediaAction = 'choose-avatar' | 'reset-avatar' | 'choose-skin' | 'reset-skin' | 'skin-model'

function MicrosoftMark() {
  return <span className="profile-microsoft-mark" aria-hidden="true"><i /><i /><i /><i /></span>
}

export function ProfileDialog({ account, settings, onAccount, onClose, onSettings }: Props) {
  const [mode, setMode] = useState(account.type)
  const [name, setName] = useState(account.name)
  const [previewName, setPreviewName] = useState(account.name)
  const [pending, setPending] = useState<'offline' | 'signin' | 'cancel' | 'signout' | MediaAction | null>(null)
  const [code, setCode] = useState<AuthCode | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [failedSkin, setFailedSkin] = useState('')
  const [badName, setBadName] = useState(false)
  const [copied, setCopied] = useState(false)
  const active = useRef(true)
  const login = useRef<Promise<Account> | null>(null)
  const offlineTab = useRef<HTMLButtonElement>(null)
  const onlineTab = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    active.current = true
    const unsubscribe = api.onAuthCode(value => {
      if (login.current && active.current) { setCode(value); setCopied(false) }
    })
    return () => {
      active.current = false
      unsubscribe()
      if (login.current) {
        login.current = null
        void api.cancelSignIn().catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    if (!nickname.test(name)) return
    const timer = window.setTimeout(() => setPreviewName(name), 320)
    return () => window.clearTimeout(timer)
  }, [name])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  function finish(value: Account) {
    if (!active.current) return
    onAccount(value)
    onClose()
  }

  async function profileError(cause: unknown) {
    if (!active.current) return
    setError(errorMessage(cause))
    // Local state may already be saved when applying it to an instance fails.
    // Refresh the shared account so both this dialog and the sidebar stay current.
    try {
      const { account: next } = await api.bootstrap()
      if (!active.current) return
      onAccount(next)
      if (next.type !== account.type || next.uuid !== account.uuid || next.name !== account.name) {
        setMode(next.type)
        setName(next.name)
        setPreviewName(next.name)
      }
    } catch { /* Keep the original, actionable error if a refresh also fails. */ }
  }

  async function saveOffline(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    if (!nickname.test(name)) {
      setBadName(true)
      setError('Используйте от 3 до 16 латинских букв, цифр или знаков подчёркивания.')
      nameInput.current?.focus()
      return
    }
    setPending('offline')
    setError('')
    setFeedback('')
    try { finish(await api.setOffline(name)) }
    catch (cause) { await profileError(cause) }
    finally { if (active.current) setPending(null) }
  }

  async function signIn() {
    if (pending || login.current) return
    setError('')
    setFeedback('')
    if (!isDesktop) { setError('Вход Microsoft доступен в настольном лаунчере.'); return }
    setPending('signin')
    setCode(null)
    const operation = api.signInMicrosoft()
    login.current = operation
    try {
      const next = await operation
      if (login.current === operation) {
        login.current = null
        finish(next)
      }
    } catch (cause) {
      if (active.current && login.current === operation) setError(errorMessage(cause))
    } finally {
      if (active.current && login.current === operation) {
        login.current = null
        setPending(null)
        setCode(null)
      }
    }
  }

  async function cancel(close = false) {
    const operation = login.current
    if (!operation) return
    login.current = null
    setPending('cancel')
    setError('')
    try {
      await api.cancelSignIn()
      const completed = await operation.catch(() => null)
      if (active.current) {
        if (completed) onAccount(completed)
        setCode(null)
        setPending(null)
        if (close) onClose()
      }
    } catch (cause) {
      if (active.current) {
        login.current = operation
        setError(errorMessage(cause))
        setPending('signin')
      }
    }
  }

  function close() {
    if (login.current) void cancel(true)
    else if (!pending) onClose()
  }

  async function signOut() {
    if (pending) return
    setPending('signout')
    setError('')
    setFeedback('')
    try { finish(await api.signOut()) }
    catch (cause) { await profileError(cause) }
    finally { if (active.current) setPending(null) }
  }

  async function codeAction(copy: boolean) {
    setError('')
    try {
      if (copy) { await api.copyAuthCode(); if (active.current) setCopied(true) }
      else await api.openAuthPage()
    } catch (cause) { if (active.current) setError(errorMessage(cause)) }
  }

  function selectMode(next: Account['type']) {
    if (pending) return
    setMode(next)
    setError('')
    setFeedback('')
    setBadName(false)
  }

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>) {
    if (pending || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'offline' : event.key === 'End' ? 'microsoft' : mode === 'offline' ? 'microsoft' : 'offline'
    selectMode(next)
    const target = next === 'offline' ? offlineTab : onlineTab
    target.current?.focus()
  }

  const mediaEditable = isDesktop && mode === account.type && (mode !== 'offline' || name === account.name)

  async function changeMedia(action: MediaAction, model?: 'classic' | 'slim') {
    if (pending || !mediaEditable) return
    setPending(action)
    setError('')
    setFeedback('')
    try {
      let next: Account
      switch (action) {
        case 'choose-avatar': next = await api.chooseAvatar(); break
        case 'reset-avatar': next = await api.resetAvatar(); break
        case 'choose-skin': next = await api.chooseSkin(); break
        case 'reset-skin': next = await api.resetSkin(); break
        case 'skin-model':
          if (!model) return
          next = await api.setSkinModel(model)
          break
      }
      if (!active.current) return
      onAccount(next)
      const skinChanged = next.skinUrl !== account.skinUrl || next.skinModel !== account.skinModel ||
        next.customSkin !== account.customSkin || next.skinUpdatedAt !== account.skinUpdatedAt
      if (action === 'choose-avatar' && next.avatarUrl !== account.avatarUrl) setFeedback('Аватар обновлён.')
      else if (action === 'reset-avatar' && next.avatarUrl !== account.avatarUrl) setFeedback('Аватар сброшен.')
      else if (skinChanged) {
        setFeedback(action === 'reset-skin'
          ? 'Скин сброшен.' + (next.type === 'microsoft' ? ' Изменения появятся в игре в течение нескольких минут.' : '')
          : next.type === 'microsoft'
            ? 'Скин обновлён. Изменения появятся в игре в течение нескольких минут'
            : 'Скин обновлён. Он будет применён при следующем запуске игры.')
      }
    } catch (cause) { await profileError(cause) }
    finally { if (active.current) setPending(null) }
  }

  const preview: Account = mode === 'offline' && (account.type !== 'offline' || account.name !== previewName || !account.avatarUrl)
    ? {
      ...account, type: 'offline', name: previewName,
      avatarUrl: account.type === 'offline' && account.customAvatar ? account.avatarUrl : 'https://mc-heads.net/avatar/' + previewName + '/64',
      skinUrl: account.type === 'offline' ? account.skinUrl : 'https://mc-heads.net/skin/' + previewName,
      skinModel: account.type === 'offline' ? account.skinModel : undefined,
      customAvatar: account.type === 'offline' && account.customAvatar,
      customSkin: account.type === 'offline' && account.customSkin
    }
    : account

  return <Dialog title="Профиль игрока" onClose={close}>
    <div className="profile-form">
      <div className="profile-preview">
        <div className="profile-avatar" aria-busy={pending === 'choose-avatar' || pending === 'reset-avatar'}><Avatar key={preview.name} account={preview} size={58} />
          <motion.button className="profile-avatar-upload" type="button" aria-label="Загрузить аватар" title="Загрузить аватар: PNG, JPEG или WebP, до 5 МБ"
            whileTap={tap} disabled={!!pending || !mediaEditable} onClick={() => void changeMedia('choose-avatar')}>
            {pending === 'choose-avatar'
              ? <motion.span className="profile-media-spinner" animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}><LoaderCircle size={15} /></motion.span>
              : <Camera size={15} />}
          </motion.button>
        </div>
        <div><strong>{preview.name}</strong><span className="profile-state"><i aria-hidden="true" />
          {mode === 'offline' ? 'Офлайн-профиль' : account.type === 'microsoft' ? 'Аккаунт Microsoft' : 'Текущий офлайн-профиль'}</span>
          <button className="settings-link profile-avatar-reset" type="button" disabled={!!pending || !mediaEditable || !account.customAvatar}
            onClick={() => void changeMedia('reset-avatar')}>Сбросить аватар</button>
        </div>
      </div>
      <section className="profile-skin settings-group" aria-labelledby="profile-skin-title" aria-busy={!!pending && ['choose-skin', 'reset-skin', 'skin-model'].includes(pending)}>
        <h3 id="profile-skin-title">Скин</h3>
        <div className="profile-skin-body">
          <div className="profile-skin-preview">
            {preview.skinUrl && failedSkin !== preview.skinUrl
              ? <img key={preview.skinUrl} src={preview.skinUrl} alt="Текстура скина Minecraft" onError={() => setFailedSkin(preview.skinUrl || '')} />
              : <span>Нет превью</span>}
          </div>
          <div className="settings-group">
            <div className="settings-actions">
              <motion.button className="button quiet" type="button" whileTap={tap} disabled={!!pending || !mediaEditable}
                onClick={() => void changeMedia('choose-skin')}><Upload size={15} />{pending === 'choose-skin' ? 'Загрузка…' : 'Загрузить скин (.png)'}</motion.button>
              <motion.button className="button quiet" type="button" whileTap={tap} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('reset-skin')}><RotateCcw size={14} />Сбросить</motion.button>
            </div>
            <div role="group" aria-label="Модель скина" aria-describedby="profile-skin-help" className="settings-segment profile-skin-model">
              <button type="button" aria-pressed={(preview.skinModel || 'classic') === 'classic'} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('skin-model', 'classic')}>Классическая</button>
              <button type="button" aria-pressed={preview.skinModel === 'slim'} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('skin-model', 'slim')}>Тонкая</button>
            </div>
            <p className="settings-hint" id="profile-skin-help">PNG 64×32 или 64×64, до 1 МБ. Модель определяется автоматически; её можно изменить.</p>
          </div>
        </div>
        <p className="settings-hint">{mode === 'offline'
          ? 'Скин увидят игроки с CustomSkinLoader; на обычных серверах отображается стандартный скин'
          : 'Скин Microsoft загружается в Minecraft Services.'}</p>
        {!isDesktop ? <p className="settings-hint">Загрузка аватара и скина доступна в настольном лаунчере.</p>
          : !mediaEditable && <p className="settings-hint">{mode !== account.type ? 'Сначала войдите в выбранный профиль.' : 'Сначала сохраните новый никнейм.'}</p>}
      </section>
      <div role="tablist" aria-label="Способ входа" className="settings-segment profile-tabs">
        <button type="button" role="tab" ref={offlineTab} id="profile-local-tab" aria-controls="profile-local-panel"
          aria-selected={mode === 'offline'} tabIndex={mode === 'offline' ? 0 : -1} disabled={!!pending} onKeyDown={navigateTabs}
          onClick={() => selectMode('offline')}><UserRound size={16} />Офлайн</button>
        <button type="button" role="tab" ref={onlineTab} id="profile-ms-tab" aria-controls="profile-ms-panel"
          aria-selected={mode === 'microsoft'} tabIndex={mode === 'microsoft' ? 0 : -1} disabled={!!pending} onKeyDown={navigateTabs}
          onClick={() => selectMode('microsoft')}><MicrosoftMark />Microsoft</button>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div role="tabpanel" id={mode === 'offline' ? 'profile-local-panel' : 'profile-ms-panel'}
          aria-labelledby={mode === 'offline' ? 'profile-local-tab' : 'profile-ms-tab'} key={mode}
          initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -3 }} transition={{ duration: 0.13 }}>
          {mode === 'offline'
            ? <form className="settings-group" noValidate onSubmit={saveOffline}>
              <label htmlFor="profile-name">Никнейм</label>
              <input id="profile-name" ref={nameInput} className="settings-control" type="text" autoComplete="off" spellCheck={false}
                value={name} aria-invalid={badName} aria-describedby="profile-name-help" maxLength={16} disabled={!!pending}
                onChange={event => { setName(event.target.value); setBadName(false); setError(''); setFeedback('') }} />
              <p className="settings-hint" id="profile-name-help">От 3 до 16 символов. Если свой аватар не выбран, голова скина загружается по нику.</p>
              <motion.button className="button primary profile-submit" type="submit" whileTap={tap} disabled={!!pending}>
                <Check size={16} />{pending === 'offline' ? 'Сохранение…' : 'Сохранить профиль'}
              </motion.button>
            </form>
            : account.type === 'microsoft' ? <div className="settings-group">
              <h3 className="profile-connected"><CheckCircle2 size={17} />Аккаунт подключён</h3>
              <p className="settings-hint">Игра запускается с профилем {account.name}.</p>
              <motion.button className="button quiet profile-submit" type="button" disabled={!!pending} whileTap={tap}
                onClick={() => void signOut()}><LogOut size={15} />{pending === 'signout' ? 'Выход…' : 'Выйти из аккаунта'}</motion.button>
            </div> : pending === 'signin' || pending === 'cancel' ? <div className="settings-group">
              {code ? <>
                <label htmlFor="profile-code">Код входа Microsoft</label>
                <div className="profile-code"><output id="profile-code">{code.userCode}</output>
                  <motion.button className="icon-button" type="button" whileTap={tap} disabled={pending === 'cancel'}
                    aria-label={copied ? 'Код скопирован' : 'Скопировать код'} title={copied ? 'Скопировано' : 'Скопировать код'}
                    onClick={() => void codeAction(true)}>{copied ? <Check size={18} /> : <Copy size={17} />}</motion.button>
                </div>
                <p className="settings-hint">Введите код в браузере. Он действует до {new Date(code.expiresAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.</p>
                <div className="settings-actions">
                  <motion.button className="button primary" type="button" disabled={pending === 'cancel'} whileTap={tap}
                    onClick={() => void codeAction(false)}><ExternalLink size={15} />Открыть Microsoft</motion.button>
                  <motion.button className="button quiet" type="button" disabled={pending === 'cancel'} whileTap={tap}
                    onClick={() => void cancel()}>Отменить</motion.button>
                </div>
              </> : <div className="profile-pending" role="status">
                <motion.span animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}><LoaderCircle size={17} /></motion.span>
                <span>{pending === 'cancel' ? 'Отменяем вход…' : 'Получаем код Microsoft…'}</span>
                <button className="settings-link" type="button" disabled={pending === 'cancel'} onClick={() => void cancel()}>Отменить</button>
              </div>}
            </div> : <div className="settings-group">
              <h3>Вход через Microsoft</h3>
              <p className="settings-hint">Используйте аккаунт с Minecraft Java Edition. Подтверждение входа откроется в браузере.</p>
              <motion.button className="button primary profile-submit" type="button" whileTap={tap} disabled={!!pending} onClick={() => void signIn()}>
                <MicrosoftMark />Войти с Microsoft<ArrowUpRight size={16} /></motion.button>
              {(!settings.microsoftClientId || error) && <button type="button" className="settings-link profile-configure"
                onClick={() => { onClose(); onSettings() }}>Настроить Client ID</button>}
            </div>}
        </motion.div>
      </AnimatePresence>
      {error && <div className="settings-feedback error" role="alert"><AlertCircle size={16} />{error}</div>}
      {feedback && !error && <div className="settings-feedback" role="status"><CheckCircle2 size={16} />{feedback}</div>}
    </div>
  </Dialog>
}
```


### src/components/ui.tsx

```tsx
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Box, Cog, FlaskConical, Package, Footprints, Volume2, BookOpen, X } from 'lucide-react'
import { motion } from 'framer-motion'
import type { Account, Pack, PackStatus } from '../types'

const asset = (name: string) => './art/' + name + '.png'
export function Avatar({ account, size = 38 }: { account: Account; size?: number }) {
  const [failed, setFailed] = useState('')
  const [loaded, setLoaded] = useState('')
  const remote = account.avatarUrl && failed !== account.avatarUrl
  return <span className="avatar" style={{ width: size, height: size }}>
    <img alt="" src={asset('player')} />
    {remote && <img alt="" className="skin-face" src={account.avatarUrl} style={{ opacity: loaded === account.avatarUrl ? 1 : 0, imageRendering: account.customAvatar ? 'auto' : 'pixelated' }}
      onLoad={() => setLoaded(account.avatarUrl || '')} onError={() => setFailed(account.avatarUrl || '')} />}
  </span>
}
export function ModIcon({ name, size = 42 }: { name: string; size?: number }) {
  const lower = name.toLowerCase()
  const graphic = lower.includes('sodium') ? 'sodium' : lower.includes('iris') ? 'iris' : lower.includes('fabric') ? 'fabric' : ''
  const Icon = lower.includes('create') ? Cog : lower.includes('lithium') ? FlaskConical : lower.includes('footsteps') ? Footprints :
    lower.includes('sound') ? Volume2 : lower.includes('enough') ? BookOpen : Package
  return <span className={'mod-picture ' + (graphic || 'mod-other')} style={{ width: size, height: size }}>
    {graphic ? <img src={asset(graphic)} alt="" /> : <Icon size={size * .51} strokeWidth={1.65} />}
  </span>
}
export const modRole = (name: string) => {
  const roles: Record<string, string> = {'Fabric API':'Библиотека модов', Sodium:'Производительность', Iris:'Поддержка шейдеров',
    Create:'Механизмы', 'Just Enough Items':'Рецепты предметов', Lithium:'Оптимизация', 'Presence Footsteps':'Звуки шагов',
    'Sound Physics Remastered':'Акустика мира', CustomSkinLoader:'Скины по нику'}
  return roles[name] || 'Мод сборки'
}
export const statusText: Record<PackStatus, string> = { installed: 'Установлено', update: 'Доступно обновление', available: 'К установке' }
export function Status({ value }: { value: PackStatus }) {
  return <span className={'pack-status ' + value}><i />{statusText[value]}</span>
}
export function Artwork({ pack, className }: { pack: Pick<Pack, 'bannerUrl'>; className?: string }) {
  const fallback = asset('amethyst-horizons')
  const [failed, setFailed] = useState<typeof pack>()
  const src = pack.bannerUrl && failed !== pack ? pack.bannerUrl : fallback
  return <img className={className} src={src} alt="" draggable={false} onError={() => { if (src !== fallback) setFailed(pack) }} />
}
export function Dialog({ title, description, onClose, children, wide = false }: {
  title: string; description?: string; onClose: () => void; children: ReactNode; wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  const heading = useId()
  const summary = useId()
  useEffect(() => { close.current = onClose }, [onClose])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const panel = ref.current
    const selector = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]'
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(selector) || []).filter(el => el.getClientRects().length)
    const frame = requestAnimationFrame(() => (panel?.querySelector<HTMLElement>('[data-initial-focus]') || focusables()[0] || panel)?.focus())
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return }
      if (event.key !== 'Tab') return
      const list = focusables()
      if (!list.length) { event.preventDefault(); panel?.focus(); return }
      const first = list[0], last = list[list.length - 1]
      if (event.shiftKey && (document.activeElement === first || !panel?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && (document.activeElement === last || !panel?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', onKey); if (previous?.isConnected) previous.focus() }
  }, [])
  return createPortal(<motion.div className="dialog-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <motion.div className={'dialog panel' + (wide ? ' wide' : '')} ref={ref} role="dialog" aria-modal="true" aria-labelledby={heading}
      aria-describedby={description ? summary : undefined} tabIndex={-1} initial={{ y: 12, scale: .985 }} animate={{ y: 0, scale: 1 }}
      exit={{ y: 8, scale: .985 }} transition={{ duration: .17 }}>
      <header className="dialog-header"><h2 id={heading}>{title}</h2>
        <motion.button type="button" className="icon-button" aria-label="Закрыть" whileTap={{ scale: .94 }} onClick={onClose}><X size={18} /></motion.button></header>
      {description && <p id={summary} className="dialog-description">{description}</p>}
      {children}
    </motion.div>
  </motion.div>, document.body)
}
export function Version({ value }: { value: string }) {
  return <span className="version"><Box size={13} strokeWidth={1.8} />{value}</span>
}
```


### src/components/settings.css

```css
.settings-page {
  width: 100%;
  min-width: 0;
  container-type: inline-size;
}

.settings-heading,
.settings-label-row,
.settings-actions,
.profile-pending,
.profile-preview,
.profile-connected {
  display: flex;
  align-items: center;
}

.settings-heading {
  justify-content: space-between;
  gap: 18px;
}

.settings-page > .settings-feedback { margin: 0 0 16px; }
.settings-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.settings-grid,
.settings-connection-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.settings-grid { min-inline-size: 0; padding: 0; border: 0; margin: 0; }

.settings-card,
.settings-directory {
  min-width: 0;
  border: 1px solid var(--line, #30303a);
  border-radius: 14px;
  background: var(--panel, #15151b);
}
.settings-card { padding: clamp(18px, 2vw, 25px); }
.settings-connections { grid-column: 1 / -1; }
.settings-connection-grid { column-gap: 28px; }
.settings-card h2,
.settings-card h3,
.profile-form h3 { margin: 0; color: var(--ink, #f4f2f8); }
.settings-card h2 {
  display: flex;
  align-items: center;
  gap: 11px;
  margin-bottom: 22px;
  font-size: 17px;
  line-height: 1.35;
  font-weight: 650;
  letter-spacing: -0.035em;
}
.settings-title-icon {
  width: 33px;
  height: 33px;
  flex: 0 0 33px;
  display: inline-grid;
  place-items: center;
  color: #b998ff;
  background: #a279ff13;
  border: 1px solid #a57bff27;
  border-radius: 9px;
}
.settings-group {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 9px;
  min-width: 0;
}
.settings-label-row { justify-content: space-between; gap: 8px; }
.settings-group > label,
.settings-label,
.settings-label-row > label,
.settings-group h3 {
  color: var(--ink, #f3f1f7);
  font-size: 13px;
  font-weight: 570;
  line-height: 1.4;
}
.settings-label-row output {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  min-width: 54px;
  justify-content: center;
  border: 1px solid #a479fa38;
  border-radius: 7px;
  color: #ceb8ff;
  background: #a176fe13;
  padding: 3px 8px;
  font-size: 16px;
  line-height: 1.4;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.settings-label-row output span { font-size: 11px; font-weight: 550; }
.settings-range {
  appearance: none;
  -webkit-appearance: none;
  height: 6px;
  width: 100%;
  min-width: 0;
  margin: 12px 0 2px;
  border: 0;
  border-radius: 20px;
  background: linear-gradient(to right, #a17af5 var(--range-progress), #33313d var(--range-progress));
  cursor: pointer;
}
.settings-range::-webkit-slider-thumb {
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 3px solid #d1bafa;
  background: #9967ef;
  box-shadow: 0 0 0 4px #ad75ff1c;
}
.settings-range::-moz-range-thumb { width: 11px; height: 11px; border: 3px solid #d1bafa; border-radius: 50%; background: #9967ef; }
.settings-range-labels { display: flex; justify-content: space-between; color: var(--muted, #aaa4b4); font-size: 11px; }
.settings-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--muted, #aaa4b4); }
.settings-rule { border-top: 1px solid var(--line, #30303a); padding-top: 18px; margin-top: 20px; }

.settings-control {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 39px;
  border: 1px solid var(--line, #36343e);
  border-radius: 8px;
  background: #0b0b0f99;
  color: var(--ink, #f3f1f7);
  padding: 8px 11px;
  outline: none;
  font: inherit;
  font-size: 13px;
  color-scheme: dark;
}
.settings-control:focus,
.settings-range:focus-visible { outline: 2px solid #ac89feaa; outline-offset: 2px; }
.settings-control::placeholder { color: #888391; opacity: 1; }
.settings-control[aria-invalid="true"] { border-color: #dc8499; }
.settings-control:disabled { opacity: .65; }
.settings-mono,
.settings-feedback code,
.profile-code output { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
textarea.settings-control { resize: vertical; min-height: 65px; margin-top: 10px; }
.settings-resolution {
  display: grid;
  align-items: end;
  gap: 10px;
}
.settings-resolution { grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); }
.settings-resolution > span { padding-bottom: 9px; color: var(--muted, #aaa4b4); }
.settings-resolution label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--muted, #aaa4b4);
  font-size: 12px;
}
.settings-input-action { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 7px; }
.settings-input-action .icon-button,
.profile-code .icon-button {
  width: 39px;
  height: 39px;
  display: inline-grid;
  place-items: center;
  color: var(--ink, #f3f1f7);
  background: #8e859912;
  border: 1px solid var(--line, #36343e);
  border-radius: 8px;
}
.settings-segment {
  display: inline-flex;
  gap: 3px;
  padding: 3px;
  background: #08080c88;
  border: 1px solid var(--line, #36343e);
  border-radius: 9px;
}
.settings-segment button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--muted, #aaa4b4);
  padding: 4px 7px;
  font: inherit;
  font-weight: 550;
  font-size: 11px;
  cursor: pointer;
}
.settings-segment button:is([aria-pressed="true"], [aria-selected="true"]) {
  color: #ede0ff;
  border-color: #b094ff32;
  background: #8865c429;
}
.settings-actions { flex-wrap: wrap; gap: 8px; margin-top: 3px; }
.settings-actions .button { min-height: 34px; font-size: 12px; }
.settings-link,
.settings-detail-toggle,
.settings-disclosure {
  background: transparent;
  border: 0;
  font: inherit;
  cursor: pointer;
}
.settings-link { color: #ba9af5; font-size: 12px; font-weight: 520; padding: 2px 0; }
.settings-link:hover { text-decoration: underline; }
.settings-detail-toggle,
.settings-disclosure { display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; color: var(--ink, #f4f2f8); }
.settings-detail-toggle { padding: 0; color: var(--muted, #aaa4b4); font-size: 13px; }
.settings-detail-toggle > span,
.settings-chevron { margin-left: auto; display: inline-flex; }
.settings-feedback { display: flex; align-items: flex-start; gap: 8px; padding: 10px 11px; border: 1px solid #9980c62d; border-radius: 8px; color: #c8b9de; background: #9368dc0c; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.settings-feedback svg { flex-shrink: 0; margin-top: 1px; }
.settings-feedback code { display: block; margin-top: 3px; color: var(--muted, #aaa4b4); font-size: 11px; }
.settings-feedback.error { color: #efb5c0; border-color: #b660762f; background: #bc587010; }
.settings-feedback .settings-link { display: block; margin-top: 4px; }
.settings-java-progress { color: var(--muted, #aaa4b4); font-size: 12px; }
.settings-java-progress > div:first-child { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.settings-java-progress b { color: #c9aafa; font-variant-numeric: tabular-nums; }
.settings-track { height: 4px; border-radius: 8px; background: #322c3d; overflow: hidden; margin: 6px 0; }
.settings-track i { display: block; height: 100%; background: #aa7ffa; border-radius: inherit; }
.settings-directory { margin-top: 16px; }
.settings-disclosure { padding: 15px 22px; font-size: 14px; font-weight: 570; }
.settings-collapse { overflow: hidden; }
.settings-version-body { padding: 0 22px 18px; }
.settings-page button:disabled,
.profile-form button:disabled { opacity: .48; cursor: default; }

.profile-form { display: grid; gap: 18px; }
.profile-preview {
  gap: 15px;
  padding: 17px 18px;
  border: 1px solid #ae80ff33;
  border-radius: 11px;
  background: radial-gradient(ellipse at 0% 70%, #7751be35, transparent 70%), #211b2e5c;
}
.profile-preview > div { min-width: 0; }
.profile-avatar { position: relative; display: grid; flex: 0 0 auto; place-items: center; border-radius: 10px; overflow: hidden; box-shadow: 0 2px 12px #0004; }
.profile-avatar-upload {
  position: absolute;
  right: 0;
  bottom: 0;
  display: grid;
  place-items: center;
  width: 29px;
  height: 26px;
  padding: 0;
  border: 1px solid #d0b3ff66;
  border-radius: 8px 0 0 0;
  color: #f3eaff;
  background: #21182fe8;
  cursor: pointer;
}
.profile-avatar-upload:focus-visible { outline: 2px solid #d5b9ff; outline-offset: -3px; }
.profile-media-spinner { display: inline-flex; }
.profile-avatar-reset { margin-top: 6px; }
.profile-skin { padding: 14px; border: 1px solid var(--line, #30303a); border-radius: 11px; background: #11101666; }
.profile-skin-body { display: flex; align-items: flex-start; gap: 14px; }
.profile-skin-preview {
  display: grid;
  place-items: center;
  width: 128px;
  height: 128px;
  flex: 0 0 128px;
  border: 1px solid var(--line, #30303a);
  border-radius: 8px;
  overflow: hidden;
  background-color: #15131c;
  background-image: conic-gradient(#211e2a 25%, transparent 0 50%, #211e2a 0 75%, transparent 0);
  background-size: 16px 16px;
  color: var(--muted, #aaa4b4);
  font-size: 11px;
}
.profile-skin-preview img { display: block; width: 100%; height: 100%; object-fit: contain; image-rendering: pixelated; }
.profile-skin-body > .settings-group { flex: 1; }
.profile-skin-model { align-self: flex-start; flex-wrap: wrap; }
.profile-skin-model button { min-height: 29px; }
@media (max-width: 480px) {
  .profile-skin-body { flex-wrap: wrap; }
  .profile-skin-body > .settings-group { flex-basis: 100%; }
}
.profile-preview strong { display: block; color: var(--ink, #f3f1f7); overflow-wrap: anywhere; font-size: 22px; font-weight: 660; letter-spacing: -.045em; }
.profile-state { display: flex; align-items: center; gap: 6px; margin-top: 3px; color: #bab0ca; font-size: 12px; }
.profile-state i { width: 6px; height: 6px; border-radius: 50%; background: #b896f8; }
.profile-tabs { display: flex; }
.profile-tabs button { flex: 1; min-height: 34px; font-size: 13px; }
.profile-microsoft-mark { display: inline-grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; width: 13px; height: 13px; gap: 1px; flex: 0 0 13px; }
.profile-microsoft-mark i:nth-child(1) { background: #f25022; }
.profile-microsoft-mark i:nth-child(2) { background: #7fba00; }
.profile-microsoft-mark i:nth-child(3) { background: #00a4ef; }
.profile-microsoft-mark i:nth-child(4) { background: #ffb900; }
.profile-submit { align-self: stretch; justify-content: center; margin-top: 7px; }
.profile-configure { align-self: flex-start; }
.profile-connected { gap: 7px; }
.profile-connected svg { color: #93cca9; }
.profile-pending { gap: 9px; font-size: 13px; color: var(--muted, #aaa4b4); }
.profile-pending > span:first-child { display: inline-flex; }
.profile-pending .settings-link { margin-left: auto; }
.profile-code { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 10px 9px 15px; border: 1px solid #af91eb3b; border-radius: 9px; background: #8e68c91c; }
.profile-code output { font-size: 22px; letter-spacing: .1em; color: #e2caff; user-select: all; }

@container (max-width: 690px) {
  .settings-grid, .settings-connection-grid { grid-template-columns: minmax(0, 1fr); }
  .settings-connections { grid-column: auto; }
}
@container (max-width: 420px) {
  .settings-heading { align-items: flex-start; }
  .settings-heading .button { padding-inline: 9px; }
  .settings-heading .button > svg { display: none; }
  .settings-card { padding: 16px; }
}
```


### electron/profile.test.cjs

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { deflateSync } = require('node:zlib');
const { createStore } = require('./state.cjs');
const { AccountManager, offlineProfile } = require('./account.cjs');
const { validateSkin, decodePng, prepareSkin, makeAvatar, prepareAvatar } = require('./profile-images.cjs');
const { ProfileManager, mergeCslConfig, validateNickname, uploadSkin } = require('./profile.cjs');

// Fixtures use a separate PNG encoder so validation is tested against actual
// image bytes rather than the production encoder's own output.
function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type, bytes) {
  const payload = Buffer.concat([Buffer.from(type), bytes]);
  const result = Buffer.alloc(bytes.length + 12);
  result.writeUInt32BE(bytes.length);
  payload.copy(result, 4);
  result.writeUInt32BE(crc32(payload), result.length - 4);
  return result;
}

function fixture(width = 64, height = 64, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rgba = pixels ? pixels(x, y) : [x * 3, y * 3, (x + y) % 256, 255];
      Buffer.from(rgba).copy(raw, y * (width * 4 + 1) + 1 + x * 4);
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function pixel(image, x, y) {
  return [...image.pixels.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const distances = [Math.abs(estimate - left), Math.abs(estimate - above), Math.abs(estimate - upperLeft)];
  return distances[0] <= distances[1] && distances[0] <= distances[2] ? left : distances[1] <= distances[2] ? above : upperLeft;
}

function filteredFixture(interlace) {
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  header[12] = interlace ? 1 : 0;
  const passes = interlace ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const lines = [];
  const color = (x, y) => [x * 3, y * 3, x ^ y, (x * y) % 256];
  for (const [startX, startY, stepX, stepY] of passes) {
    let previous;
    for (let y = startY, line = 0; y < size; y += stepY, line++) {
      const row = Buffer.from(Array.from({ length: Math.ceil((size - startX) / stepX) }, (_, x) => color(startX + x * stepX, y)).flat());
      const filter = line % 5;
      const encoded = Buffer.alloc(row.length + 1);
      encoded[0] = filter;
      for (let i = 0; i < row.length; i++) {
        const left = i >= 4 ? row[i - 4] : 0;
        const above = previous?.[i] || 0;
        const upperLeft = i >= 4 ? previous?.[i - 4] || 0 : 0;
        const predictor = [0, left, above, Math.floor((left + above) / 2), paeth(left, above, upperLeft)][filter];
        encoded[i + 1] = (row[i] - predictor + 256) % 256;
      }
      lines.push(encoded);
      previous = row;
    }
  }
  return { bytes: Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(lines))), chunk('IEND', Buffer.alloc(0))]), color };
}

async function tempDirectory(t) {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'obsidian-profile-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), parent);
    assert.match(path.basename(dir), /^obsidian-profile-test-/);
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function managerFixture(t) {
  const dir = await tempDirectory(t);
  const store = await createStore(dir);
  const accounts = new AccountManager(store, { isEncryptionAvailable: () => false });
  const profiles = new ProfileManager({ userDir: dir, store, accounts,
    getInstallDir: () => store.read().settings.installDir });
  accounts.profiles = profiles;
  await accounts.setOffline('Player42');
  return { dir, store, accounts, profiles };
}

async function cslInstance(installDir, id, renamed = false) {
  const root = path.join(installDir, 'instances', id);
  await fs.mkdir(path.join(root, 'mods'), { recursive: true });
  const AdmZip = require('adm-zip');
  const archive = new AdmZip();
  archive.addFile('customskinloader/CustomSkinLoader.class', Buffer.from('test fixture; never executed'));
  await fs.writeFile(path.join(root, 'mods', renamed ? 'renamed-mod.jar' : 'CustomSkinLoader.jar'), archive.toBuffer());
  return root;
}

test('skins accept actual 64×32 and 64×64 PNGs and reject other dimensions, disguised JPEG and oversized files', async t => {
  assert.deepEqual(validateSkin(fixture(64, 32)), { width: 64, height: 32 });
  assert.deepEqual(validateSkin(fixture(64, 64)), { width: 64, height: 64 });
  assert.throws(() => validateSkin(fixture(128, 128)));
  const dir = await tempDirectory(t);
  const disguised = path.join(dir, 'skin.png');
  await fs.writeFile(disguised, Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex'));
  const disguisedBytes = await fs.readFile(disguised);
  assert.throws(() => validateSkin(disguisedBytes));
  assert.throws(() => validateSkin(Buffer.concat([fixture(), Buffer.alloc(1024 * 1024)])));
  assert.throws(() => validateSkin(fixture().subarray(0, 45)));
  const corrupted = Buffer.from(fixture());
  corrupted[corrupted.length - 1] ^= 1;
  assert.throws(() => validateSkin(corrupted));
});

test('legacy conversion preserves upper-half colors and mirrors all six faces of both left limbs', () => {
  const original = fixture(64, 32);
  const source = decodePng(original);
  const skin = prepareSkin(original);
  assert.deepEqual(skin.original, original);
  assert.equal(skin.model, 'classic');
  assert.deepEqual(validateSkin(skin.bytes), { width: 64, height: 64 });
  const modern = decodePng(skin.bytes);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    assert.deepEqual(pixel(modern, x, y).slice(0, 3), pixel(source, x, y).slice(0, 3));
  }
  const faces = [
    [4, 16, 20, 48, 4, 4], [8, 16, 24, 48, 4, 4],
    [0, 20, 24, 52, 4, 12], [4, 20, 20, 52, 4, 12],
    [8, 20, 16, 52, 4, 12], [12, 20, 28, 52, 4, 12],
    [44, 16, 36, 48, 4, 4], [48, 16, 40, 48, 4, 4],
    [40, 20, 40, 52, 4, 12], [44, 20, 36, 52, 4, 12],
    [48, 20, 32, 52, 4, 12], [52, 20, 44, 52, 4, 12],
  ];
  for (const [sx, sy, dx, dy, width, height] of faces) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      assert.deepEqual(pixel(modern, dx + x, dy + y), pixel(source, sx + width - x - 1, sy + y));
    }
  }
  assert.deepEqual(pixel(modern, 0, 32), [0, 0, 0, 0]);
  assert.deepEqual(pixel(modern, 63, 63), [0, 0, 0, 0]);
  assert.deepEqual(pixel(modern, 36, 52), [141, 60, 67, 255]);
  assert.deepEqual(pixel(modern, 20, 52), [21, 60, 27, 255]);
  assert.equal(pixel(modern, 40, 8)[3], 0);
  assert.equal(pixel(modern, 40, 20)[3], 255);
});

test('legacy alpha follows vanilla: opaque old overlays are cleared, intentional hats and base colors survive', () => {
  const intentional = prepareSkin(fixture(64, 32, (x, y) => [x, y, 70, x === 32 && y === 0 ? 0 : 180]));
  const modern = decodePng(intentional.bytes);
  assert.deepEqual(pixel(modern, 40, 8), [40, 8, 70, 180]);
  assert.deepEqual(pixel(modern, 8, 8), [8, 8, 70, 255]);
  assert.deepEqual(pixel(modern, 36, 52), [47, 20, 70, 255]);
  assert.deepEqual(pixel(modern, 0, 40), [0, 0, 0, 0]);
});

test('modern skin bytes remain unchanged and arm transparency selects classic or slim', () => {
  const classic = fixture();
  const prepared = prepareSkin(classic);
  assert.deepEqual(prepared.bytes, classic);
  assert.deepEqual(prepared.original, classic);
  assert.equal(prepared.model, 'classic');
  const slim = fixture(64, 64, (x, y) => [x, y, 100,
    (x >= 50 && x < 52 && y >= 16 && y < 20) || (x >= 54 && x < 56 && y >= 20 && y < 32) ||
    (x >= 42 && x < 44 && y >= 48 && y < 52) || (x >= 46 && x < 48 && y >= 52) ? 0 : 255]);
  assert.equal(prepareSkin(slim).model, 'slim');
  assert.deepEqual(prepareSkin(slim).bytes, slim);
  const partial = decodePng(slim);
  partial.pixels[(20 * 64 + 54) * 4 + 3] = 1;
  const nearSlim = fixture(64, 64, (x, y) => pixel(partial, x, y));
  assert.equal(prepareSkin(nearSlim).model, 'classic');
});

test('PNG decoding handles every row filter and Adam7 without changing skin pixels', () => {
  for (const interlace of [false, true]) {
    const { bytes, color } = filteredFixture(interlace);
    assert.deepEqual(validateSkin(bytes), { width: 64, height: 64 });
    const image = decodePng(bytes);
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) assert.deepEqual(pixel(image, x, y), color(x, y));
    assert.deepEqual(prepareSkin(bytes).bytes, bytes);
  }
});

test('indexed two-bit PNG palettes preserve transparency and exact colors', () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64);
  header.writeUInt32BE(64, 4);
  header[8] = 2;
  header[9] = 3;
  const rows = Buffer.alloc(64 * 17);
  for (let y = 0; y < 64; y++) rows.fill(0x1b, y * 17 + 1, (y + 1) * 17);
  const colors = [[255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 0], [50, 60, 70, 255]];
  const bytes = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('PLTE', Buffer.from(colors.flatMap(rgba => rgba.slice(0, 3)))),
    chunk('tRNS', Buffer.from(colors.map(rgba => rgba[3]))),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
  assert.deepEqual(validateSkin(bytes), { width: 64, height: 64 });
  const image = decodePng(bytes);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) assert.deepEqual(pixel(image, x, y), colors[x % 4]);
});

test('avatar processing validates content, crops the center and resizes with nativeImage to 128×128', () => {
  const calls = [];
  const finalPng = fixture(128, 128, () => [20, 40, 60, 255]);
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 320, height: 160 }),
    crop: rect => { calls.push(['crop', rect]); return image; },
    resize: options => { calls.push(['resize', options]); return image; },
    toPNG: () => finalPng,
  };
  const decoder = { createFromBuffer: bytes => { calls.push(['decode', bytes.length]); return image; } };
  const input = fixture();
  assert.deepEqual(makeAvatar(input, decoder), finalPng);
  assert.deepEqual(calls, [['decode', input.length], ['crop', { x: 80, y: 0, width: 160, height: 160 }],
    ['resize', { width: 128, height: 128, quality: 'best' }]]);
  assert.throws(() => makeAvatar(Buffer.from('not an image'), decoder));
  assert.throws(() => makeAvatar(Buffer.alloc(5 * 1024 * 1024 + 1), decoder));
  assert.equal(calls.length, 3);
});

test('avatar JPEG and WebP signatures are accepted by content and WebP uses a raster-only conversion before nativeImage', async () => {
  const finalPng = fixture(128, 128, () => [10, 20, 30, 255]);
  const decoded = [];
  const image = { isEmpty: () => false, getSize: () => ({ width: 128, height: 128 }),
    crop: () => image, resize: () => image, toPNG: () => finalPng };
  const decoder = { createFromBuffer: bytes => { decoded.push(bytes); return image; } };
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
  assert.deepEqual(await prepareAvatar(jpeg, decoder), finalPng);
  assert.deepEqual(decoded.pop(), jpeg);
  const webp = Buffer.alloc(20);
  webp.write('RIFF'); webp.writeUInt32LE(12, 4); webp.write('WEBPVP8 ', 8);
  let converted = 0;
  assert.deepEqual(await prepareAvatar(webp, decoder, async input => {
    assert.deepEqual(input, webp);
    converted++;
    return finalPng;
  }), finalPng);
  assert.equal(converted, 1);
  assert.deepEqual(decoded.pop(), finalPng);
  const invalid = Buffer.from(webp);
  invalid.write('NOPE', 8);
  await assert.rejects(prepareAvatar(invalid, decoder, async () => { throw new Error('should not decode'); }), /PNG, JPEG или WebP/);
  assert.equal(decoded.length, 0);
  await assert.rejects(prepareAvatar(webp, decoder, async () => { throw new Error('decode failed'); }), /Не удалось прочитать аватар/);
});

test('a noisy avatar remains 128×128 with its alpha and a data URL no larger than 64 KiB', () => {
  let seed = 123456789;
  const colors = [];
  for (let index = 0; index < 128 * 128 * 4; index++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    colors.push(seed & 255);
  }
  const noisy = fixture(128, 128, (x, y) => colors.slice((y * 128 + x) * 4, (y * 128 + x) * 4 + 4));
  const image = {
    isEmpty: () => false, getSize: () => ({ width: 128, height: 128 }),
    crop: () => image, resize: () => image, toPNG: () => noisy,
  };
  const result = makeAvatar(noisy, { createFromBuffer: () => image });
  const decoded = decodePng(result);
  assert.equal(decoded.width, 128);
  assert.equal(decoded.height, 128);
  assert.ok(Buffer.byteLength('data:image/png;base64,' + result.toString('base64')) <= 64 * 1024);
  for (let index = 3; index < colors.length; index += 4) assert.equal(decoded.pixels[index], colors[index]);
});

test('CustomSkinLoader merge is idempotent and preserves foreign configuration and LocalSkin properties', () => {
  const foreign = { name: 'Private server', type: 'CustomSkinAPI', root: 'https://example.invalid/skins/', enabled: true };
  const local = { name: 'LocalSkin', type: 'Legacy', skin: './old-skins/{USERNAME}.png', cape: './capes/{USERNAME}.png', customFlag: 17 };
  const original = { enable: true, customRoot: { nested: ['keep', 42] }, loadlist: [foreign, local] };
  const snapshot = structuredClone(original);
  const merged = mergeCslConfig(original);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(merged.customRoot, original.customRoot);
  assert.equal(merged.enable, true);
  assert.equal(merged.loadlist[0].name, 'LocalSkin');
  assert.equal(merged.loadlist[0].type, 'Legacy');
  assert.equal(merged.loadlist[0].skin, 'LocalSkin/skins/{USERNAME}.png');
  assert.equal(merged.loadlist[0].cape, local.cape);
  assert.equal(merged.loadlist[0].customFlag, 17);
  assert.deepEqual(merged.loadlist.find(row => row.name === foreign.name), foreign);
  assert.deepEqual(mergeCslConfig(merged), merged);
  const added = mergeCslConfig({ extra: 'preserve', loadlist: [foreign] });
  assert.equal(added.loadlist.filter(row => row.name === 'LocalSkin').length, 1);
  assert.equal(added.extra, 'preserve');
  assert.deepEqual(mergeCslConfig(added), added);
});

test('old launcher state loads without profiles and profile metadata is written atomically', async t => {
  const dir = await tempDirectory(t);
  const filename = path.join(dir, 'launcher-state.json');
  await fs.writeFile(filename, JSON.stringify({ version: 1, settings: {}, account: { offlineName: 'Player42', vault: null } }));
  const store = await createStore(dir);
  const accounts = new AccountManager(store, { isEncryptionAvailable: () => false });
  assert.equal(accounts.public().name, 'Player42');
  const uuid = offlineProfile('Player42').uuid;
  const metadata = { avatar: 'avatar.png', skin: { model: 'classic', sha1: 'a'.repeat(40), updatedAt: 123456 } };
  const rename = fs.rename.bind(fs);
  let atomicRename = false;
  const watcher = t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === filename) {
      assert.equal(path.dirname(source), dir);
      assert.match(path.basename(source), /^\.launcher-state-.+\.tmp$/);
      const staged = JSON.parse(await fs.readFile(source, 'utf8'));
      assert.deepEqual(staged.account.profiles[uuid], metadata);
      assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).account.profiles, undefined);
      atomicRename = true;
    }
    return rename(source, destination);
  });
  await store.update(old => ({ ...old, account: { ...old.account, profiles: { [uuid]: metadata } } }));
  watcher.mock.restore();
  assert.equal(atomicRename, true);
  await accounts.setOffline('Player42');
  const restored = await createStore(dir);
  assert.deepEqual(restored.read().account.profiles[uuid], metadata);
  assert.equal(restored.read().version, 1);
  assert.deepEqual((await fs.readdir(dir)).filter(name => name.endsWith('.tmp')), []);
});

test('a failed atomic rename leaves both persisted state and memory unchanged and cleans temporary files', async t => {
  const dir = await tempDirectory(t);
  const filename = path.join(dir, 'launcher-state.json');
  const store = await createStore(dir);
  await store.update(old => ({ ...old, account: { offlineName: 'Player42', vault: null } }));
  const previous = await fs.readFile(filename, 'utf8');
  const before = structuredClone(store.read());
  const rename = fs.rename.bind(fs);
  const failure = t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === filename) throw Object.assign(new Error('test rename denied'), { code: 'EACCES' });
    return rename(source, destination);
  });
  await assert.rejects(store.update(old => ({ ...old, account: { ...old.account, profiles: {} } })), /test rename denied/);
  failure.mock.restore();
  assert.deepEqual(store.read(), before);
  assert.equal(await fs.readFile(filename, 'utf8'), previous);
  assert.deepEqual((await fs.readdir(dir)).filter(name => name.endsWith('.tmp')), []);
  await store.update(old => ({ ...old, account: { ...old.account, profiles: {} } }));
  assert.deepEqual((await createStore(dir)).read().account.profiles, {});
});

test('skin filenames only accept validated Minecraft nicknames', () => {
  for (const name of ['../Steve', 'Steve Smith', 'ab', 'abcdefghijklmnopq', 'Steve.png', 'Steve/../../x', 'Steve\\x', ' Steve', null, undefined]) {
    assert.throws(() => validateNickname(name));
  }
  for (const name of ['Steve', 'Player_42', 'aB3', 'abcdefghijklmnop']) assert.doesNotThrow(() => validateNickname(name));
});

test('offline skin is copied to CSL instances on every sync, preserves the original and can be reset', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  const installDir = store.read().settings.installDir;
  const root = await cslInstance(installDir, 'first');
  const second = await cslInstance(installDir, 'second', true);
  const withoutCsl = path.join(installDir, 'instances', 'vanilla');
  await fs.mkdir(path.join(withoutCsl, 'mods'), { recursive: true });
  const configFile = path.join(root, 'CustomSkinLoader', 'CustomSkinLoader.json');
  await fs.mkdir(path.dirname(configFile));
  const other = { customOption: { keep: true }, loadlist: [{ name: 'Remote', type: 'CustomSkinAPI', root: 'https://example.invalid/' }] };
  await fs.writeFile(configFile, JSON.stringify(other));
  const original = fixture(64, 32);
  const next = await profiles.applySkin(profiles.snapshot(), original, 'classic');
  const storage = path.join(dir, 'profiles', next.uuid, 'skin.png');
  assert.deepEqual(await fs.readFile(storage), original);
  const cslFile = instance => path.join(instance, 'CustomSkinLoader', 'LocalSkin', 'skins', 'Player42.png');
  for (const instance of [root, second]) {
    assert.deepEqual(validateSkin(await fs.readFile(cslFile(instance))), { width: 64, height: 64 });
  }
  await assert.rejects(fs.stat(path.join(withoutCsl, 'CustomSkinLoader')), { code: 'ENOENT' });
  const configured = JSON.parse(await fs.readFile(configFile, 'utf8'));
  assert.deepEqual(configured.customOption, other.customOption);
  assert.deepEqual(configured.loadlist[1], other.loadlist[0]);
  await fs.rm(cslFile(root));
  await profiles.syncOffline(accounts.public());
  assert.deepEqual(validateSkin(await fs.readFile(cslFile(root))), { width: 64, height: 64 });
  assert.deepEqual(JSON.parse(await fs.readFile(configFile, 'utf8')), configured);
  await profiles.setSkinModel('slim');
  assert.equal(prepareSkin(await fs.readFile(cslFile(root))).model, 'slim');
  assert.deepEqual(await fs.readFile(storage), original);
  assert.equal(accounts.public().skinModel, 'slim');
  const reset = await profiles.resetSkin();
  assert.equal(reset.customSkin, undefined);
  assert.match(reset.skinUrl, /^https:\/\/mc-heads\.net\//);
  await assert.rejects(fs.stat(cslFile(root)), { code: 'ENOENT' });
  await assert.rejects(fs.stat(storage), { code: 'ENOENT' });
});

test('launching without a custom skin and resetting preserves independently managed LocalSkin files', async t => {
  const { store, accounts, profiles } = await managerFixture(t);
  const instance = await cslInstance(store.read().settings.installDir, 'manual-skin');
  const skins = path.join(instance, 'CustomSkinLoader', 'LocalSkin', 'skins');
  await fs.mkdir(skins, { recursive: true });
  const file = path.join(skins, 'Player42.png');
  const manual = fixture(64, 64, () => [255, 100, 50, 255]);
  await fs.writeFile(file, manual);
  await profiles.syncOffline(accounts.public());
  assert.deepEqual(await fs.readFile(file), manual);
  await profiles.applySkin(profiles.snapshot(), fixture(), 'classic');
  await fs.writeFile(file, manual);
  await profiles.resetSkin();
  assert.deepEqual(await fs.readFile(file), manual);
});

test('classic CSL copies normalize every arm marker even when auto detection already reports classic', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  const instance = await cslInstance(store.read().settings.installDir, 'classic-markers');
  const regions = [[50, 16, 4], [54, 20, 12], [42, 48, 4], [46, 52, 12]];
  const original = fixture(64, 64, (x, y) => [x, y, 90,
    x === 50 && y === 16 ? 255 : regions.some(([startX, startY, height]) =>
      x >= startX && x < startX + 2 && y >= startY && y < startY + height) ? 0 : 255]);
  assert.equal(prepareSkin(original).model, 'classic');
  await profiles.applySkin(profiles.snapshot(), original, 'classic');
  const stored = await fs.readFile(path.join(dir, 'profiles', accounts.public().uuid, 'skin.png'));
  assert.deepEqual(stored, original);
  const copied = decodePng(await fs.readFile(path.join(instance, 'CustomSkinLoader', 'LocalSkin', 'skins', 'Player42.png')));
  for (const [startX, startY, height] of regions) {
    for (let y = startY; y < startY + height; y++) for (let x = startX; x < startX + 2; x++) {
      assert.deepEqual(pixel(copied, x, y), [x, y, 90, 255]);
    }
  }
});

test('offline nickname migration carries local images and removes the previous CSL filename without mixing Microsoft data', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  const instance = await cslInstance(store.read().settings.installDir, 'migration');
  const original = fixture();
  const avatar = fixture(128, 128, () => [40, 50, 60, 255]);
  await profiles.save(profiles.snapshot(), 'avatar', avatar, 'avatar.png');
  await profiles.applySkin(profiles.snapshot(), original, 'classic');
  const next = await accounts.setOffline('NewPlayer');
  assert.equal(next.customAvatar, true);
  assert.equal(next.customSkin, true);
  assert.deepEqual(await fs.readFile(path.join(dir, 'profiles', next.uuid, 'skin.png')), original);
  const skins = path.join(instance, 'CustomSkinLoader', 'LocalSkin', 'skins');
  await assert.rejects(fs.stat(path.join(skins, 'Player42.png')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(skins, 'NewPlayer.png')), original);
  const online = { type: 'microsoft', name: 'Licensed', uuid: '12345678-1234-1234-1234-123456789abc' };
  accounts.session = { profile: online };
  await profiles.save(profiles.snapshot(), 'avatar', fixture(128, 128, () => [200, 100, 50, 255]), 'avatar.png');
  assert.notEqual(accounts.public().avatarUrl, next.avatarUrl);
  const returned = await accounts.signOut();
  assert.equal(returned.name, 'NewPlayer');
  assert.equal(returned.avatarUrl, next.avatarUrl);
  assert.equal(returned.skinUrl, next.skinUrl);
  const reload = new ProfileManager({ userDir: dir, store, accounts, getInstallDir: () => store.read().settings.installDir });
  await reload.initialize();
  assert.equal(reload.public(offlineProfile('NewPlayer')).avatarUrl, next.avatarUrl);
});

test('a nickname change in letter case keeps the new profile skin file on case-sensitive and case-insensitive disks', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  const instance = await cslInstance(store.read().settings.installDir, 'case-rename');
  const original = fixture();
  await profiles.applySkin(profiles.snapshot(), original, 'classic');
  const before = accounts.public();
  const next = await accounts.setOffline('player42');
  assert.notEqual(next.uuid, before.uuid);
  assert.equal(next.customSkin, true);
  assert.deepEqual(await fs.readFile(path.join(dir, 'profiles', next.uuid, 'skin.png')), original);
  const skins = path.join(instance, 'CustomSkinLoader', 'LocalSkin', 'skins');
  assert.deepEqual(await fs.readFile(path.join(skins, next.name + '.png')), original);
  const entries = await fs.readdir(skins);
  assert.equal(entries.filter(name => name.toLowerCase() === 'player42.png').length, 1);
});

test('launch profiles omit local images and only encrypted refresh credentials persist for Microsoft accounts', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  await profiles.save(profiles.snapshot(), 'avatar', fixture(128, 128, () => [80, 90, 100, 255]), 'avatar.png');
  await profiles.applySkin(profiles.snapshot(), fixture(), 'classic');
  assert.match(accounts.public().avatarUrl, /^data:image\/png;base64,/);
  assert.match(accounts.public().skinUrl, /^data:image\/png;base64,/);
  const launch = await accounts.forLaunch();
  assert.equal(launch.customAvatar, undefined);
  assert.equal(launch.customSkin, undefined);
  assert.match(launch.avatarUrl, /^https:\/\/mc-heads\.net\//);
  assert.match(launch.skinUrl, /^https:\/\/mc-heads\.net\//);
  const payloads = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test-encrypted',
    encryptString: text => {
      const ciphertext = 'opaque-test-vault-' + payloads.size;
      payloads.set(ciphertext, text);
      return Buffer.from(ciphertext);
    },
    decryptString: ciphertext => payloads.get(ciphertext.toString()),
  };
  const online = new AccountManager(store, safeStorage);
  const session = {
    profile: { type: 'microsoft', name: 'Licensed', uuid: '12345678-1234-1234-1234-123456789abc',
      avatarUrl: 'https://mc-heads.net/avatar/Licensed/64', skinUrl: 'https://mc-heads.net/skin/Licensed' },
    accessToken: 'test-ephemeral-access', refreshToken: 'test-refresh-secret',
    clientId: 'abcdefab-1234-5678-9012-123456789abc', expiresAt: Date.now() + 3600_000, xuid: '123456',
  };
  await online.commit(session, accounts.offlineName, online.revision);
  assert.equal(online.public().accessToken, undefined);
  assert.equal((await online.forLaunch()).accessToken, session.accessToken);
  const vault = store.read().account.vault;
  const persisted = JSON.parse(safeStorage.decryptString(Buffer.from(vault, 'base64')));
  assert.equal(persisted.accessToken, undefined);
  assert.equal(persisted.refreshToken, session.refreshToken);
  const json = await fs.readFile(path.join(dir, 'launcher-state.json'), 'utf8');
  assert.ok(!json.includes(session.accessToken));
  assert.ok(!json.includes(session.refreshToken));
  assert.ok(!json.includes('data:image/'));
  const restored = new AccountManager(store, safeStorage);
  assert.equal(restored.public().type, 'microsoft');
  assert.equal(restored.public().name, session.profile.name);
  assert.equal(restored.public().accessToken, undefined);
  assert.ok(!restored.session.accessToken);
});

test('profile initialize keeps a valid skin when its avatar is corrupt', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  await profiles.applySkin(profiles.snapshot(), fixture(), 'classic');
  const uuid = accounts.public().uuid;
  await fs.writeFile(path.join(dir, 'profiles', uuid, 'avatar.png'), Buffer.from('corrupt image'));
  await store.update(state => ({ ...state, account: { ...state.account,
    profiles: { ...state.account.profiles, [uuid]: { ...state.account.profiles[uuid], avatar: 'avatar.png' } } } }));
  const reload = new ProfileManager({ userDir: dir, store, accounts, getInstallDir: () => store.read().settings.installDir });
  await reload.initialize();
  const restored = reload.public(offlineProfile('Player42'));
  assert.equal(restored.customSkin, true);
  assert.equal(restored.customAvatar, undefined);
});

test('failed nickname migration restores destination images and leaves the active profile and metadata intact', async t => {
  const { dir, store, accounts, profiles } = await managerFixture(t);
  const source = fixture();
  const sourceAvatar = fixture(128, 128, () => [100, 120, 140, 255]);
  await profiles.save(profiles.snapshot(), 'avatar', sourceAvatar, 'avatar.png');
  await profiles.applySkin(profiles.snapshot(), source, 'classic');
  const active = accounts.public();
  const previousState = structuredClone(store.read());
  const target = offlineProfile('NewPlayer');
  const targetDir = await profiles.directory(target.uuid);
  const priorSkin = fixture(64, 64, () => [200, 180, 160, 255]);
  const priorAvatar = fixture(128, 128, () => [20, 30, 40, 255]);
  await fs.writeFile(path.join(targetDir, 'skin.png'), priorSkin);
  await fs.writeFile(path.join(targetDir, 'avatar.png'), priorAvatar);
  const failure = t.mock.method(store, 'update', async () => { throw new Error('atomic state failure'); });
  await assert.rejects(accounts.setOffline(target.name), /atomic state failure/);
  failure.mock.restore();
  assert.deepEqual(accounts.public(), active);
  assert.deepEqual(store.read(), previousState);
  assert.deepEqual(await fs.readFile(path.join(targetDir, 'skin.png')), priorSkin);
  assert.deepEqual(await fs.readFile(path.join(targetDir, 'avatar.png')), priorAvatar);
  assert.deepEqual(await fs.readFile(path.join(dir, 'profiles', active.uuid, 'skin.png')), source);
  assert.deepEqual((await fs.readdir(targetDir)).sort(), ['avatar.png', 'skin.png']);
});

test('Mojang skin upload uses bearer multipart variant and reports expired, invalid and rate-limited responses', async t => {
  const skin = fixture();
  const session = { type: 'microsoft', accessToken: 'test-access-token' };
  const calls = [];
  const mock = t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 204 });
  });
  await uploadSkin(session, skin, 'slim');
  assert.equal(calls[0].url, 'https://api.minecraftservices.com/minecraft/profile/skins');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-access-token');
  assert.equal(calls[0].init.body.get('variant'), 'slim');
  const file = calls[0].init.body.get('file');
  assert.equal(file.name, 'skin.png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), skin);
  for (const [status, body, headers, message] of [
    [401, {}, {}, /Сессия Microsoft истекла/], [400, {}, {}, /отклонил скин/],
    [429, {}, { 'retry-after': '23' }, /23 с \(retry_after\)/],
    [429, { retry_after: 17 }, {}, /17 с \(retry_after\)/],
    [429, {}, {}, /Повторите позже/],
  ]) {
    mock.mock.mockImplementation(async () => new Response(JSON.stringify(body), { status, headers }));
    await assert.rejects(uploadSkin(session, skin, 'classic'), message);
  }
  mock.mock.restore();
});
```


### electron/profile-ipc.test.cjs

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { compileFunction } = require('node:vm');
const { encodePng, decodePng } = require('./profile-images.cjs');

function png(width, height) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = 120;
    pixels[i + 1] = 80;
    pixels[i + 2] = 160;
    pixels[i + 3] = 255;
  }
  return encodePng(width, height, pixels);
}

async function launcherFixture(t) {
  const parent = path.resolve(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(parent, 'obsidian-profile-ipc-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), parent);
    assert.match(path.basename(dir), /^obsidian-profile-ipc-/);
    await fs.rm(dir, { recursive: true, force: true });
  });
  const channels = new Map();
  const selections = [];
  const processed = [];
  let window, quitCount = 0, dialogCount = 0, ready, failed;
  const started = new Promise((resolve, reject) => { ready = resolve; failed = reject; });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, isReady: () => true,
    setName() {}, setAppUserModelId() {}, setAppLogsPath() {}, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getPath: () => dir, quit() { quitCount++; },
  });
  class TestWindow extends EventEmitter {
    constructor() {
      super();
      window = this;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {}, isDestroyed: () => false, send() {},
      });
    }
    async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; ready(); }
    isDestroyed() { return false; }
    close() { this.emit('closed'); app.emit('window-all-closed'); }
  }
  const avatar = png(128, 128);
  const image = {
    isEmpty: () => false, getSize: () => ({ width: 64, height: 64 }),
    crop(rect) { processed.push(['crop', rect]); return image; },
    resize(size) { processed.push(['resize', size]); return image; },
    toPNG: () => avatar,
  };
  const electron = {
    app, BrowserWindow: TestWindow,
    ipcMain: { handle: (name, handler) => channels.set(name, handler) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    safeStorage: { isEncryptionAvailable: () => false },
    nativeImage: { createFromBuffer(bytes) { processed.push(['decode', bytes]); return image; } },
    session: { defaultSession: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, webRequest: { onHeadersReceived() {} } } },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }) },
    dialog: {
      showErrorBox(_title, message) { failed(new Error(message)); },
      async showOpenDialog(owner, options) {
        assert.equal(owner, window);
        assert.deepEqual(options.properties, ['openFile']);
        dialogCount++;
        assert.ok(selections.length, 'A test must supply a native dialog result');
        const selection = selections.shift();
        return typeof selection === 'function' ? selection(options) : selection;
      },
    },
  };
  const file = path.join(__dirname, 'main.cjs');
  const localRequire = createRequire(file);
  // AccountManager, ProfileManager and createStore are real. Only the OS boundary
  // and unrelated catalog lookup are substituted; all commands use the real bind().
  const mocks = { electron, './packs/index.cjs': {
    ...localRequire('./packs/index.cjs'), loadCatalog: async () => [], listCustomPacks: async () => [],
  } };
  compileFunction(await fs.readFile(file, 'utf8'), ['require', '__dirname', 'process'], { filename: file })(
    name => mocks[name] || localRequire(name), __dirname,
    { ...process, env: { ...process.env, VITE_DEV_SERVER_URL: '', ELECTRON_RENDERER_URL: '' }, resourcesPath: path.join(dir, 'resources') });
  await started;
  const invoke = async (name, ...args) => channels.get('obsidian:' + name)(
    { sender: window.webContents, senderFrame: window.webContents.mainFrame }, ...args);
  return { dir, channels, selections, processed, avatar, invoke, window,
    dialogCount: () => dialogCount, quitCount: () => quitCount };
}

test('profile IPC enforces the trusted window and returns persisted accounts for all five media commands', async t => {
  const f = await launcherFixture(t);
  for (const name of ['chooseAvatar', 'resetAvatar', 'chooseSkin', 'resetSkin', 'setSkinModel']) {
    const handler = f.channels.get('obsidian:' + name);
    assert.equal(typeof handler, 'function');
    assert.throws(() => handler({ sender: {}, senderFrame: f.window.webContents.mainFrame }, 'slim'), /Запрещённый источник/);
    assert.throws(() => handler({ sender: f.window.webContents, senderFrame: { url: 'https://example.invalid' } }, 'slim'), /Запрещённый источник/);
    const frame = f.window.webContents.mainFrame;
    const trustedUrl = frame.url;
    frame.url = 'https://example.invalid';
    try { assert.throws(() => handler({ sender: f.window.webContents, senderFrame: frame }, 'slim'), /Запрещённый источник/); }
    finally { frame.url = trustedUrl; }
  }
  assert.equal(f.dialogCount(), 0);
  const initial = await f.invoke('setOffline', 'Player42');
  const stateFile = path.join(f.dir, 'launcher-state.json');
  const before = await fs.readFile(stateFile, 'utf8');
  f.selections.push({ canceled: true, filePaths: [] });
  assert.deepEqual(await f.invoke('chooseAvatar'), initial);
  assert.equal(await fs.readFile(stateFile, 'utf8'), before);
  assert.equal(f.processed.length, 0);

  const source = path.join(f.dir, 'chosen.png');
  const original = png(64, 32);
  await fs.writeFile(source, original);
  f.selections.push({ canceled: false, filePaths: [source] });
  const withAvatar = await f.invoke('chooseAvatar');
  assert.equal(withAvatar.customAvatar, true);
  assert.equal(withAvatar.avatarUrl, 'data:image/png;base64,' + f.avatar.toString('base64'));
  assert.ok(Buffer.byteLength(withAvatar.avatarUrl) <= 64 * 1024);
  assert.deepEqual(await fs.readFile(path.join(f.dir, 'profiles', initial.uuid, 'avatar.png')), f.avatar);
  assert.deepEqual(f.processed.map(([operation]) => operation), ['decode', 'crop', 'resize']);
  assert.deepEqual((await f.invoke('bootstrap')).account, withAvatar);

  f.selections.push({ canceled: false, filePaths: [source] });
  const withSkin = await f.invoke('chooseSkin');
  assert.equal(withSkin.customSkin, true);
  assert.equal(withSkin.skinModel, 'classic');
  assert.equal(withSkin.avatarUrl, withAvatar.avatarUrl);
  const skinPreview = decodePng(Buffer.from(withSkin.skinUrl.slice(22), 'base64'));
  assert.deepEqual([skinPreview.width, skinPreview.height], [64, 64]);
  assert.deepEqual(await fs.readFile(path.join(f.dir, 'profiles', initial.uuid, 'skin.png')), original);
  const slim = await f.invoke('setSkinModel', 'slim');
  assert.equal(slim.skinModel, 'slim');
  assert.equal((await f.invoke('bootstrap')).account.skinModel, 'slim');
  const metadata = JSON.parse(await fs.readFile(stateFile, 'utf8')).account.profiles[initial.uuid];
  assert.equal(metadata.avatar, 'avatar.png');
  assert.equal(metadata.skin.model, 'slim');

  const noAvatar = await f.invoke('resetAvatar');
  assert.equal(noAvatar.customAvatar, undefined);
  assert.equal(noAvatar.avatarUrl, 'https://mc-heads.net/avatar/Player42/64');
  assert.equal(noAvatar.customSkin, true);
  const noSkin = await f.invoke('resetSkin');
  assert.equal(noSkin.customSkin, undefined);
  assert.equal(noSkin.skinUrl, 'https://mc-heads.net/skin/Player42');
  assert.deepEqual((await f.invoke('bootstrap')).account, noSkin);
  assert.deepEqual(JSON.parse(await fs.readFile(stateFile, 'utf8')).account.profiles[initial.uuid], {});
});

test('a native profile dialog holds the IPC operation lock and keeps the process alive until completion', async t => {
  const f = await launcherFixture(t);
  await f.invoke('setOffline', 'Player42');
  const source = path.join(f.dir, 'avatar.png');
  await fs.writeFile(source, png(64, 64));
  let opened, release;
  const entered = new Promise(resolve => { opened = resolve; });
  const selection = new Promise(resolve => { release = resolve; });
  f.selections.push(() => { opened(); return selection; });
  const action = f.invoke('chooseAvatar');
  await entered;
  await assert.rejects(f.invoke('chooseAvatar'), /текущей операции/);
  await assert.rejects(f.invoke('chooseSkin'), /текущей операции/);
  await assert.rejects(f.invoke('launch', 'demo'), /изменения профиля/);
  assert.equal(f.dialogCount(), 1);
  f.window.close();
  assert.equal(f.quitCount(), 0);
  release({ canceled: false, filePaths: [source] });
  const next = await action;
  assert.equal(next.customAvatar, true);
  assert.equal(next.avatarUrl, 'data:image/png;base64,' + f.avatar.toString('base64'));
  assert.equal(f.quitCount(), process.platform === 'darwin' ? 0 : 1);
});
```

