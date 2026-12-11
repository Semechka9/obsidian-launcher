'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { crc32 } = require('node:zlib');
const { makeZip } = require('../../catalog/build-bundled.cjs');
const { loadCatalog, packStatus, installPack, managedPaths, listCustomPacks, createCustomPack,
  getCustomPack, updateCustomPack, deleteCustomPack, exportCustomCover } = require('./index.cjs');
const { CoverPicker, coverResponse } = require('../cover.cjs');
const { validateCatalog } = require('./catalog.cjs');
const { archiveEntries, readEntry } = require('./archive.cjs');

const hash = data => createHash('sha1').update(data).digest('hex');
const address = 'https://packs.example.test/modpacks.json';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-packs-test-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^obsidian-packs-test-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  const responses = new Map(), requests = [];
  t.mock.method(global, 'fetch', async url => {
    requests.push(url);
    if (!responses.has(url)) throw Error('offline');
    const data = Buffer.from(responses.get(url));
    return new Response(data, { headers: { 'Content-Length': String(data.length) } });
  });
  const cache = path.join(root, 'cache'), instance = path.join(root, 'instance');
  function create(members, number, indexed = true) {
    const zip = makeZip(members);
    const raw = {
      id: 'test', name: 'Local pack', description: 'Test fixture', mcVersion: '1.21.1', loader: 'fabric',
      loaderVersion: '0.16.14', archiveUrl: './' + number + '.zip', sha1: hash(zip),
    };
    const files = members.map(([file, body], i) => {
      const url = './files/' + number + '-' + i;
      responses.set(new URL(url, address).href, body);
      return { path: file, url, sha1: hash(body), size: Buffer.byteLength(body) };
    });
    responses.set(new URL(raw.archiveUrl, address).href, zip);
    if (indexed) raw.files = files;
    return { raw, pack: validateCatalog([raw], address)[0] };
  }
  return { root, cache, instance, create, responses, requests, read: name => fs.readFile(path.join(instance, name), 'utf8') };
}

test('bundled catalog has four reproducible archives and each indexed member matches its SHA1', async () => {
  const packs = await loadCatalog('');
  assert.equal(packs.length, 4);
  for (const pack of packs) {
    assert.match(pack.packVersion, /^\d+\.\d+\.\d+$/);
    const local = path.join(__dirname, '../../catalog/archives', pack.id + '.zip');
    assert.equal(hash(await fs.readFile(local)), pack.sha1);
    const entries = await archiveEntries(local);
    assert.equal(entries.length, pack.files.length);
    for (const entry of entries) {
      const item = pack.files.find(f => f.path === entry.path);
      assert.equal(await readEntry(entry), item.sha1);
      assert.equal(item.sha1, hash(await fs.readFile(path.join(__dirname,'../../catalog', new URL(item.url).pathname.slice(1)))));
    }
  }
});

test('catalog loads relative addresses and caches a verified response for offline use', async t => {
  const f = await fixture(t);
  const { raw } = f.create([['config/example.cfg','one']], 'v1');
  f.responses.set(address, JSON.stringify({ packs: [raw] }));
  const [pack] = await loadCatalog(address, f.cache);
  assert.equal(pack.archiveUrl, new URL('./v1.zip',address).href);
  f.responses.delete(address);
  const warnings = [];
  assert.deepEqual(await loadCatalog(address, f.cache, message => warnings.push(message)), [pack]);
  assert.match(warnings[0], /сохранённая копия/);
  assert.throws(() => validateCatalog([{ ...raw, archiveUrl: 'file:///C:/test' }], address));
  assert.throws(() => validateCatalog([{ ...raw, id: 'con' }], address));
});

