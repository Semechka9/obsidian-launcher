'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { compileFunction } = require('node:vm');
const { createRequire } = require('node:module');
const { readHorizonSettings, writeHorizonSettings } = require('./horizon-settings.cjs');

async function fixture(t, { options = 'renderDistance:12\nsimulationDistance:12\ngraphicsPreset:"fancy"\nrenderClouds:"true"\n',
    graphics = 'preset:balanced\nlodDistance:0\nfarDetail:full\nresolutionScale:100\n', extras = 'fullbright:false\ndynamicLights:false\n' } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-horizon-settings-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir()));
    assert.match(path.basename(base), /^obsidian-horizon-settings-/);
    await fs.rm(base, { recursive: true, force: true });
  });
  const root = path.join(base, 'horizon'), game = path.join(root, 'game');
  await fs.mkdir(game, { recursive: true });
  await fs.writeFile(path.join(root, '.obsidian-horizon.json'), JSON.stringify({ build: '0.2.97', minecraft: '26.3' }));
  await fs.writeFile(path.join(root, 'horizon-client.exe'), 'fixture, never executed');
  const paths = { root, game, options: path.join(game, 'options.txt'), graphics: path.join(game, 'horizon-graphics.txt'), extras: path.join(game, 'horizon-extras.txt') };
  for (const [key, bytes] of Object.entries({ options, graphics, extras })) {
    if (bytes !== null) await fs.writeFile(paths[key], bytes);
  }
  return { base, root, game, paths };
}

async function settingsWithFs(overrides) {
  const file = path.join(__dirname, 'horizon-settings.cjs'), localRequire = createRequire(file), module = { exports:{} };
  compileFunction(await fs.readFile(file, 'utf8'), ['require', 'module'], { filename:file })(
    name => name === 'node:fs/promises' ? { ...fs, ...overrides } : localRequire(name), module);
  return module.exports;
}

test('reads build, Minecraft and typed real-format values without enumerating a game tree', async t => {
  const { root, paths } = await fixture(t);
  const state = await readHorizonSettings(root);
  assert.equal(state.installed, true);
  assert.equal(state.ready, true);
  assert.equal(state.build, '0.2.97');
  assert.equal(state.minecraft, '26.3');
  assert.equal(state.values.graphicsPreset, 'fancy');
  assert.equal(state.values.renderClouds, 'true');
  assert.equal(state.values.lodDistance, 0);
  assert.equal(state.values.dynamicLights, false);
  assert.equal(state.values.entityCulling, false);
  assert.deepEqual(state.paths, paths);
  assert.deepEqual(state.files.options, { path: paths.options, exists: true, sizeBytes: (await fs.stat(paths.options)).size });
});

test('unknown bytes, comments, BOM, ordering and mixed line endings survive changed-line writes', async t => {
  const options = Buffer.concat([Buffer.from('\ufeff# header\r\nrenderDistance:12\nforeign:'), Buffer.from([0xff, 0xfe]),
    Buffer.from('\r\nsimulationDistance:12\rgraphicsPreset:"fancy"\nrenderClouds:"true"\r\nend:untouched')]);
  const graphics = Buffer.from('customThing:yes\r\npreset:balanced\nlodDistance:\t0 \r\nfarDetail:full\nlast:keep');
  const { root, paths } = await fixture(t, { options, graphics });
  const result = await writeHorizonSettings(root, { renderDistance:16, lodDistance:256 });
  assert.equal(result.changed, true);
  assert.equal(result.values.lodDistance, 256);
  assert.equal(result.values.preset, 'custom');
  assert.deepEqual(await fs.readFile(paths.options), Buffer.from(options.toString('latin1').replace('renderDistance:12', 'renderDistance:16'), 'latin1'));
  assert.deepEqual(await fs.readFile(paths.graphics), Buffer.from('customThing:yes\r\npreset:custom\nlodDistance:\t256 \r\nfarDetail:full\nlast:keep'));
  assert.deepEqual(await fs.readFile(paths.options + '.obsidian-bak'), options);
  assert.deepEqual(await fs.readFile(paths.graphics + '.obsidian-bak'), graphics);
});

test('empty and same-value round trips preserve every byte and create no backups', async t => {
  const { root, paths } = await fixture(t);
  const before = await fs.readFile(paths.graphics);
  assert.equal((await writeHorizonSettings(root, {})).changed, false);
  assert.equal((await writeHorizonSettings(root, { lodDistance:0, graphicsPreset:'fancy', renderClouds:'true' })).changed, false);
  assert.deepEqual(await fs.readFile(paths.graphics), before);
  assert.equal((await readHorizonSettings(root)).values.preset, 'balanced');
  assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.obsidian-bak')));
});

