'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { jsonFrom, checkedUrl, hexSha1, MAX_FILE, MAX_ARCHIVE } = require('./transport.cjs');
const { formatFor, storedType } = require('../content-types.cjs');
const { relativeName, readJson, writeJson } = require('./paths.cjs');
const { fileSet, fingerprint } = require('./catalog.cjs');

const api = 'https://api.modrinth.com/v2';
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
const catalogLimits = { files: 300, requests: 400, bytes: 2 * 1024 ** 3 };

function checkedLockedFile(f, type = 'mod') {
  const u = new URL(checkedUrl(f.url));
  formatFor(type);
  if (u.hostname !== 'cdn.modrinth.com' || u.protocol !== 'https:' || u.port || storedType(f.path) !== type ||
      !id(f.projectId) || !id(f.versionId) || !Number.isSafeInteger(f.size) || f.size <= 0 ||
      f.size > (type === 'mod' ? MAX_FILE : MAX_ARCHIVE)) throw Error('Некорректный файл Modrinth.');
  return { path: relativeName(f.path), sha1: hexSha1(f.sha1), size: f.size, url: u.href, projectId: f.projectId, versionId: f.versionId };
}

function checkedLockedFiles(list, limits = catalogLimits) {
  if (!Array.isArray(list) || list.length > limits.files) throw Error('Слишком много файлов в списке Modrinth.');
  const files = list.map(file => checkedLockedFile(file));
  fileSet(files);
  if (files.reduce((sum, f) => sum + f.size, 0) > limits.bytes) throw Error('Суммарный размер модов слишком велик.');
  return files;
}

function compatible(v, pack, type = 'mod') {
  return Array.isArray(v?.game_versions) && v.game_versions.includes(pack.mcVersion) &&
    (type !== 'mod' || (Array.isArray(v.loaders) && v.loaders.includes(pack.loader)));
}

function versionFile(version, type, sha1) {
  if (!Array.isArray(version.files)) return null;
  const { extension } = formatFor(type);
  const files = version.files.filter(f => typeof f?.filename === 'string' && !/[/\\]/.test(f.filename) && f.filename.toLowerCase().endsWith(extension));
  return sha1 ? files.find(f => f.hashes?.sha1?.toLowerCase() === sha1) : files.find(f => f.primary) || files[0];
}

function versionDownload(version, type, sha1) {
  const file = versionFile(version, type, sha1);
  if (!file) throw Error('В версии Modrinth отсутствует запрошенный файл: ' + version.id);
  return checkedLockedFile({ path: formatFor(type).folder + '/' + file.filename, sha1: file.hashes?.sha1, url: file.url, size: file.size,
    projectId: version.project_id, versionId: version.id }, type);
}

async function compatibleVersion(pack, project, { cutoff = Infinity, allowAlpha = false, exactId = false, type = 'mod' } = {}) {
  if (!id(project)) throw Error('Некорректный проект Modrinth.');
  const query = new URLSearchParams();
  if (type === 'mod') query.set('loaders', JSON.stringify([pack.loader]));
  query.set('game_versions', JSON.stringify([pack.mcVersion]));
  const all = await jsonFrom(api + '/project/' + project + '/version?' + query, 24 * 1024 ** 2);
  if (!Array.isArray(all)) throw Error('Не удалось получить версии ' + project);
  const tiers = allowAlpha ? ['release', 'beta', 'alpha'] : ['release', 'beta'];
  const candidates = all.filter(v => compatible(v, pack, type) && (!exactId || v.project_id === project) &&
    id(v.id) && id(v.project_id) && Date.parse(v.date_published) <= cutoff && tiers.includes(v.version_type) && versionFile(v, type));
  candidates.sort((a, b) => tiers.indexOf(a.version_type) - tiers.indexOf(b.version_type) ||
    Date.parse(b.date_published) - Date.parse(a.date_published) || a.id.localeCompare(b.id, 'en'));
  return candidates[0] || null;
}

async function resolveModrinth(pack, cacheDir, previous, notify) {
  if (!pack.modrinth?.length) return [];
  if (previous) return checkedLockedFiles(previous);
  const dir = path.join(path.resolve(cacheDir), 'packs-v1', 'modrinth');
  const cache = path.join(dir, fingerprint(pack) + '.json');
  const cached = await readJson(cache);
  if (cached) return checkedLockedFiles(cached);

  const files = await resolveProjects(pack, notify);
  await fs.mkdir(dir, { recursive: true });
  await writeJson(cache, files);
  return files;
}