test('indexed update fetches only changed bytes, preserves additions/disabled mods, and repairs a cached bootstrap offline', async t => {
  const f = await fixture(t);
  const common = ['config/keep.json','same'];
  const v1 = f.create([common, ['mods/test.jar','first'], ['config/obsolete.cfg','old'], ['config/user-edited.cfg','old']], '1').pack;
  assert.equal(await packStatus(v1, f.instance), 'available');
  await Promise.all([installPack(v1,f.instance,f.cache), installPack(v1,f.instance,f.cache)]);
  assert.equal(await packStatus(v1, f.instance), 'installed');
  assert.deepEqual(f.requests,[v1.archiveUrl]);
  await fs.writeFile(path.join(f.instance,'config/keep.json'),'xxxx');
  await installPack(v1,f.instance,f.cache);
  assert.deepEqual(f.requests,[v1.archiveUrl]);
  assert.equal(await f.read('config/keep.json'), 'same');
  await fs.rename(path.join(f.instance,'mods/test.jar'),path.join(f.instance,'mods/test.jar.disabled'));
  await fs.writeFile(path.join(f.instance,'mods/extra.jar'), 'personal');
  await fs.writeFile(path.join(f.instance,'config/user-edited.cfg'), 'personal');
  const original = (await fs.stat(path.join(f.instance, common[0]))).mtimeMs;
  const v2 = f.create([common, ['mods/test.jar','second']], '2').pack;
  assert.equal(await packStatus(v2, f.instance), 'update');
  f.requests.length = 0;
  const events = [];
  await installPack(v2, f.instance, f.cache, p => events.push(p));
  assert.deepEqual(f.requests,[v2.files[1].url]);
  assert.equal(events.at(-1).percent,100);
  assert.equal(await f.read('mods/test.jar.disabled'),'second');
  assert.equal(await f.read('mods/extra.jar'),'personal');
  assert.equal(await f.read('config/user-edited.cfg'),'personal');
  await assert.rejects(() => f.read('config/obsolete.cfg'), { code: 'ENOENT' });
  assert.equal((await fs.stat(path.join(f.instance, common[0]))).mtimeMs, original);
  assert.deepEqual(await managedPaths(f.instance), ['config/keep.json','mods/test.jar']);
  assert.equal(await packStatus(v2, f.instance), 'installed');
});

test('bad downloads leave the previous install launchable; unrelated conflicting files survive', async t => {
  const f = await fixture(t);
  const v1 = f.create([['config/a.cfg','1'], ['config/b.cfg','2']], 'first').pack;
  await installPack(v1,f.instance,f.cache);
  const v2 = f.create([['config/a.cfg','3'], ['config/b.cfg','4']], 'next').pack;
  f.responses.set(v2.files[1].url,'X');
  await assert.rejects(() => installPack(v2,f.instance,f.cache), /SHA1/);
  assert.equal(await packStatus(v1,f.instance),'installed');
  assert.equal(await f.read('config/a.cfg'),'1');
  assert.equal(await f.read('config/b.cfg'),'2');
  const v3 = f.create([['config/a.cfg','3'], ['config/personal.cfg','pack']], 'collision').pack;
  await fs.writeFile(path.join(f.instance,'config/personal.cfg'),'mine');
  await assert.rejects(() => installPack(v3,f.instance,f.cache), /Пользовательский файл/);
  assert.equal(await f.read('config/personal.cfg'),'mine');
  assert.equal(await f.read('config/a.cfg'),'1');
  const bad = { ...v1, archiveUrl: v2.archiveUrl, sha1: 'f'.repeat(40) };
  await assert.rejects(() => installPack(bad,path.join(f.root,'new'),f.cache), /SHA1/);
});

test('archive-only updates retain unchanged members and reject traversal before writing game files', async t => {
  const f = await fixture(t);
  const v1 = f.create([['mods/a.jar','ok'], ['config/b.cfg','before']], 'archive1', false).pack;
  const v2 = f.create([['mods/a.jar','ok'], ['config/b.cfg','after']], 'archive2', false).pack;
  await installPack(v1,f.instance,f.cache);
  const before = (await fs.stat(path.join(f.instance,'mods/a.jar'))).mtimeMs;
  await installPack(v2,f.instance,f.cache);
  assert.equal(before,(await fs.stat(path.join(f.instance,'mods/a.jar'))).mtimeMs);
  const bad = f.create([['mods/new.jar','first'], ['config/../../escaped.txt','bad']], 'unsafe', false).pack;
  await assert.rejects(() => installPack(bad,f.instance,f.cache),/Недопустим/);
  assert.equal(await f.read('config/b.cfg'),'after');
  await assert.rejects(() => fs.stat(path.join(f.root,'escaped.txt')), {code:'ENOENT'});
  await assert.rejects(() => f.read('mods/new.jar'), {code:'ENOENT'});
});