test('manual LOD 256 overrides the preset and only one original backup is retained', async t => {
  const { root, paths } = await fixture(t);
  const original = await fs.readFile(paths.graphics);
  await writeHorizonSettings(root, { lodDistance:256 });
  assert.match(await fs.readFile(paths.graphics, 'utf8'), /(?:^|\n)lodDistance:256(?:\n|$)/);
  assert.match(await fs.readFile(paths.graphics, 'utf8'), /(?:^|\n)preset:custom(?:\n|$)/);
  await writeHorizonSettings(root, { lodDistance:1024 });
  assert.deepEqual(await fs.readFile(paths.graphics + '.obsidian-bak'), original);
  assert.equal((await fs.readdir(paths.game)).filter(name => name.endsWith('.obsidian-bak')).length, 1);
  assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.tmp')));
});

test('accepts LOD endpoints 0, 64 and 4194304 as integers', async t => {
  const { root } = await fixture(t);
  for (const value of [64, 4194304, 0]) {
    assert.equal((await writeHorizonSettings(root, { lodDistance:value })).values.lodDistance, value);
    assert.equal((await readHorizonSettings(root)).values.lodDistance, value);
  }
});

test('rejects LOD 63, 4194305, NaN, infinities, fractions and coercions before any write', async t => {
  const { root, paths } = await fixture(t);
  const before = await fs.readFile(paths.graphics);
  for (const value of [63, 4194305, NaN, Infinity, -Infinity, 64.5, -1, '256', null, true]) {
    await assert.rejects(writeHorizonSettings(root, { lodDistance:value }), error => error.field === 'lodDistance');
  }
  assert.deepEqual(await fs.readFile(paths.graphics), before);
  assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.obsidian-bak')));
});

test('validates numeric limits, integral fields, booleans and strict enums', async t => {
  const { root } = await fixture(t);
  for (const patch of [{ renderDistance:1 }, { renderDistance:33 }, { simulationDistance:3.5 }, { gamma:NaN },
    { gamma:1.1 }, { resolutionScale:49 }, { workers:65 }, { enableVsync:'true' }, { farDetail:'FULL' },
    { graphicsApi:'directx' }, { weatherRadius:4 }, { particles:3 }, { guiScale:5 }, { maxFps:9 }, { maxFps:261 }]) {
    const field = Object.keys(patch)[0];
    await assert.rejects(writeHorizonSettings(root, patch), error => error.field === field);
  }
  const result = await writeHorizonSettings(root, { gamma:0.75, entityDistanceScaling:1.25, weatherRadius:3, renderDistance:2,
    simulationDistance:32, workers:64, resolutionScale:50, maxFps:10, graphicsApi:'vulkan' });
  assert.equal(result.values.gamma, 0.75);
  assert.equal(result.values.entityDistanceScaling, 1.25);
});

test('all manual quality groups set custom, while display-only changes keep the preset', async t => {
  const { root, paths } = await fixture(t);
  for (const patch of [{ farDetail:'reduced' }, { renderDistance:16 }, { fxaa:true }, { fullbright:true }, { sky:false }]) {
    await writeHorizonSettings(root, { preset:'quality' });
    assert.equal((await writeHorizonSettings(root, patch)).values.preset, 'custom');
  }
  await writeHorizonSettings(root, { preset:'balanced' });
  const beforeGraphics = await fs.readFile(paths.graphics);
  assert.equal((await writeHorizonSettings(root, { enableVsync:false, maxFps:144, guiScale:2, fullscreen:true })).values.preset, 'balanced');
  assert.deepEqual(await fs.readFile(paths.graphics), beforeGraphics);
});

test('selecting a named preset changes only its line and leaves the game to apply its table', async t => {
  const graphics = 'lodDistance:1024\n# preserve\npreset:custom\nfarDetail:reduced\nresolutionScale:75\n';
  const { root, paths } = await fixture(t, { graphics });
  const optionsBefore = await fs.readFile(paths.options);
  const result = await writeHorizonSettings(root, { preset:'ultra' });
  assert.equal(result.values.preset, 'ultra');
  assert.equal(result.values.lodDistance, 1024);
  assert.deepEqual(await fs.readFile(paths.graphics), Buffer.from(graphics.replace('preset:custom', 'preset:ultra')));
  assert.deepEqual(await fs.readFile(paths.options), optionsBefore);
  await assert.rejects(writeHorizonSettings(root, { preset:'quality', lodDistance:256 }), error => error.field === 'preset');
});

