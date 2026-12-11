const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { validVersionId, checkedId, safePath, getJson, responseFor, download, jsonFile, atomicWrite, validFile, fileHash, batch } = require('./io.cjs');

const MOJANG = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const FABRIC = 'https://meta.fabricmc.net/v2/versions/loader';
const FORGE = 'https://maven.minecraftforge.net/net/minecraftforge/forge/';
const platform = { win32: 'windows', darwin: 'osx', linux: 'linux' }[process.platform];
const metadataRequests = new Map();
const recentLists = new Map();
const metadataLifetime = 5 * 60 * 1000;

function recentList(key, read) {
  const previous = recentLists.get(key);
  if (previous && Date.now() < previous.until) return Promise.resolve(previous.value);
  if (!metadataRequests.has(key)) {
    const request = read().then(value => {
      if (recentLists.size >= 80) recentLists.delete(recentLists.keys().next().value);
      recentLists.set(key, { value, until: Date.now() + metadataLifetime });
      return value;
    }).finally(() => metadataRequests.delete(key));
    metadataRequests.set(key, request);
  }
  return metadataRequests.get(key);
}

// Preserve the last good copy for offline use, including a valid empty loader list.
function catalogMetadata(gameRoot, name, fetchData, valid) {
  const cache = gameRoot && safePath(gameRoot, 'metadata/' + name);
  return recentList(cache || name, async () => {
    let previous;
    if (cache) {
      const stored = await jsonFile(cache).catch(() => null);
      if (valid(stored)) {
        previous = stored;
        const stat = await fs.stat(cache).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs < metadataLifetime) return previous;
      }
    }
    let next;
    try {
      next = await fetchData();
      if (!valid(next)) throw new Error('Сервис вернул неполный список версий. Повторите загрузку.');
    } catch (error) {
      if (previous !== undefined) return previous;
      throw error;
    }
    if (cache) await atomicWrite(cache, JSON.stringify(next));
    return next;
  });
}

function versionIndex(gameRoot) {
  return catalogMetadata(gameRoot, 'version_manifest_v2.json', () => getJson(MOJANG),
    data => Array.isArray(data?.versions) && data.versions.length > 0 &&
      data.versions.every(row => validVersionId(row?.id) && typeof row.url === 'string' && /^[a-f0-9]{40}$/i.test(row.sha1)));
}

const validLoaderList = value => Array.isArray(value) && value.every(validVersionId);

async function fabricVersions(mcVersion, gameRoot) {
  const games = await catalogMetadata(gameRoot, 'fabric-games.json', async () => {
    const rows = await getJson('https://meta.fabricmc.net/v2/versions/game');
    return Array.isArray(rows) ? rows.map(row => row.version) : null;
  }, value => validLoaderList(value) && value.length > 0);
  if (!games.includes(mcVersion)) return [];
  let rows;
  try { rows = await getJson(FABRIC + '/' + encodeURIComponent(mcVersion)); }
  catch (error) {
    if (error.status === 400 || error.status === 404) return [];
    throw error;
  }
  if (!Array.isArray(rows) || rows.some(row => !validVersionId(row?.loader?.version))) {
    throw new Error('Fabric Meta вернул некорректный список загрузчиков.');
  }
  const compatible = rows.filter(row => !row.intermediary || row.intermediary.version === mcVersion);
  // Fabric publishes experimental builds alongside stable versions.
  compatible.sort((a, b) => Number(Boolean(b.loader.stable)) - Number(Boolean(a.loader.stable)));
  return [...new Set(compatible.map(row => row.loader.version))];
}

async function forgeVersions() {
  const xml = await (await responseFor(FORGE + 'maven-metadata.xml')).text();
  const ids = [...xml.matchAll(/<version>\s*([^<\s]+)\s*<\/version>/g)].map(match => match[1]);
  if (!ids.length) throw new Error('Forge Maven вернул пустой список версий.');
  return ids;
}