test('an interrupted commit restores the last receipt before the next launch', async t => {
  const f = await fixture(t);
  const pack = f.create([['config/a.cfg','original']], '1').pack;
  await installPack(pack,f.instance,f.cache);
  const token = randomUUID(), meta = path.join(f.instance,'.obsidian'), work = path.join(meta,'work-' + token);
  await fs.mkdir(work);
  await fs.rename(path.join(f.instance,'config/a.cfg'), path.join(work,'backup-0'));
  await fs.writeFile(path.join(f.instance,'config/a.cfg'),'partial');
  await fs.writeFile(path.join(f.instance,'config/new.cfg'),'partial');
  await fs.writeFile(path.join(meta,'transaction.json'), JSON.stringify({token, steps:[
    {path:'config/a.cfg',hadFile:true,write:true}, {path:'config/new.cfg',hadFile:false,write:true},
  ]}));
  assert.equal(await packStatus(pack,f.instance),'update');
  await installPack(pack,f.instance,f.cache);
  assert.equal(await f.read('config/a.cfg'),'original');
  await assert.rejects(() => f.read('config/new.cfg'), {code:'ENOENT'});
  assert.equal(await packStatus(pack,f.instance),'installed');
});

test('Modrinth resolves compatible releases and required dependencies once and launches fully offline after cache removal', async t => {
  const f = await fixture(t);
  const raw = f.create([['config/test.cfg','ok']], '1').raw;
  raw.modrinth = [{ project: 'example' }];
  raw.releasedBefore = '2025-01-01T00:00:00Z';
  const pack = validateCatalog([raw],address)[0];
  const make = (project, version, date) => {
    const url = 'https://cdn.modrinth.com/data/' + project + '/versions/' + version + '/mod-' + project + '.jar';
    f.responses.set(url,project);
    return { id:version, project_id:project, date_published:date, version_type:'release', loaders:['fabric'], game_versions:['1.21.1'],
      files:[{url,filename:'mod-' + project + '.jar',primary:true,size:project.length,hashes:{sha1:hash(project)}}], dependencies:[] };
  };
  const mod = make('a','good','2024-12-01'), future = make('a','future','2025-02-01'), lib = make('b','lib','2024-12-01');
  mod.dependencies = [{ project_id:'b', version_id:'lib', dependency_type:'required' }];
  const url = 'https://api.modrinth.com/v2/project/example/version?' + new URLSearchParams({loaders:'["fabric"]',game_versions:'["1.21.1"]'});
  f.responses.set(url,JSON.stringify([future,mod]));
  f.responses.set('https://api.modrinth.com/v2/version/lib',JSON.stringify(lib));
  await installPack(pack,f.instance,f.cache);
  assert.equal(await f.read('mods/mod-a.jar'),'a');
  assert.equal(await f.read('mods/mod-b.jar'),'b');
  f.responses.clear(); f.requests.length = 0;
  assert.equal(path.dirname(f.cache), f.root);
  await fs.rm(f.cache,{recursive:true,force:true});
  await installPack(pack,f.instance,f.cache);
  assert.deepEqual(f.requests,[]);
});