test('safe reset writes explicit custom settings without a preset-table substitution', async t => {
  const { root } = await fixture(t, { options:'renderDistance:32\nsimulationDistance:32\nenableVsync:false\n',
    graphics:'preset:ultra\nlodDistance:4194304\nfarDetail:reduced\nresolutionScale:50\n' });
  const patch = { renderDistance:12, simulationDistance:12, lodDistance:0, farDetail:'full', resolutionScale:100, enableVsync:true, preset:'custom' };
  const { values } = await writeHorizonSettings(root, patch);
  for (const [key, value] of Object.entries(patch)) assert.equal(values[key], value);
});

test('string enums keep Minecraft-compatible quotes when changed and added', async t => {
  const { root, paths } = await fixture(t);
  await writeHorizonSettings(root, { graphicsPreset:'fast', renderClouds:'false' });
  const text = await fs.readFile(paths.options, 'utf8');
  assert.match(text, /graphicsPreset:"fast"/);
  assert.match(text, /renderClouds:"false"/);
  const state = await readHorizonSettings(root);
  assert.equal(state.values.renderClouds, 'false');
  assert.equal(state.values.graphicsPreset, 'fast');
});

test('an explicitly chosen default is persisted when the existing file omits that key', async t => {
  const { root, paths } = await fixture(t, { options:'renderDistance:12\n', extras:'unknown:keep\n' });
  const result = await writeHorizonSettings(root, { simulationDistance:12, graphicsPreset:'fancy', dynamicLights:false });
  assert.equal(result.changed, true);
  assert.equal(await fs.readFile(paths.options, 'utf8'), 'renderDistance:12\nsimulationDistance:12\ngraphicsPreset:"fancy"\n');
  assert.equal(await fs.readFile(paths.extras, 'utf8'), 'unknown:keep\ndynamicLights:false\n');
  assert.equal(result.values.preset, 'custom');
});

test('invalid known file values are reported by field and never silently changed', async t => {
  const graphics = 'preset:custom\nlodDistance:63\n';
  const { root, paths } = await fixture(t, { graphics });
  await assert.rejects(readHorizonSettings(root), error => error.field === 'lodDistance');
  await assert.rejects(writeHorizonSettings(root, { lodDistance:256 }), error => error.field === 'lodDistance');
  assert.equal(await fs.readFile(paths.graphics, 'utf8'), graphics);
});

test('missing options returns ready false, never creates it, and asks for one initial launch', async t => {
  const { root, paths } = await fixture(t, { options:null });
  assert.equal((await readHorizonSettings(root)).ready, false);
  await assert.rejects(writeHorizonSettings(root, { lodDistance:256 }), /Один раз запусти Horizon/);
  await assert.rejects(fs.stat(paths.options), { code:'ENOENT' });
});

test('missing graphics in an existing game gets only allowlisted safe 0.2.97 defaults', async t => {
  const { root, paths } = await fixture(t, { graphics:null });
  const state = await readHorizonSettings(root);
  assert.equal(state.ready, true);
  assert.equal(state.files.graphics.exists, true);
  assert.equal(state.values.preset, 'custom');
  assert.equal(state.values.lodDistance, 0);
  assert.equal(state.values.farDetail, 'full');
  assert.equal(state.values.resolutionScale, 100);
  assert.equal(state.values.entityCulling, false);
  const bytes = await fs.readFile(paths.graphics);
  assert.match(bytes.toString('utf8'), /^preset:custom\nlodDistance:0\nfarDetail:full\n/);
  assert.doesNotMatch(bytes.toString('utf8'), /chunkUpdates|uploadBudget|hdrPeak|pickedShaderPack/);
  assert.equal((await readHorizonSettings(root)).files.graphics.sizeBytes, bytes.length);
  assert.deepEqual(await fs.readFile(paths.graphics), bytes);
});

test('missing game/installation stays read-only and reports unavailable metadata', async t => {
  const { base } = await fixture(t);
  const root = path.join(base, 'absent');
  const state = await readHorizonSettings(root);
  assert.equal(state.ready, false);
  assert.equal(state.installed, false);
  assert.equal(state.build, null);
  assert.equal(state.minecraft, null);
  await assert.rejects(fs.stat(root), { code:'ENOENT' });
});

test('missing extras creates only requested known extras and preserves other groups', async t => {
  const { root, paths } = await fixture(t, { extras:null });
  await writeHorizonSettings(root, { fullbright:true });
  assert.equal(await fs.readFile(paths.extras, 'utf8'), 'fullbright:true\n');
  assert.equal((await readHorizonSettings(root)).values.preset, 'custom');
});