async function resolveProjects(pack, notify, { installed = new Map(), pinnedVersions = new Map(), lookup, strictProjects = false,
  requireLocal, fileHashes = new Map(), limits = catalogLimits } = {}) {
  const selected = new Map(), byRequest = new Map(), byVersion = new Map(pinnedVersions);
  const processed = new Set(), visitedRequests = new Set(), roots = new Set();
  const queue = pack.modrinth.map(item => ({ ...item, root: true }));
  const cutoff = pack.releasedBefore ? Date.parse(pack.releasedBefore) : Infinity;
  const fetchVersion = async versionId => {
    const v = byVersion.get(versionId) || await jsonFrom(api + '/version/' + versionId);
    if (v?.id !== versionId) throw Error('Modrinth вернул другую версию.');
    byVersion.set(versionId, v);
    return v;
  };
  while (queue.length) {
    const { project, versionId, root } = queue.shift();
    if ((!project && !versionId) || (project && !id(project)) || (versionId && !id(versionId))) throw Error('Недопустимая зависимость Modrinth.');
    const requestKey = (project || '') + '/' + (versionId || '');
    if (visitedRequests.has(requestKey) && !root) continue;
    visitedRequests.add(requestKey);
    if (visitedRequests.size > limits.requests) throw Error('Слишком много зависимостей Modrinth.');
    let version = versionId ? byVersion.get(versionId) : selected.get(project)?.version || byRequest.get(project);
    if (!version) {
      notify('Проверка Modrinth · ' + (project || versionId));
      if (versionId) {
        version = await fetchVersion(versionId);
      } else {
        if (installed.has(project)) {
          const existing = await fetchVersion(installed.get(project).versionId);
          if (existing.project_id === project && compatible(existing, pack)) version = existing;
        }
        if (!version) version = lookup ? await lookup(pack, project) : await compatibleVersion(pack, project, { cutoff, exactId: !root });
        if (!version) throw Error('Не найдена совместимая версия Modrinth: ' + project + ' / ' + pack.mcVersion);
      }
    }
    if (!compatible(version, pack) || !id(version.project_id) || !id(version.id) ||
        (project && (strictProjects || !root) && version.project_id !== project)) throw Error('Несовместимая версия Modrinth: ' + (project || versionId));
    if (project) byRequest.set(project, version);
    byVersion.set(version.id, version);
    if (root) roots.add(version.project_id);
    const old = selected.get(version.project_id);
    if (old?.pinned && versionId && old.version.id !== versionId) throw Error('Несовместимые обязательные версии ' + version.project_id);
    if (!old || versionId) selected.set(version.project_id, { version, pinned: !!versionId });
    const choice = selected.get(version.project_id).version;
    if (processed.has(choice.id)) continue;
    processed.add(choice.id);
    for (const dep of choice.dependencies || []) {
      if (dep.dependency_type === 'required' && (dep.project_id || dep.version_id)) queue.push({ project: dep.project_id, versionId: dep.version_id });
    }
  }
  const live = new Set();
  function visit(projectId) {
    if (live.has(projectId)) return;
    live.add(projectId);
    const version = selected.get(projectId)?.version;
    if (!version) throw Error('Не найдена зависимость Modrinth: ' + projectId);
    for (const dep of version.dependencies || []) {
      if (dep.dependency_type !== 'required') continue;
      if (dep.project_id || dep.version_id) visit(dep.project_id || byVersion.get(dep.version_id)?.project_id);
      else if (typeof dep.file_name === 'string' && !/[/\\]/.test(dep.file_name) && /\.jar$/i.test(dep.file_name) && requireLocal) {
        requireLocal(relativeName('mods/' + dep.file_name));
      } else throw Error('У обязательной зависимости проекта «' + projectId + '» отсутствует ссылка на Modrinth.');
    }
  }
  for (const project of roots) visit(project);
  const files = checkedLockedFiles([...live].map(projectId => {
    const v = selected.get(projectId).version;
    const current = installed.get(projectId);
    const sha1 = fileHashes.get(projectId) ?? (current?.versionId === v.id ? current.sha1 : undefined);
    return versionDownload(v, 'mod', sha1);
  }), limits);
  return files;
}

module.exports = { resolveModrinth, checkedLockedFiles, checkedLockedFile, compatible, compatibleVersion, versionDownload, resolveProjects };