test('custom instances persist independently and moving one to trash leaves the other intact', async t => {
  const f = await fixture(t);
  const draft = { name: 'Моя сборка', mcVersion: '3D Shareware v1.34', loader: 'vanilla' };
  const bytes = await fs.readFile(path.join(__dirname, '../../public/art/fabric.png'));
  const cover = 'data:image/png;base64,' + bytes.toString('base64');
  const first = await createCustomPack(f.root, { ...draft, cover });
  const second = await createCustomPack(f.root, draft);
  const instances = path.join(f.root, 'instances');
  assert.notEqual(first.id, second.id);
  const bannerUrl = 'obsidian-cover://instance/' + first.id + '/cover.png?v=' + createHash('sha256').update(bytes).digest('hex');
  assert.equal((await getCustomPack(f.root, first.id)).bannerUrl, bannerUrl);
  const coverFile = path.join(instances, first.id, 'cover.png');
  assert.deepEqual(await fs.readFile(coverFile), bytes);
  assert.equal((await getCustomPack(f.root, second.id)).bannerUrl, '');
  for (const pack of [first, second]) {
    const dir = path.join(instances, pack.id);
    for (const name of ['mods', 'config', 'resourcepacks', 'shaderpacks', 'saves', 'screenshots']) {
      assert.ok((await fs.stat(path.join(dir, name))).isDirectory());
    }
    await fs.writeFile(path.join(dir, 'saves', 'world.dat'), pack.id);
    assert.equal(await packStatus(pack, dir), 'installed');
    assert.equal(await installPack(pack, dir, f.cache), 'installed');
  }
  assert.deepEqual(f.requests, []);
  const updated = await updateCustomPack(f.root, first.id, { name: 'Новая сборка', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.14' });
  assert.equal(updated.id, first.id);
  assert.equal(updated.bannerUrl, bannerUrl);
  assert.equal((await updateCustomPack(f.root, first.id, { cover: null })).bannerUrl, '');
  await assert.rejects(fs.stat(coverFile), { code: 'ENOENT' });
  assert.deepEqual((await listCustomPacks(f.root)).map(p => p.id).sort(), [first.id, second.id].sort());
  await assert.rejects(updateCustomPack(f.root, first.id, { cover: 'file:///outside.png' }), /обложку/);
  await assert.rejects(createCustomPack(f.root, { ...draft, mcVersion: '../other' }));
  await assert.rejects(deleteCustomPack(f.root, 'vanilla-plus', () => assert.fail('cannot remove a catalog pack')));
  await assert.rejects(deleteCustomPack(f.root, first.id, () => { throw Error('trash failed'); }), /trash failed/);
  assert.equal((await getCustomPack(f.root, first.id)).name, 'Новая сборка');
  const recycled = path.join(f.root, 'recycled');
  await deleteCustomPack(f.root, first.id, async dir => {
    assert.equal(dir, path.join(instances, first.id));
    await fs.rename(dir, recycled);
  });
  assert.equal(await fs.readFile(path.join(recycled, 'saves', 'world.dat'), 'utf8'), first.id);
  assert.equal(await fs.readFile(path.join(instances, second.id, 'saves', 'world.dat'), 'utf8'), second.id);
  assert.deepEqual(await listCustomPacks(f.root), [second]);
  assert.deepEqual(await fs.readdir(path.join(recycled, '.obsidian')), ['instance.json']);
  const restoredDir = path.join(instances, first.id);
  await fs.rename(recycled, restoredDir);
  const restored = await updateCustomPack(f.root, first.id, { name: 'Восстановлена' });
  assert.equal(await installPack(restored, restoredDir, f.cache), 'installed');
  await deleteCustomPack(f.root, first.id, target => fs.rename(target, recycled));
  const broken = await createCustomPack(f.root, draft);
  await fs.writeFile(path.join(instances, broken.id, '.obsidian', 'instance.json'), 'bad JSON');
  const warnings = [];
  assert.deepEqual(await listCustomPacks(f.root, msg => warnings.push(msg)), [second]);
  assert.ok(warnings[0].includes(broken.id));
});

test('native cover selections serve a preview and copy the same bytes into the selected instance', async t => {
  const f = await fixture(t);
  const picker = new CoverPicker();
  const parent = {};
  const choose = (filePaths) => picker.choose({ showOpenDialog: async (owner, options) => {
    assert.equal(owner, parent);
    assert.deepEqual(options.properties, ['openFile']);
    assert.deepEqual(options.filters[0].extensions, ['png', 'jpg', 'jpeg', 'webp']);
    return { canceled: !filePaths.length, filePaths };
  } }, parent);
  const response = url => coverResponse(new Request(url), f.root, picker);
  // A one-pixel lossless WebP.
  const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  const selected = path.join(f.root, 'Мой баннер.WEBP');
  await fs.writeFile(selected, webp);
  const preview = await choose([selected]);
  await fs.unlink(selected);
  assert.equal(await choose([]), null);
  assert.match(preview, /^obsidian-cover:\/\/draft\//);
  const draftImage = await response(preview);
  assert.equal(draftImage.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await draftImage.arrayBuffer()), webp);

  const pack = await createCustomPack(f.root, { name: 'Обложка', mcVersion: '1.21.1', loader: 'vanilla', cover: picker.resolve(preview) });
  const dir = path.join(f.root, 'instances', pack.id);
  const metadata = JSON.parse(await fs.readFile(path.join(dir, '.obsidian', 'instance.json'), 'utf8'));
  assert.equal(metadata.cover, 'cover.webp');
  assert.deepEqual(await fs.readFile(path.join(dir, metadata.cover)), webp);
  assert.deepEqual(Buffer.from(await (await response(pack.bannerUrl)).arrayBuffer()), webp);
  assert.equal(await exportCustomCover(f.root, pack.id), 'data:image/webp;base64,' + webp.toString('base64'));

  const otherSource = path.join(__dirname, '../../public/art/player.png');
  const nextPreview = await choose([otherSource]);
  assert.equal((await response(preview)).status, 404);
  assert.throws(() => picker.resolve(preview), /обложку/);
  const updated = await updateCustomPack(f.root, pack.id, { cover: picker.resolve(nextPreview) });
  assert.notEqual(updated.bannerUrl, pack.bannerUrl);
  await assert.rejects(fs.stat(path.join(dir, 'cover.webp')), { code: 'ENOENT' });
  assert.equal((await response(pack.bannerUrl)).status, 404);
  assert.equal((await response(updated.bannerUrl)).headers.get('content-type'), 'image/png');
  await fs.unlink(path.join(dir, 'cover.png'));
  assert.equal((await response(updated.bannerUrl)).status, 404);
  const repaired = await updateCustomPack(f.root, pack.id, { cover: picker.resolve(nextPreview) });
  assert.deepEqual(Buffer.from(await (await response(repaired.bannerUrl)).arrayBuffer()), await fs.readFile(otherSource));
});

test('legacy embedded and empty covers migrate without changing instance files', async t => {
  const f = await fixture(t);
  const draft = { name: 'Архив', mcVersion: '1.7.10', loader: 'vanilla' };
  const pack = await createCustomPack(f.root, draft);
  const root = path.join(f.root, 'instances', pack.id), meta = path.join(root, '.obsidian');
  const record = path.join(meta, 'instance.json');
  const world = path.join(root, 'saves', 'world.dat');
  await fs.writeFile(world, 'survival');
  const legacy = { id: pack.id, ...draft, format: 1, cover: '' };
  await fs.writeFile(record, JSON.stringify(legacy));
  assert.deepEqual(await getCustomPack(f.root, pack.id), pack);
  assert.equal(JSON.parse(await fs.readFile(record, 'utf8')).cover, null);

  // A valid PNG whose Base64 text exceeded the general JSON reader's 8 MiB limit.
  const png = await fs.readFile(path.join(__dirname, '../../public/art/player.png'));
  const chunk = Buffer.alloc(6 * 1024 * 1024 + 12, 32);
  chunk.writeUInt32BE(chunk.length - 12, 0);
  chunk.write('tEXtComment\0', 4, 'ascii');
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const bytes = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
  await fs.writeFile(record, JSON.stringify({ ...legacy, cover: 'data:image/png;base64,' + bytes.toString('base64') }));
  // Simulate a migration interrupted after the journal and before the commit.
  const token = randomUUID();
  await fs.mkdir(path.join(meta, 'work-' + token));
  await fs.writeFile(path.join(meta, 'transaction.json'), JSON.stringify({ token, receiptName: 'instance.json', steps: [] }));
  const migrated = await getCustomPack(f.root, pack.id);
  assert.equal(migrated.id, pack.id);
  assert.match(migrated.bannerUrl, /\/cover\.png\?v=/);
  assert.deepEqual(await fs.readFile(path.join(root, 'cover.png')), bytes);
  assert.ok((await fs.stat(record)).size < 1024);
  assert.equal(JSON.parse(await fs.readFile(record, 'utf8')).format, 2);
  assert.equal(await fs.readFile(world, 'utf8'), 'survival');
});

test('a version-only update migrates older receipts offline and preserves worlds and screenshots', async t => {
  const f = await fixture(t);
  const raw = f.create([['config/example.cfg', 'same']], 'archive').raw;
  delete raw.files[0].url; // SHA-only members can be restored from the archive.
  const [pack] = validateCatalog([{ ...raw, packVersion: '1.0.0' }], address);
  await installPack(pack, f.instance, f.cache);
  const registry = path.join(f.instance, '.obsidian', 'receipt.json');
  const legacy = JSON.parse(await fs.readFile(registry, 'utf8'));
  delete legacy.packVersion;
  await fs.writeFile(registry, JSON.stringify(legacy));
  await fs.writeFile(path.join(f.instance, 'saves', 'world.dat'), 'world');
  await fs.writeFile(path.join(f.instance, 'screenshots', 'shot.png'), 'image');
  const next = { ...pack, packVersion: '1.1.0' };
  f.responses.clear();
  f.requests.length = 0;
  assert.equal(await packStatus(next, f.instance), 'update');
  await installPack(next, f.instance, f.cache);
  assert.equal(await packStatus(next, f.instance), 'installed');
  assert.equal(JSON.parse(await fs.readFile(registry, 'utf8')).packVersion, '1.1.0');
  assert.equal(await f.read('saves/world.dat'), 'world');
  assert.equal(await f.read('screenshots/shot.png'), 'image');
  assert.deepEqual(f.requests, []);
  assert.equal(await packStatus({ ...next, packVersion: '1.1.1' }, f.instance), 'update');
});

test('direct files without a published hash are pinned locally and refetched for a new pack version', async t => {
  const f = await fixture(t);
  const raw = f.create([['config/direct.cfg', 'first']], 'direct').raw;
  delete raw.archiveUrl;
  delete raw.sha1;
  delete raw.files[0].sha1;
  delete raw.files[0].size;
  const [pack] = validateCatalog([{ ...raw, packVersion: '2.0' }], address);
  await installPack(pack, f.instance, f.cache);
  assert.equal(await f.read('config/direct.cfg'), 'first');
  const url = pack.files[0].url;
  assert.deepEqual(f.requests, [url]);
  f.responses.delete(url);
  await fs.writeFile(path.join(f.instance, 'config/direct.cfg'), 'edited');
  await installPack(pack, f.instance, f.cache);
  assert.equal(await f.read('config/direct.cfg'), 'first');
  assert.deepEqual(f.requests, [url]);
  const next = { ...pack, packVersion: '2.1' };
  await assert.rejects(installPack(next, f.instance, f.cache), /сети/);
  assert.equal(await packStatus(pack, f.instance), 'installed');
  f.responses.set(url, 'second');
  await installPack(next, f.instance, f.cache);
  assert.equal(await f.read('config/direct.cfg'), 'second');
  const receipt = JSON.parse(await fs.readFile(path.join(f.instance, '.obsidian', 'receipt.json')));
  assert.equal(receipt.base[0].sha1, hash('second'));
  assert.equal(receipt.packVersion, '2.1');
  for (const name of ['saves/world.dat', 'screenshots/screen.png']) {
    assert.throws(() => validateCatalog([{ ...raw, files: [{ path: name, url }] }], address), /каталог/);
  }
});

test('a removed author JAR stays absent after verification and catalog updates', async t => {
  const f = await fixture(t);
  const first = f.create([['mods/core.jar', 'one']], '1').pack;
  await installPack(first, f.instance, f.cache);
  await fs.unlink(path.join(f.instance, 'mods/core.jar'));
  await fs.writeFile(path.join(f.instance, '.obsidian', 'user-mods.json'), JSON.stringify({ format: 1, files: [], removed: ['mods/core.jar'] }));
  assert.equal(await packStatus(first, f.instance), 'installed');
  assert.deepEqual(await managedPaths(f.instance), []);
  const next = f.create([['mods/core.jar', 'two'], ['config/new.cfg', 'new']], '2').pack;
  f.requests.length = 0;
  await installPack(next, f.instance, f.cache);
  assert.deepEqual(f.requests, [next.files[1].url]);
  await assert.rejects(f.read('mods/core.jar'), { code: 'ENOENT' });
  assert.equal(await f.read('config/new.cfg'), 'new');
  assert.equal(await packStatus(next, f.instance), 'installed');
});

test('an author pack cannot add a second enabled copy of a user Modrinth project under another name', async t => {
  const f = await fixture(t);
  const raw = f.create([['config/author.cfg', 'ok']], 'author').raw;
  const canonical = 'https://cdn.modrinth.com/data/core/versions/v1/core.jar';
  const bytes = Buffer.from('identical');
  const sha1 = hash(bytes);
  raw.modrinth = [{ project: 'core', versionId: 'v1' }];
  f.responses.set('https://api.modrinth.com/v2/version/v1', JSON.stringify({
    project_id: 'core', id: 'v1', game_versions: ['1.21.1'], loaders: ['fabric'], dependencies: [],
    files: [{ primary: true, filename: 'core.jar', url: canonical, size: bytes.length, hashes: { sha1 } }],
  }));
  const [pack] = validateCatalog([raw], address);
  const meta = path.join(f.instance, '.obsidian'), mods = path.join(f.instance, 'mods');
  await fs.mkdir(meta, { recursive: true });
  await fs.mkdir(mods);
  await fs.writeFile(path.join(mods, 'my-alias.jar'), bytes);
  await fs.writeFile(path.join(meta, 'user-mods.json'), JSON.stringify({ format: 1, removed: [], files: [
    { path: 'mods/my-alias.jar', projectId: 'core', versionId: 'v1', url: canonical, sha1, size: bytes.length },
  ] }));
  await assert.rejects(installPack(pack, f.instance, f.cache), /my-alias\.jar/);
  assert.deepEqual(await fs.readdir(mods), ['my-alias.jar']);
  await fs.rename(path.join(mods, 'my-alias.jar'), path.join(mods, 'my-alias.jar.disabled'));
  f.responses.set(canonical, bytes);
  await installPack(pack, f.instance, f.cache);
  assert.deepEqual((await fs.readdir(mods)).sort(), ['core.jar', 'my-alias.jar.disabled']);
});
