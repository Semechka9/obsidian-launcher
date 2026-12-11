const fs = require('node:fs/promises');
const path = require('node:path');
const { findJava, installJava } = require('./java.cjs');
const { batch, validVersionId } = require('./io.cjs');
const { listVersions, listLoaderVersions, vanillaProfile, fabricProfile, forgeProfile, libraryPlan } = require('./manifests.cjs');
const { prepareClient, prepareAssets, loggingArgument, extractNatives } = require('./files.cjs');
const { gameArguments, commandLine, startProcess } = require('./process.cjs');

const forgeQueues = new Map();

async function ensureForge(root, pack, java, report) {
  // Forge installers for different versions also edit the same launcher_profiles.json.
  const pending = (forgeQueues.get(root) || Promise.resolve()).catch(() => {}).then(() => forgeProfile(root, pack, java, report));
  forgeQueues.set(root, pending);
  try { return await pending; }
  finally { if (forgeQueues.get(root) === pending) forgeQueues.delete(root); }
}

function requiredJavaMajor(mcVersion, profiles) {
  const release = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(mcVersion);
  let minimum = 8;
  if (release) {
    const [generation, minor, patch] = release.slice(1).map(part => Number(part || 0));
    if (generation > 1 || minor > 20 || (minor === 20 && patch >= 5)) minimum = 21;
    else if (minor >= 18) minimum = 17;
    else if (minor === 17) minimum = 16;
  }
  const declared = profiles.map(profile => profile.javaVersion?.majorVersion)
    .filter(major => Number.isInteger(major) && major >= 8 && major <= 99);
  return Math.max(minimum, ...declared);
}

async function prepareGame({ pack, instanceDir, gameRoot, runtimeDir, settings, onProgress }) {
  const root = path.resolve(gameRoot);
  instanceDir = path.resolve(instanceDir);
  await fs.mkdir(instanceDir, { recursive: true });
  onProgress?.({ phase: 'metadata', message: 'Проверка профиля Minecraft ' + pack.mcVersion, percent: 0, speedMbps: 0 });
  const custom = pack.customVersion
    ? await require('../../dist/services/customVersions.js').resolveCustomProfiles(root, pack.customVersion, vanillaProfile)
    : null;
  const base = custom?.profiles[0] || await vanillaProfile(root, pack.mcVersion);
  const loader = pack.loader || 'vanilla';
  const profiles = custom?.profiles || [base];
  if (!custom && loader === 'fabric') profiles.push(await fabricProfile(root, pack));
  else if (loader !== 'vanilla' && loader !== 'forge') throw new Error('Неизвестный загрузчик модов: ' + loader);
  const major = requiredJavaMajor(pack.mcVersion, profiles);
  onProgress?.({ phase: 'java', message: 'Поиск Java ' + major, percent: 0, speedMbps: 0 });
  let java = await findJava(major, settings.javaPath, root, runtimeDir);
  if (!java && settings.javaPath?.trim()) throw new Error('Выбранный файл не запускает Java ' + major + '. Проверьте путь к Java в настройках.');
  if (!java) java = await installJava(major, root, onProgress, runtimeDir);
  const baseClient = await prepareClient(root, base, onProgress);
  const client = custom?.clients[0] || baseClient;
  const clientJars = custom ? [...custom.clients.slice(1), baseClient] : undefined;
  if (!custom && loader === 'forge') profiles.push(await ensureForge(root, pack, java, onProgress));
  const libs = libraryPlan(root, profiles);
  await batch(libs.jobs, 'libraries', 'Проверка библиотек', onProgress);
  const resourceProfile = Object.assign({}, ...profiles);
  const assets = await prepareAssets(root, instanceDir, resourceProfile, onProgress);
  const logArgs = await loggingArgument(root, resourceProfile, onProgress);
  return { root, instanceDir, profiles, major, java, client, clientJars, libs, assets, logArgs };
}

async function launchGame(options) {
  const { settings, account, onProgress, onExit } = options;
  const { root, instanceDir, profiles, major, java, client, clientJars, libs, assets, logArgs } = await prepareGame(options);
  const nativesRoot = path.join(root, 'natives');
  await fs.mkdir(nativesRoot, { recursive: true });
  const nativesDir = await fs.mkdtemp(path.join(nativesRoot, 'game-'));
  try {
    await extractNatives(libs.natives, nativesDir);
    const args = gameArguments({ profiles, account, settings, root, instanceDir, nativesDir, client, clientJars,
      libraries: libs.classpath, assets, logArgs });
    const argv = await commandLine(args, major, nativesDir);
    onProgress?.({ phase: 'launch', message: 'Запуск Java-процесса', percent: 100, speedMbps: 0 });
    return await startProcess({ java, args: argv, cwd: instanceDir, nativesDir, account, onExit });
  } catch (error) {
    await fs.rm(nativesDir, { force: true, recursive: true });
    throw error;
  }
}

module.exports = { listVersions, listLoaderVersions, validVersionId, findJava, installJava, requiredJavaMajor, prepareGame, launchGame };
