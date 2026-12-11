const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { safePath, getJson, batch, atomicWrite, jsonFile } = require('./io.cjs');

const execute = promisify(execFile);
const executable = process.platform === 'win32' ? 'java.exe' : 'java';
const installs = new Map();

function javaMajor(version) {
  const match = /\bversion\s+"(?:1\.)?(\d+)/i.exec(version);
  return match ? Number(match[1]) : null;
}

async function matchesJava(file, major) {
  try {
    await fs.access(file);
    const { stdout, stderr } = await execute(file, ['-version'], { windowsHide: true, timeout: 12000 });
    return javaMajor(stdout + stderr) === major;
  } catch { return false; }
}

function runtimeHome(gameRoot, major, runtimeDir) {
  if (!Number.isInteger(major) || major < 8 || major > 99) throw new Error('Некорректная версия Java');
  const root = runtimeDir ? path.resolve(runtimeDir) : path.join(path.resolve(gameRoot), 'runtime');
  return safePath(root, 'java-' + major);
}

async function managedJava(gameRoot, major, runtimeDir) {
  if (!gameRoot && !runtimeDir) return null;
  try {
    const base = runtimeHome(gameRoot, major, runtimeDir);
    const marker = await jsonFile(path.join(base, 'current.json'));
    const binary = safePath(base, marker.executable);
    return await matchesJava(binary, major) ? binary : null;
  } catch { return null; }
}

async function findJava(major, explicitPath, gameRoot, runtimeDir) {
  major = Number(major);
  if (explicitPath?.trim()) {
    let candidate = path.resolve(explicitPath.trim());
    if ((await fs.stat(candidate).catch(() => null))?.isDirectory()) candidate = path.join(candidate, 'bin', executable);
    if (process.platform === 'win32' && /\\javaw\.exe$/i.test(candidate)) candidate = path.join(path.dirname(candidate), executable);
    return await matchesJava(candidate, major) ? candidate : null;
  }
  const managed = await managedJava(gameRoot, major, runtimeDir);
  if (managed) return managed;
  const homes = new Set([process.env['JAVA_HOME_' + major + '_X64'], process.env.JAVA_HOME, process.env.JDK_HOME].filter(Boolean));
  const candidates = new Set((process.env.PATH || '').split(path.delimiter)
    .filter(Boolean).map(dir => path.resolve(dir.replace(/^"|"$/g, ''), executable)));
  const roots = [path.join(os.homedir(), '.jdks')];
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
      for (const vendor of ['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'Semeru']) roots.push(path.join(base, vendor));
    }
  } else if (process.platform === 'darwin') {
    roots.push('/Library/Java/JavaVirtualMachines', path.join(os.homedir(), 'Library/Java/JavaVirtualMachines'));
  } else roots.push('/usr/lib/jvm', '/usr/java');
  for (const root of roots) {
    for (const item of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!item.isDirectory() && !item.isSymbolicLink()) continue;
      const home = path.join(root, item.name);
      homes.add(home);
      if (process.platform === 'darwin') homes.add(path.join(home, 'Contents', 'Home'));
    }
  }
  for (const home of homes) candidates.add(path.join(home, 'bin', executable));
  for (const file of candidates) if (await matchesJava(file, major)) return file;
  return null;
}

async function javaArchive(major) {
  const platform = { win32: 'windows', linux: 'linux', darwin: 'mac' }[process.platform];
  const arch = { x64: 'x64', arm64: 'aarch64', arm: 'arm', ia32: 'x32', ppc64: 'ppc64le', s390x: 's390x' }[process.arch];
  if (!arch || !platform) throw new Error('Для этой платформы укажите путь к установленной Java в настройках');
  for (const image of ['jre', 'jdk']) {
    const url = 'https://api.adoptium.net/v3/assets/latest/' + major + '/hotspot?architecture=' + arch +
      '&image_type=' + image + '&os=' + platform + '&vendor=eclipse';
    let result;
    try { result = await getJson(url); }
    catch (error) { if (error.message.startsWith('HTTP 404')) continue; throw error; }
    const pkg = result.find(item => item.binary?.package?.link)?.binary.package;
    if (pkg && /^[a-f0-9]{64}$/i.test(pkg.checksum)) return pkg;
  }
  throw new Error('Temurin Java ' + major + ' недоступна для этой платформы. Укажите локальную Java в настройках.');
}

