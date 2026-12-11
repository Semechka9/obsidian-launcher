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
const { ProfileManager, mergeCslConfig, validateNickname } = require('./profile.cjs');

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
  const accounts = new AccountManager(store);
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
  const accounts = new AccountManager(store);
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

test('offline nickname migration carries local images and removes the previous CSL filename', async t => {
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

test('launch profiles omit local images', async t => {
  const { accounts, profiles } = await managerFixture(t);
  await profiles.save(profiles.snapshot(), 'avatar', fixture(128, 128, () => [80, 90, 100, 255]), 'avatar.png');
  await profiles.applySkin(profiles.snapshot(), fixture(), 'classic');
  assert.match(accounts.public().avatarUrl, /^data:image\/png;base64,/);
  assert.match(accounts.public().skinUrl, /^data:image\/png;base64,/);
  const launch = await accounts.forLaunch();
  assert.equal(launch.customAvatar, undefined);
  assert.equal(launch.customSkin, undefined);
  assert.match(launch.avatarUrl, /^https:\/\/mc-heads\.net\//);
  assert.match(launch.skinUrl, /^https:\/\/mc-heads\.net\//);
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