test('unknown keys and path traversal cannot choose a file or write outside game', async t => {
  const { root, paths, base } = await fixture(t);
  for (const patch of [{ '../outside.txt':'overwrite' }, { path:paths.options }, { root:base }, { options:{ renderDistance:16 } },
    { ['__proto__']:{ polluted:true } }, { constructor:true }, { chunkUpdates:5 }]) {
    await assert.rejects(writeHorizonSettings(root, patch), /неизвестная настройка/);
  }
  await assert.rejects(writeHorizonSettings(path.join(root, '..', 'horizon') + path.sep + '..' + path.sep + 'elsewhere', { lodDistance:256 }), /папка Horizon/);
  await assert.rejects(writeHorizonSettings('../horizon', { lodDistance:256 }), /папка Horizon/);
  assert.deepEqual((await fs.readdir(base)).sort(), ['horizon']);
  assert.deepEqual((await fs.readdir(root)).sort(), ['.obsidian-horizon.json', 'game', 'horizon-client.exe']);
  assert.equal({}.polluted, undefined);
});

test('rejects game junction traversal and never changes the outside directory', async t => {
  const { root, paths, base } = await fixture(t);
  const outside = path.join(base, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'options.txt'), 'renderDistance:12\n');
  const oldGame = path.join(root, 'original-game');
  await fs.rename(paths.game, oldGame);
  await fs.symlink(outside, paths.game, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readHorizonSettings(root), /Ссылки и junction/);
  await assert.rejects(writeHorizonSettings(root, { renderDistance:16 }), /Ссылки и junction/);
  assert.equal(await fs.readFile(path.join(outside, 'options.txt'), 'utf8'), 'renderDistance:12\n');
  assert.deepEqual(await fs.readdir(outside), ['options.txt']);
});

test('duplicate known entries all receive a changed value, unknown colon lines retain order', async t => {
  const { root, paths } = await fixture(t, { graphics:'preset:balanced\nlodDistance:64\nunknown:a:b\nlodDistance:128\n' });
  await writeHorizonSettings(root, { lodDistance:256 });
  assert.equal(await fs.readFile(paths.graphics, 'utf8'), 'preset:custom\nlodDistance:256\nunknown:a:b\nlodDistance:256\n');
});

test('concurrent independent saves keep both updates and leave no temporary files', async t => {
  const { root, paths } = await fixture(t);
  await Promise.all([writeHorizonSettings(root, { lodDistance:256 }), writeHorizonSettings(root, { farDetail:'reduced' })]);
  const state = await readHorizonSettings(root);
  assert.equal(state.values.lodDistance, 256);
  assert.equal(state.values.farDetail, 'reduced');
  assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.tmp')));
});

test('an atomic rename failure leaves the original and its one backup intact and cleans up the temporary file', async t => {
  const { root, paths } = await fixture(t);
  const original = await fs.readFile(paths.graphics);
  const service = await settingsWithFs({
    async rename(source, destination) {
      if (destination === paths.graphics) throw Object.assign(new Error('injected rename failure'), { code:'EIO' });
      return fs.rename(source, destination);
    },
  });
  await assert.rejects(service.writeHorizonSettings(root, { lodDistance:256 }), /injected rename failure/);
  assert.deepEqual(await fs.readFile(paths.graphics), original);
  assert.deepEqual(await fs.readFile(paths.graphics + '.obsidian-bak'), original);
  assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.tmp')));
  assert.equal((await fs.readdir(paths.game)).filter(name => name.endsWith('.obsidian-bak')).length, 1);
});

test('refuses a symlink at either a fixed settings file or its backup before writing', async t => {
  const { root, paths } = await fixture(t);
  const original = await fs.readFile(paths.graphics);
  for (const target of [paths.graphics, paths.graphics + '.obsidian-bak']) {
    // Model a file symlink portably: Windows may require admin permission to create a real one.
    const service = await settingsWithFs({
      async lstat(file, options) {
        if (file === target) return { isSymbolicLink:() => true, isFile:() => true, isDirectory:() => false };
        return fs.lstat(file, options);
      },
    });
    await assert.rejects(service.writeHorizonSettings(root, { lodDistance:256 }), /Ссылки и junction/);
    assert.deepEqual(await fs.readFile(paths.graphics), original);
    assert.ok(!(await fs.readdir(paths.game)).some(name => name.endsWith('.tmp') || name.endsWith('.obsidian-bak')));
  }
});