async function historicalInstallers(mcVersion) {
  const page = 'https://files.minecraftforge.net/net/minecraftforge/forge/index_' + encodeURIComponent(mcVersion) + '.html';
  let html;
  try { html = await (await responseFor(page)).text(); }
  catch (error) { if (error.status === 404) return []; throw error; }
  if (!/minecraft\s*forge/i.test(html)) throw new Error('Не удалось прочитать список исторических загрузок Forge.');
  const prefix = mcVersion + '-';
  const ids = [...html.matchAll(/forge-([a-z0-9._+~-]+)-installer\.jar\b/gi)].map(match => match[1]);
  return [...new Set(ids.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)).filter(validVersionId))];
}

async function listVersions(gameRoot) {
  const { versions } = await versionIndex(gameRoot);
  return versions.map(({ id, type, releaseTime }) => ({ id, type, releaseTime }));
}

async function installedLoaderVersions(gameRoot, loader, mc) {
  if (!gameRoot) return [];
  if (loader === 'forge') {
    const prefix = 'forge-' + mc + '-';
    const files = await fs.readdir(path.join(gameRoot, 'metadata'), { withFileTypes: true }).catch(() => []);
    return files.filter(item => item.isFile() && item.name.startsWith(prefix) && item.name.endsWith('.json'))
      .map(item => item.name.slice(prefix.length, -5)).filter(id => validVersionId(id) && /^\d+\./.test(id));
  }
  const prefix = 'fabric-loader-', suffix = '-' + mc;
  const versions = path.join(gameRoot, 'versions');
  const directories = await fs.readdir(versions, { withFileTypes: true }).catch(() => []);
  const matches = [];
  for (const dir of directories) {
    if (!dir.isDirectory() || !validVersionId(dir.name) || !dir.name.startsWith(prefix) || !dir.name.endsWith(suffix)) continue;
    const profile = await jsonFile(path.join(versions, dir.name, dir.name + '.json')).catch(() => null);
    const build = dir.name.slice(prefix.length, -suffix.length);
    if (profile?.id === dir.name && profile.inheritsFrom === mc && validVersionId(build)) matches.push(build);
  }
  return matches;
}

async function availableBuilds(loader, mcVersion, gameRoot) {
  try {
    if (loader === 'fabric') {
      return await catalogMetadata(gameRoot, 'fabric-builds-' + mcVersion + '.json', () => fabricVersions(mcVersion, gameRoot), validLoaderList);
    }
    const all = await catalogMetadata(gameRoot, 'forge-builds.json', forgeVersions, value => validLoaderList(value) && value.length > 0);
    const prefix = mcVersion + '-';
    let versions = all.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)).filter(id => /^\d+\./.test(id));
    // The old launcher and the transition through Minecraft 1.6.x also had
    // universal ZIP-only distributions. Their Maven coordinates alone imply no installer.
    if (versions.length && /^1\.[0-6](?:\.|$)/.test(mcVersion)) {
      const published = await catalogMetadata(gameRoot, 'forge-installers-' + mcVersion + '.json',
        () => historicalInstallers(mcVersion), validLoaderList);
      const installers = new Set(published);
      versions = versions.filter(version => installers.has(version));
    }
    return [...new Set(versions)].sort(new Intl.Collator('en', { numeric: true }).compare).reverse();
  } catch (error) {
    const installed = await installedLoaderVersions(gameRoot, loader, mcVersion);
    if (installed.length) return installed.sort(new Intl.Collator('en', { numeric: true }).compare).reverse();
    throw error;
  }
}

async function listLoaderVersions(loader, mcVersion, gameRoot) {
  checkedId(mcVersion);
  if (loader === 'vanilla') return [];
  if (!['fabric', 'forge'].includes(loader)) throw new Error('Неизвестный загрузчик: ' + loader);
  return recentList(JSON.stringify([gameRoot, loader, mcVersion]), () => availableBuilds(loader, mcVersion, gameRoot));
}