async function extractImage(archive, destination) {
  if (process.platform === 'win32') {
    const AdmZip = require('adm-zip');
    const entries = new AdmZip(archive).getEntries();
    let size = 0;
    for (const entry of entries) {
      const target = safePath(destination, entry.entryName.replace(/\/$/, ''));
      size += entry.header.size;
      if (size > 3 * 1024 ** 3 || ((entry.attr >>> 16) & 0o170000) === 0o120000) {
        throw new Error('Недопустимый элемент в архиве Java');
      }
      if (entry.isDirectory) await fs.mkdir(target, { recursive: true });
      else {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData(), { flag: 'wx' });
      }
    }
  } else {
    const options = { timeout: 180000, maxBuffer: 16 * 1024 ** 2 };
    const listing = await execute('tar', ['-tzf', archive], options);
    for (const line of listing.stdout.split('\n').filter(Boolean)) {
      const relative = line.replace(/^\.\//, '').replace(/\/$/, '');
      if (relative && relative !== '.') safePath(destination, relative);
    }
    // bsdtar and GNU tar reject parent traversal and symlink pivots by default.
    await execute('tar', ['-xzf', archive, '--no-same-owner', '-C', destination], options);
  }
}

async function binaryInImage(root) {
  const directories = [root];
  const absoluteRoot = await fs.realpath(root);
  while (directories.length) {
    const dir = directories.shift();
    const binary = path.join(dir, 'bin', executable);
    const real = await fs.realpath(binary).catch(() => null);
    if (real && real.startsWith(absoluteRoot + path.sep)) return binary;
    if (path.relative(root, dir).split(path.sep).length >= 5) continue;
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (item.isDirectory()) directories.push(path.join(dir, item.name));
    }
  }
  throw new Error('Исполняемый файл Java отсутствует в загруженном архиве');
}

async function install(major, gameRoot, report, runtimeDir) {
  const cached = await managedJava(gameRoot, major, runtimeDir);
  if (cached) return cached;
  const base = runtimeHome(gameRoot, major, runtimeDir);
  await fs.mkdir(base, { recursive: true });
  report?.({ phase: 'java', message: 'Поиск Temurin Java ' + major, percent: 0, speedMbps: 0 });
  const pkg = await javaArchive(major);
  const scratch = await fs.mkdtemp(path.join(base, '.install-'));
  try {
    const archive = path.join(scratch, 'runtime.archive');
    await batch([{ url: pkg.link, file: archive, sha256: pkg.checksum, size: pkg.size }],
      'java', 'Загрузка Java ' + major, report, 1);
    report?.({ phase: 'java', message: 'Распаковка Java ' + major, percent: 100, speedMbps: 0 });
    const image = path.join(scratch, 'image');
    await fs.mkdir(image);
    await extractImage(archive, image);
    const binary = await binaryInImage(image);
    if (!(await matchesJava(binary, major))) throw new Error('Загруженная Java не прошла проверку версии');
    const installed = path.join(base, 'image-' + randomUUID());
    const finalBinary = path.join(installed, path.relative(image, binary));
    await fs.rename(image, installed);
    await atomicWrite(path.join(base, 'current.json'), JSON.stringify({ executable: path.relative(base, finalBinary) }));
    return finalBinary;
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

async function installJava(major, gameRoot, onProgress, runtimeDir) {
  major = Number(major);
  const key = runtimeHome(gameRoot, major, runtimeDir);
  if (!installs.has(key)) installs.set(key, install(major, gameRoot, onProgress, runtimeDir).finally(() => installs.delete(key)));
  return installs.get(key);
}

module.exports = { findJava, installJava, javaMajor };
