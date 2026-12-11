'use strict';

// Run "node catalog/build-bundled.cjs" to rebuild the bundled archives and their SHA1 index.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { crc32 } = require('../electron/packs/archive.cjs');

const profiles = [
  {
    id: 'amethyst-horizons', name: 'Amethyst Horizons', version: '1.4.0', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.14',
    description: 'Исследуйте аметистовые пещеры с плавным рендерингом Sodium и поддержкой шейдеров Iris.',
    tags: ['Исследование', 'Шейдеры', 'Оптимизация'], mods: ['Fabric API', 'Sodium', 'Iris', 'CustomSkinLoader'],
    projects: ['fabric-api','sodium','iris','customskinloader'], releasedBefore: '2025-06-01T00:00:00Z',
    block: 'amethyst_block', palette: ['382753','574275','765397','986bbc','bc8bd6','daafee'],
    config: { path: 'config/iris.properties', value: 'enableShaders=true\n' },
  },
  {
    id: 'create-workshop', name: 'Create Workshop', version: '2.1.0', mcVersion: '1.20.1', loader: 'forge', loaderVersion: '47.3.0',
    description: 'Постройте первую мастерскую и превратите её в фабрику. Механизмы Create и рецепты JEI помогут наладить производство.',
    tags: ['Механизмы', 'Автоматизация'], mods: ['Create', 'Just Enough Items', 'CustomSkinLoader'],
    projects: ['create','jei','customskinloader'], releasedBefore: '2024-12-15T00:00:00Z',
    block: 'copper_block', palette: ['643a2e','8f5039','b06b4b','c7845a','dfa275','f0ba8c'],
  },
  {
    id: 'vanilla-plus', name: 'Vanilla Plus', version: '1.2.0', mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.14',
    description: 'Знакомое выживание с плавным рендерингом Sodium и оптимизациями игровой логики Lithium. Для тихих баз и долгих путешествий.',
    tags: ['Ванильная', 'Оптимизация'], mods: ['Sodium', 'Lithium', 'CustomSkinLoader'],
    projects: ['sodium','lithium','customskinloader'], releasedBefore: '2025-06-01T00:00:00Z',
    block: 'moss_block', palette: ['324530','435c32','58753b','6c8b45','819e58','95ae69'],
    config: { path: 'config/lithium.properties', value: '# Lithium uses its default optimizations.\n' },
  },
  {
    id: 'midnight-survival', name: 'Midnight Survival', version: '1.1.0', mcVersion: '1.20.1', loader: 'fabric', loaderVersion: '0.16.14',
    description: 'Спускайтесь в глубокие пещеры под звуки собственных шагов. Отражения звука и детальные шаги меняют атмосферу ночного выживания.',
    tags: ['Выживание', 'Атмосфера'], mods: ['Sound Physics Remastered', 'Presence Footsteps', 'Fabric API', 'CustomSkinLoader'],
    projects: ['sound-physics-remastered','presence-footsteps','fabric-api','customskinloader'], releasedBefore: '2024-12-15T00:00:00Z',
    block: 'crying_obsidian', palette: ['191725','272135','3c2c52','593e77','815999','b982d1'],
  },
];

function pngChunk(type, data) {
  const id = Buffer.from(type);
  const length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([id, data])));
  return Buffer.concat([length, id, data, crc]);
}

// One uncompressed DEFLATE block. The pixel textures and the ZIPs reproduce byte-for-byte.
function pngTexture(palette, seed) {
  const shades = palette.map(h => Buffer.from(h,'hex'));
  const raw = Buffer.alloc(16 * 49);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const noise = ((x * 19 + y * 41 + (x ^ y) * 23 + seed * 13) % 17);
    const vein = (x + 2 * y + seed) % 13;
    const shade = vein < 2 ? 4 + (noise % 2) : (noise % 4);
    shades[shade].copy(raw, y * 49 + 1 + x * 3);
  }
  let a = 1, b = 0;
  for (const byte of raw) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  const zhead = Buffer.from([0x78, 0x01, 1, 0, 0, 0, 0]), checksum = Buffer.alloc(4), ihdr = Buffer.alloc(13);
  zhead.writeUInt16LE(raw.length, 3); zhead.writeUInt16LE(0xffff ^ raw.length, 5);
  checksum.writeUInt32BE((b * 65536 + a) >>> 0);
  ihdr.writeUInt32BE(16,0); ihdr.writeUInt32BE(16,4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), pngChunk('IHDR', ihdr), pngChunk('IDAT', Buffer.concat([zhead,raw,checksum])), pngChunk('IEND',Buffer.alloc(0))]);
}

function makeZip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const n = Buffer.from(name), data = Buffer.from(content), crc = crc32(data);
    const l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x800, 6); l.writeUInt16LE(0x21, 12);
    l.writeUInt32LE(crc, 14); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); l.copy(c, 8, 6, 28); c.writeUInt32LE(offset, 42);
    local.push(l, n, data); central.push(c,n);
    offset += l.length + n.length + data.length;
  }
  const index = Buffer.concat(central), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50); eocd.writeUInt16LE(files.length,8); eocd.writeUInt16LE(files.length,10);
  eocd.writeUInt32LE(index.length,12); eocd.writeUInt32LE(offset,16);
  return Buffer.concat([...local,index,eocd]);
}

async function build() {
  const packs = [];
  const sha = data => createHash('sha1').update(data).digest('hex');
  await fs.mkdir(path.join(__dirname,'archives'), { recursive: true });
  for (const [i, profile] of profiles.entries()) {
    const { projects, block, palette, config, ...metadata } = profile;
    const name = profile.id + '-textures.zip';
    const packFormat = profile.mcVersion === '1.21.1' ? 34 : 15;
    const texture = makeZip([
      ['pack.mcmeta', JSON.stringify({ pack: { pack_format: packFormat, description: profile.name + ' · Obsidian' } })],
      ['assets/minecraft/textures/block/' + block + '.png', pngTexture(palette,i)],
    ]);
    const members = [['resourcepacks/' + name, texture]];
    if (config) members.push([config.path, Buffer.from(config.value)]);
    const zip = makeZip(members);
    await fs.writeFile(path.join(__dirname,'archives',profile.id + '.zip'), zip);
    const folder = path.join(__dirname,'files',profile.id);
    await fs.mkdir(folder, { recursive: true });
    const files = [];
    for (const [member, data] of members) {
      const filename = path.posix.basename(member);
      await fs.writeFile(path.join(folder,filename), data);
      files.push({ path: member, url: './files/' + profile.id + '/' + filename, sha1: sha(data), size: data.length });
    }
    packs.push({
      ...metadata, packVersion: profile.version, bannerUrl: './art/' + profile.id + '.png', archiveUrl: './archives/' + profile.id + '.zip',
      sha1: sha(zip), files, modrinth: projects.map(project => ({ project })),
    });
  }
  await fs.writeFile(path.join(__dirname,'modpacks.json'), JSON.stringify({packs}, null, 2) + '\n');
}

if (require.main === module) build().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { makeZip };