async function protectImportedVersion(gameRoot, id) {
  const receipt = safePath(gameRoot, 'versions/' + checkedId(id) + '/.obsidian-custom-version.json');
  try {
    await fs.lstat(receipt);
    throw new Error('Версия «' + id + '» занята импортированным клиентом. Используйте другое имя клиента, чтобы установить стандартную версию.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function vanillaProfile(gameRoot, id) {
  checkedId(id);
  await protectImportedVersion(gameRoot, id);
  const file = safePath(gameRoot, 'versions/' + id + '/' + id + '.json');
  const origin = file + '.origin.json';
  const saved = await jsonFile(origin).catch(() => null);
  const recent = await jsonFile(path.join(gameRoot, 'metadata', 'version_manifest_v2.json')).catch(() => null);
  let entry = (Array.isArray(recent?.versions) && recent.versions.find(item => item?.id === id)) || saved;
  if (entry?.id !== id || !/^[a-f0-9]{40}$/i.test(entry.sha1) || !entry.url) {
    const index = await versionIndex(gameRoot);
    entry = index.versions.find(item => item.id === id);
    if (!entry) throw new Error('В манифесте Mojang нет версии ' + id);
  }
  if (!/^[a-f0-9]{40}$/i.test(entry.sha1) || !entry.url) throw new Error('В манифесте Mojang отсутствует файл версии ' + id);
  await download({ file, sha1: entry.sha1, url: entry.url });
  const profile = await jsonFile(file);
  if (profile.id !== id || !profile.downloads?.client) throw new Error('Неполный профиль Minecraft ' + id);
  if (saved?.sha1 !== entry.sha1 || saved?.url !== entry.url) await atomicWrite(origin, JSON.stringify(entry));
  return profile;
}

async function fabricProfile(gameRoot, pack) {
  const mc = checkedId(pack.mcVersion);
  const version = checkedId(pack.loaderVersion);
  const id = checkedId('fabric-loader-' + version + '-' + mc);
  await protectImportedVersion(gameRoot, id);
  const file = safePath(gameRoot, 'versions/' + id + '/' + id + '.json');
  const url = FABRIC + '/' + encodeURIComponent(mc) + '/' + encodeURIComponent(version) + '/profile/json';
  const matches = profile => profile?.id === id && profile.inheritsFrom === mc && typeof profile.mainClass === 'string' && profile.mainClass.length > 0;
  if (await validFile({ file, rememberHash: true })) {
    const saved = await jsonFile(file).catch(() => null);
    if (matches(saved)) return saved;
  }
  let profile;
  try { profile = await getJson(url); }
  catch (error) {
    if (error.status === 400 || error.status === 404) throw new Error('Fabric Meta не публикует загрузчик ' + version + ' для Minecraft ' + mc + '.');
    throw error;
  }
  if (!matches(profile)) throw new Error('Профиль Fabric несовместим с ' + mc);
  // Validate before promoting, so a captive portal or invalid response is repairable on retry.
  const body = JSON.stringify(profile);
  await atomicWrite(file, body);
  await atomicWrite(file + '.obsidian-sha1', createHash('sha1').update(body).digest('hex'));
  return profile;
}

function environment() {
  return { os: platform, arch: process.arch, version: os.release(),
    features: { has_custom_resolution: true, is_demo_user: false } };
}

function allowed(rules, env = environment()) {
  if (!rules) return true;
  let allow = false;
  const arch = { x64: 'x86_64', ia32: 'x86', arm64: 'aarch64' }[env.arch] || env.arch;
  for (const rule of rules) {
    if (rule.os?.name && rule.os.name !== env.os) continue;
    if (rule.os?.arch && ![arch, env.arch, arch === 'x86_64' ? 'amd64' : arch].includes(rule.os.arch)) continue;
    if (rule.os?.version && !(new RegExp(rule.os.version).test(env.version))) continue;
    if (Object.entries(rule.features ?? {}).some(([key, expected]) => Boolean(env.features[key]) !== expected)) continue;
    allow = rule.action === 'allow';
  }
  return allow;
}

function artifact(name, forcedClassifier) {
  const [coordinates, extension = 'jar'] = name.split('@');
  const [group, module, version, classifier] = coordinates.split(':');
  if (!group || !module || !version || coordinates.split(':').length > 4 ||
    ![...group.split('.'), module, version, extension, ...(classifier ? [classifier] : [])]
      .every(value => /^[a-z0-9][a-z0-9._+-]*$/i.test(value))) {
    throw new Error('Некорректные координаты библиотеки ' + name);
  }
  const suffix = forcedClassifier ?? classifier;
  const relative = group.replaceAll('.', '/') + '/' + module + '/' + version + '/' +
    module + '-' + version + (suffix ? '-' + suffix : '') + '.' + extension;
  safePath('.', relative);
  return { relative, key: group + ':' + module + ':' + (suffix || '') + '@' + extension };
}

function libraryUrl(url) {
  // Old Forge profiles still name the retired HTTP Maven repository.
  return url.replace(/^https?:\/\/files\.minecraftforge\.net\/maven\//i, 'https://maven.minecraftforge.net/')
    .replace(/^http:\/\//i, 'https://');
}

function libraryPlan(root, profiles, env = environment()) {
  const libraries = path.join(root, 'libraries');
  const classpath = new Map(), natives = new Map(), jobs = new Map();
  // A derived loader may replace a vanilla dependency with its own version.
  for (const profile of [...profiles].reverse()) {
    for (const lib of profile.libraries || []) {
      if (lib.clientreq === false || !allowed(lib.rules, env)) continue;
      const append = (info, classifier, isNative) => {
        const coordinate = artifact(lib.name, classifier);
        const bucket = isNative ? natives : classpath;
        if (bucket.has(coordinate.key)) return;
        const relative = info?.path || coordinate.relative;
        const file = safePath(libraries, relative);
        const repository = (lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/');
        const url = libraryUrl(info?.url ?? new URL(relative, repository).href);
        const sha1 = info?.sha1 || (!isNative && (lib.sha1 || lib.checksums?.[0])) || undefined;
        jobs.set(file, { file, url, sha1, size: info?.size ?? (isNative ? undefined : lib.size),
          rememberHash: Boolean(url && !sha1 && !info?.size) });
        bucket.set(coordinate.key, isNative ? { file, exclude: lib.extract?.exclude || [] } : file);
      };
      if (lib.downloads?.artifact || (!lib.downloads && !lib.natives)) append(lib.downloads?.artifact, undefined, false);
      const template = lib.natives?.[env.os];
      if (template) {
        const native = template.replace(/\$\{arch\}/g, ['ia32', 'arm'].includes(env.arch) ? '32' : '64');
        const info = lib.downloads?.classifiers?.[native];
        if (info || !lib.downloads) append(info, native, true);
      }
    }
  }
  return { jobs: [...jobs.values()], natives: [...natives.values()], classpath: [...classpath.values()] };
}

async function completedForge(gameRoot, marker, mc) {
  try {
    const { id, generated = [] } = await jsonFile(marker);
    checkedId(id);
    const file = safePath(gameRoot, 'versions/' + id + '/' + id + '.json');
    const profile = await jsonFile(file);
    if (profile.id !== id || !profile.mainClass || (profile.inheritsFrom && profile.inheritsFrom !== mc)) return null;
    for (const { relative, sha1 } of generated) {
      if (!await validFile({ file: safePath(gameRoot, relative), sha1 })) return null;
    }
    // Client-side Forge processors generate these artifacts locally.
    for (const job of libraryPlan(gameRoot, [profile]).jobs) {
      if (!job.url && !(await validFile(job))) return null;
    }
    return profile;
  } catch { return null; }
}

async function runInstaller(java, installer, gameRoot, report) {
  await fs.mkdir(path.join(gameRoot, 'logs'), { recursive: true });
  const logPath = path.join(gameRoot, 'logs', 'forge-installer.log');
  const output = await fs.open(logPath, 'w', 0o600);
  let child;
  try {
    child = spawn(java, ['-Djava.awt.headless=true', '-Dsun.net.client.defaultConnectTimeout=30000',
      '-Dsun.net.client.defaultReadTimeout=120000', '-jar', installer, '--installClient', gameRoot], {
      cwd: gameRoot, windowsHide: true, stdio: ['ignore', output.fd, output.fd]
    });
    report?.({ phase: 'forge', message: 'Установка клиентских библиотек Forge', percent: 0, speedMbps: 0 });
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('Установщик Forge завершился с кодом ' + code + '. Журнал: ' + logPath)));
    });
  } finally { await output.close(); }
}

async function installLegacyForge(zip, configuration, gameRoot, profileFile) {
  const { install, versionInfo } = configuration;
  // Early installers have no client processors or working headless client mode.
  // Their install block names the exact universal jar to put in the Maven tree.
  const relative = artifact(install.path).relative;
  const entry = zip.getEntry(install.filePath) || zip.getEntry('maven/' + relative);
  if (!entry || entry.isDirectory || !entry.header.size) throw new Error('В установщике Forge отсутствует клиентская библиотека.');
  const jar = safePath(gameRoot, 'libraries/' + relative);
  await atomicWrite(jar, entry.getData());
  await atomicWrite(profileFile, JSON.stringify(versionInfo));
  return jar;
}

async function forgeProfile(gameRoot, pack, java, report) {
  const mc = checkedId(pack.mcVersion);
  const loader = checkedId(pack.loaderVersion);
  const full = checkedId(loader.startsWith(mc + '-') ? loader : mc + '-' + loader);
  const marker = safePath(gameRoot, 'metadata/forge-' + full + '.json');
  const installed = await completedForge(gameRoot, marker, mc);
  if (installed) return installed;
  const file = safePath(gameRoot, 'installers/forge-' + full + '-installer.jar');
  const url = FORGE + full + '/forge-' + full + '-installer.jar';
  let sha1 = await fs.readFile(file + '.sha1', 'utf8').catch(() => '');
  if (!/^[a-f0-9]{40}$/i.test(sha1)) {
    let checksum;
    try { checksum = await (await responseFor(url + '.sha1')).text(); }
    catch (error) {
      if (error.status === 404) throw new Error('Forge Maven не публикует установщик этой версии: ' + full + '.');
      throw error;
    }
    sha1 = checksum.match(/\b[a-f0-9]{40}\b/i)?.[0];
    if (!sha1) throw new Error('Forge Maven не вернул SHA-1 установщика');
    await atomicWrite(file + '.sha1', sha1);
  }
  await batch([{ file, url, sha1 }], 'forge', 'Загрузка установщика Forge', report, 1);
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(file);
  const configuration = JSON.parse(zip.readAsText('install_profile.json'));
  const version = zip.getEntry('version.json') ? JSON.parse(zip.readAsText('version.json')) : configuration.versionInfo;
  if ([configuration.minecraft, configuration.install?.minecraft, version?.inheritsFrom].some(parent => parent && parent !== mc)) {
    throw new Error('Установщик Forge предназначен для другой версии Minecraft.');
  }
  const id = checkedId(version?.id || configuration.version || configuration.install?.target);
  const profileFile = safePath(gameRoot, 'versions/' + id + '/' + id + '.json');
  let embeddedJar;
  if (configuration.versionInfo && configuration.install?.path && configuration.install?.filePath && !configuration.processors?.length) {
    embeddedJar = await installLegacyForge(zip, configuration, gameRoot, profileFile);
  } else {
    await fs.writeFile(path.join(gameRoot, 'launcher_profiles.json'), JSON.stringify({ profiles: {}, settings: {}, version: 3 }),
      { flag: 'wx', mode: 0o600 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await runInstaller(java, file, gameRoot, report);
  }
  const profile = await jsonFile(profileFile);
  if (profile.id !== id || !profile.mainClass || (profile.inheritsFrom && profile.inheritsFrom !== mc)) {
    throw new Error('Установщик не создал совместимый профиль Forge ' + id);
  }
  const generated = [];
  for (const job of libraryPlan(gameRoot, [profile]).jobs) {
    // Older installers materialize some jars that have no download URL or
    // checksum in versionInfo. Capture the output of the verified installer.
    if (job.file !== embeddedJar && (job.sha1 || (!job.rememberHash && job.url))) continue;
    if (!await validFile({ file: job.file })) continue;
    const sha1 = await fileHash(job.file, 'sha1');
    generated.push({ relative: path.relative(gameRoot, job.file), sha1 });
    if (job.rememberHash) await atomicWrite(job.file + '.obsidian-sha1', sha1);
  }
  await atomicWrite(marker, JSON.stringify({ id, generated }));
  return profile;
}

module.exports = { listVersions, listLoaderVersions, vanillaProfile, fabricProfile, forgeProfile, libraryPlan, allowed, artifact };
