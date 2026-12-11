const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const AdmZip = require('adm-zip');
const { allowed, artifact, libraryPlan, forgeProfile } = require('./manifests.cjs');
const { splitArguments, gameArguments } = require('./process.cjs');
const { javaMajor, findJava, installJava } = require('./java.cjs');
const { download, safePath } = require('./io.cjs');
const { launchGame, listVersions, listLoaderVersions, validVersionId, requiredJavaMajor } = require('./index.cjs');
const { installCommunityPack } = require('../community.cjs');

const sha1 = data => createHash('sha1').update(data).digest('hex');

async function scratch(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-runtime-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('platform rules, quoted JVM flags, native classifiers and archive paths', () => {
  const env = { os: 'windows', arch: 'x64', version: '10.0.1', features: { has_custom_resolution: true } };
  assert.ok(allowed([{ action: 'allow' }, { action: 'disallow', os: { arch: 'x86' } }], env));
  assert.equal(allowed([{ action: 'allow' }, { action: 'disallow', os: { arch: 'x86_64', version: '^10' } }], env), false);
  assert.ok(allowed([{ action: 'allow', features: { has_custom_resolution: true, is_demo_user: false } }], env));
  assert.deepEqual(splitArguments('-Da="C:\\Game Folder\\mods" "-Db=two words" ""'), ['-Da=C:\\Game Folder\\mods', '-Db=two words', '']);
  assert.throws(() => splitArguments('-Da="oops'));
  assert.equal(artifact('org.lwjgl:lwjgl:3.3.3:natives-windows').relative, 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar');
  assert.equal(javaMajor('java version "1.8.0_451"'), 8);
  assert.equal(javaMajor('openjdk version "21.0.8" 2025-07-15'), 21);
  for (const input of ['../../a', 'C:\\escape', '\\\\server\\share', 'modules/a:stream', 'con.txt']) {
    assert.throws(() => safePath('/test', input));
  }
});

test('Minecraft Java requirements retain modern minimums and respect newer runtime metadata', () => {
  for (const [version, expected] of [
    ['1.16.5', 8], ['1.17.1', 16], ['1.18', 17], ['1.19.4', 17], ['1.20', 17], ['1.20.4', 17],
    ['1.20.5', 21], ['1.20.6', 21], ['1.21.1', 21],
  ]) {
    assert.equal(requiredJavaMajor(version, []), expected, version);
    assert.equal(requiredJavaMajor(version, [{ javaVersion: { majorVersion: 8 } }]), expected, version + ' custom metadata');
  }
  assert.equal(requiredJavaMajor('24w14a', [{ javaVersion: { majorVersion: 21 } }]), 21);
  assert.equal(requiredJavaMajor('26.1', [{ javaVersion: { majorVersion: 25 } }]), 25);
  assert.equal(requiredJavaMajor('b1.3_01', []), 8);
});

test('hash mismatch never promotes a partial download over an existing file', async t => {
  const directory = await scratch(t);
  const target = path.join(directory, 'library.jar');
  await fs.writeFile(target, 'previous');
  t.mock.method(globalThis, 'fetch', async () => new Response('incorrect'));
  await assert.rejects(download({ file: target, url: 'https://example.invalid/artifact', sha1: sha1('expected') }), /хэш/);
  assert.equal(await fs.readFile(target, 'utf8'), 'previous');
  assert.deepEqual(await fs.readdir(directory), ['library.jar']);
});

test('all Mojang version types and exact compatible loader builds survive a network outage', async t => {
  const root = await scratch(t);
  const versions = [
    ['1.21.1', 'release'], ['3D Shareware v1.34', 'snapshot'], ['b1.3_01', 'old_beta'], ['rd-132211', 'old_alpha'],
  ].map(([id, type]) => ({ id, type, releaseTime: '2019-04-01T00:00:00Z', url: 'https://example.invalid/' + encodeURIComponent(id), sha1: sha1(id) }));
  const urls = [];
  let online = true;
  t.mock.method(globalThis, 'fetch', async target => {
    urls.push(target.pathname);
    if (!online) throw Error('offline');
    if (target.hostname === 'piston-meta.mojang.com') return Response.json({ versions });
    if (target.pathname.endsWith('/versions/game')) return Response.json([{ version: '1.21.1' }]);
    if (target.pathname.endsWith('/loader/1.21.1')) return Response.json([
      { loader: { version: '0.17.0-beta', stable: false }, intermediary: { version: '1.21.1' } },
      { loader: { version: '0.16.14', stable: true }, intermediary: { version: '1.21.1' } },
    ]);
    if (target.pathname.endsWith('maven-metadata.xml')) {
      return new Response('<versions><version>1.21-51.0.2</version><version>1.21-51.0.10</version>' +
        '<version>1.21-pre1-50.0.2</version><version>1.21.1-52.1.0</version>' +
        '<version>1.5.2-7.8.1.738</version><version>1.5.2-7.8.0.700</version></versions>');
    }
    if (target.pathname.endsWith('/index_1.5.2.html')) return new Response('<html><title>Minecraft Forge</title>' +
      '<a href="/forge-1.5.2-7.8.1.738-installer.jar">Installer</a>' +
      '<a href="/forge-1.5.2-7.8.0.700-universal.zip">Universal</a></html>');
    throw Error('unexpected URL ' + target);
  });
  const [rows, second] = await Promise.all([listVersions(root), listVersions(root)]);
  assert.deepEqual(rows.map(row => [row.id, row.type]), versions.map(row => [row.id, row.type]));
  assert.deepEqual(rows, second);
  assert.equal(urls.length, 1);
  assert.ok(rows.every(row => validVersionId(row.id)));
  assert.equal(validVersionId('../snapshot'), false);
  assert.deepEqual(await listLoaderVersions('fabric', '1.21.1', root), ['0.16.14', '0.17.0-beta']);
  assert.deepEqual(await listLoaderVersions('fabric', 'b1.3_01', root), []);
  assert.deepEqual(await listLoaderVersions('forge', '1.21', root), ['51.0.10', '51.0.2']);
  const count = urls.length;
  assert.deepEqual(await listLoaderVersions('forge', '1.21.1', root), ['52.1.0']);
  assert.equal(urls.length, count);
  assert.deepEqual(await listLoaderVersions('forge', '1.5.2', root), ['7.8.1.738']);
  const metadata = path.join(root, 'metadata');
  for (const name of await fs.readdir(metadata)) await fs.utimes(path.join(metadata, name), new Date(0), new Date(0));
  const later = Date.now() + 10 * 60 * 1000;
  t.mock.method(Date, 'now', () => later);
  online = false;
  assert.deepEqual(await listVersions(root), rows);
  assert.deepEqual(await listLoaderVersions('forge', '1.21', root), ['51.0.10', '51.0.2']);
  assert.deepEqual(await listLoaderVersions('fabric', '1.21.1', root), ['0.16.14', '0.17.0-beta']);
  const olderInstall = path.join(root, 'previous-launcher'), id = 'fabric-loader-0.16.14-1.21.1';
  const profileDir = path.join(olderInstall, 'versions', id);
  await fs.mkdir(profileDir, { recursive: true });
  await fs.writeFile(path.join(profileDir, id + '.json'), JSON.stringify({ id, inheritsFrom: '1.21.1' }));
  assert.deepEqual(await listLoaderVersions('fabric', '1.21.1', olderInstall), ['0.16.14']);
  await assert.rejects(listVersions(path.join(root, 'empty')), /подключение к сети/);
});

test('applet-era versions retain their positional arguments and native-only dependencies', () => {
  const env = { os: 'windows', arch: 'x64', version: '10', features: {} };
  const profile = { id: 'b1.7.3', type: 'old_beta', mainClass: 'net.minecraft.launchwrapper.Launch',
    libraries: [{ name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.1', natives: { windows: 'natives-windows' } }],
    minecraftArguments: '${auth_player_name} ${auth_session} --gameDir ${game_directory}' };
  const libraries = libraryPlan('shared', [profile], env);
  assert.equal(libraries.classpath.length, 0);
  assert.equal(libraries.natives.length, 1);
  assert.equal(libraries.jobs.length, 1);
  const plan = gameArguments({ profiles: [profile], account: { name: 'Test', uuid: '1'.repeat(32), type: 'offline' },
    settings: { ramGb: 2, width: 1280, height: 720 }, root: 'shared', instanceDir: 'beta', nativesDir: 'natives',
    libraries: [], client: 'client.jar', assets: { directory: 'assets', index: 'legacy', legacy: 'legacy' }, logArgs: [] });
  assert.deepEqual(plan.game, ['Test', '0', '--gameDir', 'beta']);
});

test('legacy Forge installs the bundled client jar, repairs it offline and upgrades old Maven URLs', async t => {
  const root = await scratch(t);
  const zip = new AdmZip();
  const mc = '1.7.10', loader = '10.13.4.1614-1.7.10', full = mc + '-' + loader;
  const coordinates = 'net.minecraftforge:forge:' + full;
  const artifactName = 'forge-' + full + '-universal.jar';
  const profile = {
    id: mc + '-Forge' + loader, inheritsFrom: mc, mainClass: 'net.minecraft.launchwrapper.Launch',
    libraries: [
      { name: coordinates, url: 'http://files.minecraftforge.net/maven/' },
      { name: 'example:server-only:1.0', clientreq: false },
    ],
  };
  zip.addFile('install_profile.json', Buffer.from(JSON.stringify({
    install: { path: coordinates, filePath: artifactName, minecraft: mc }, versionInfo: profile,
  })));
  const universal = Buffer.from('bundled client jar');
  zip.addFile(artifactName, universal);
  const archive = zip.toBuffer();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async target => {
    requests++;
    if (target.href.endsWith('-installer.jar.sha1')) return new Response(sha1(archive));
    if (target.href.endsWith('-installer.jar')) return new Response(archive);
    throw Error('unexpected URL ' + target);
  });
  const pack = { mcVersion: mc, loaderVersion: loader };
  assert.deepEqual(await forgeProfile(root, pack, '', undefined), profile);
  const plan = libraryPlan(root, [profile]);
  assert.equal(plan.jobs.length, 1);
  assert.ok(plan.jobs[0].url.startsWith('https://maven.minecraftforge.net/'));
  assert.deepEqual(await fs.readFile(plan.jobs[0].file), universal);
  await fs.writeFile(plan.jobs[0].file, 'corrupt');
  assert.deepEqual(await forgeProfile(root, pack, '', undefined), profile);
  assert.deepEqual(await fs.readFile(plan.jobs[0].file), universal);
  assert.equal(requests, 2);
});

// A tiny process implementing java -version lets this test exercise the actual
// spawn/exit/log lifecycle without installing Minecraft or needing a game account.
async function testJava(directory, major = 21) {
  // For the Forge test this process also emulates the documented installer CLI,
  // publishing the prepared profile and the output of a client-side processor.
  if (process.platform !== 'win32') {
    const file = path.join(directory, 'java');
    const script = `#!/bin/sh
if [ "$1" = "-version" ]; then
  echo 'openjdk version "${major}.0.1"' >&2
  exit 0
fi
if [ "$1" = "-Djava.awt.headless=true" ]; then
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -jar) archive="$2"; shift 2 ;;
      --installClient) dest="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  [ -f "$archive" ] && [ -f "$dest/launcher_profiles.json" ] || exit 6
  cp -R "$(dirname "$0")/installer-output/." "$dest/" || exit 7
  echo install >> "$dest/fixture-installs.txt"
  exit 0
fi
printf '%s\\n' "$@"
`;
    await fs.writeFile(file, script, { mode: 0o700 });
    return file;
  }
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!await fs.stat(csc).catch(() => null)) return null;
  const file = path.join(directory, 'java.exe'), source = path.join(directory, 'Fixture.cs');
  const program = `using System;
using System.IO;
class Fixture {
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == "-version") {
      Console.Error.WriteLine("openjdk version \\"${major}.0.1\\"");
      return 0;
    }
    int option = Array.IndexOf(args, "--installClient");
    if (option >= 0) {
      int archive = Array.IndexOf(args, "-jar");
      string root = args[option + 1];
      if (archive < 0 || !File.Exists(args[archive + 1]) || !File.Exists(Path.Combine(root, "launcher_profiles.json"))) return 6;
      string output = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "installer-output");
      foreach (string file in Directory.GetFiles(output, "*", SearchOption.AllDirectories)) {
        string target = Path.Combine(root, file.Substring(output.Length + 1));
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        File.Copy(file, target, true);
      }
      File.AppendAllText(Path.Combine(root, "fixture-installs.txt"), "install\\n");
      return 0;
    }
    foreach (string arg in args) Console.WriteLine(arg);
    return 0;
  }
}`;
  await fs.writeFile(source, program);
  await promisify(execFile)(csc, ['/nologo', '/out:' + file, source], { windowsHide: true });
  return file;
}

async function javaImageFixture(t, directory, major) {
  const image = path.join(directory, 'temurin'), bin = path.join(image, 'bin');
  await fs.mkdir(bin, { recursive: true });
  const binary = await testJava(bin, major);
  if (!binary) { t.skip('Windows .NET Framework test compiler unavailable'); return null; }
  if (process.platform === 'win32') {
    const zip = new AdmZip();
    zip.addFile('temurin/bin/java.exe', await fs.readFile(binary));
    return zip.toBuffer();
  }
  const archive = path.join(directory, 'runtime.tar.gz');
  await promisify(execFile)('tar', ['-czf', archive, '-C', directory, 'temurin']);
  return fs.readFile(archive);
}

test('Java 17 portable installation verifies and reuses the separate userData runtime directory', async t => {
  const directory = await scratch(t), runtimeDir = path.join(directory, 'userData', 'runtime');
  const archive = await javaImageFixture(t, directory, 17);
  if (!archive) return;
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async target => {
    if (target.hostname === 'api.adoptium.net') {
      assert.match(target.pathname, /\/17\/hotspot$/);
      return Response.json([{ binary: { package: {
        link: 'https://fixtures.invalid/java17.zip', size: archive.length,
        checksum: createHash('sha256').update(archive).digest('hex'),
      } } }]);
    }
    downloads++;
    return new Response(archive);
  });
  const root = path.join(directory, 'library', 'shared');
  const binary = await installJava(17, root, undefined, runtimeDir);
  assert.ok(binary.startsWith(runtimeDir + path.sep));
  assert.equal(await findJava(17, undefined, root, runtimeDir), binary);
  assert.equal(await installJava(17, root, undefined, runtimeDir), binary);
  assert.equal(downloads, 1);
  await assert.rejects(fs.access(path.join(root, 'runtime')), { code: 'ENOENT' });
});

test('a computer without Java downloads a verified Java 21 before launch and can then launch offline', async t => {
  const directory = await scratch(t), runtimeDir = path.join(directory, 'userData', 'runtime');
  const archive = await javaImageFixture(t, directory, 21);
  if (!archive) return;
  // Model a clean PC while retaining the real extraction and java -version processes.
  const access = fs.access;
  t.mock.method(fs, 'access', async (file, ...args) => {
    if (/^java(?:\.exe)?$/i.test(path.basename(file)) && !path.resolve(file).startsWith(directory + path.sep)) {
      throw Object.assign(new Error('Java is not installed'), { code: 'ENOENT' });
    }
    return access(file, ...args);
  });
  const root = path.join(directory, 'userData', 'shared');
  const pack = { id: 'portable-java', mcVersion: '1.20.5', loader: 'vanilla' };
  const client = Buffer.from('fixture Minecraft client');
  const profile = Buffer.from(JSON.stringify({
    id: pack.mcVersion, mainClass: 'fixture.Main', type: 'release', libraries: [],
    downloads: { client: { url: 'https://fixtures.invalid/client', sha1: sha1(client) } },
    arguments: { jvm: ['-cp', '${classpath}'], game: ['--username', '${auth_player_name}'] },
  }));
  let corrupt = true, offline = false, archives = 0;
  t.mock.method(globalThis, 'fetch', async target => {
    if (offline) throw new Error('offline');
    if (target.hostname === 'piston-meta.mojang.com') return Response.json({ versions: [
      { id: pack.mcVersion, url: 'https://fixtures.invalid/profile', sha1: sha1(profile) },
    ] });
    if (target.hostname === 'api.adoptium.net') return Response.json([{ binary: { package: {
      link: 'https://fixtures.invalid/java21.zip', size: archive.length,
      checksum: createHash('sha256').update(archive).digest('hex'),
    } } }]);
    if (target.pathname === '/java21.zip') { archives++; return new Response(corrupt ? Buffer.alloc(archive.length) : archive); }
    if (target.pathname === '/profile') return new Response(profile);
    if (target.pathname === '/client') return new Response(client);
    throw new Error('unexpected URL ' + target);
  });
  assert.equal(await findJava(21, undefined, root, runtimeDir), null);
  const options = { pack, gameRoot: root, runtimeDir, instanceDir: path.join(directory, 'userData', 'instances', pack.id),
    settings: { javaPath: '', ramGb: 2, width: 900, height: 600 },
    account: { type: 'offline', name: 'Test', uuid: '1'.repeat(32) } };
  await assert.rejects(launchGame(options), /хэш/);
  const runtimeHome = path.join(runtimeDir, 'java-21');
  assert.deepEqual(await fs.readdir(runtimeHome), []);
  corrupt = false;
  const run = async () => {
    let onExit;
    const ended = new Promise(resolve => { onExit = resolve; });
    const result = await launchGame({ ...options, onExit });
    assert.equal((await ended).code, 0);
    assert.match(await fs.readFile(result.logPath, 'utf8'), /fixture\.Main/);
  };
  await run();
  assert.ok((await findJava(21, undefined, root, runtimeDir)).startsWith(runtimeDir + path.sep));
  assert.equal(archives, 2);
  offline = true;
  await run();
  assert.equal(archives, 2);
  await assert.rejects(fs.access(path.join(root, 'runtime')), { code: 'ENOENT' });
});

function installPublication(installDir, { mcVersion, loader, loaderVersion }, javaPath, report) {
  return installCommunityPack({
    settings: { installDir, javaPath }, cacheDir: path.join(installDir, 'cache'), report,
    manifest: { format: 1, name: 'Сборка игрока', author: 'Test', description: 'Проверка установки.',
      mcVersion, loader, loaderVersion, cover: null, files: [] },
  });
}

test('community Forge installs its loader before the first launch, merges Java modules and repairs generated libraries offline', async t => {
  const directory = await scratch(t);
  const java = await testJava(directory, 17);
  if (!java) return t.skip('Windows .NET Framework test compiler unavailable');
  const installDir = path.join(directory, 'library with spaces'), gameRoot = path.join(installDir, 'shared');
  const pack = { id: 'forge-test', mcVersion: '1.20.1', loader: 'forge', loaderVersion: '47.3.0' };
  const full = '1.20.1-47.3.0', id = '1.20.1-forge-47.3.0';
  const origin = 'https://example.invalid/';
  const data = new Map(), requests = [];
  const file = (url, contents) => {
    const bytes = Buffer.from(contents);
    data.set(url, bytes);
    return { url, size: bytes.length, sha1: sha1(bytes) };
  };
  const base = {
    id: pack.mcVersion, mainClass: 'net.minecraft.client.main.Main', type: 'release', javaVersion: { majorVersion: 17 },
    downloads: { client: file(origin + 'client', 'vanilla client') }, libraries: [],
    arguments: { jvm: ['-cp', '${classpath}'], game: ['--username', '${auth_player_name}', '--gameDir', '${game_directory}'] },
  };
  const manifest = file(origin + 'base.json', JSON.stringify(base));
  file('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', JSON.stringify({ versions: [{ id: base.id, ...manifest }] }));
  const modules = ['cpw.mods:bootstraplauncher:1.1.2', 'cpw.mods:securejarhandler:2.1.10'];
  const moduleEntries = modules.map(name => {
    const relative = artifact(name).relative;
    return { name, downloads: { artifact: { path: relative, ...file(origin + relative, name) } } };
  });
  const modulePath = moduleEntries.map(lib => '${library_directory}/' + lib.downloads.artifact.path).join('${classpath_separator}');
  const extra = 'net.minecraft:client:1.20.1-20230612.114412:extra', extraPath = artifact(extra).relative;
  const profile = {
    id, inheritsFrom: base.id, mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
    libraries: [...moduleEntries, { name: extra, downloads: { artifact: { path: extraPath, url: '' } } }],
    arguments: { jvm: ['-p', modulePath, '--add-modules', 'ALL-MODULE-PATH'],
      game: ['--launchTarget', 'forgeclient', '--fml.mcVersion', base.id, '--fml.forgeVersion', pack.loaderVersion] },
  };
  const zip = new AdmZip();
  zip.addFile('install_profile.json', Buffer.from(JSON.stringify({
    spec: 1, minecraft: base.id, version: id, json: '/version.json', processors: [{ jar: 'net.minecraftforge:installertools:1.3.0' }],
  })));
  zip.addFile('version.json', Buffer.from(JSON.stringify(profile)));
  const installerUrl = 'https://maven.minecraftforge.net/net/minecraftforge/forge/' + full + '/forge-' + full + '-installer.jar';
  const installer = file(installerUrl, zip.toBuffer());
  file(installerUrl + '.sha1', installer.sha1);
  const fixture = path.join(directory, 'installer-output');
  const versionPath = path.join('versions', id, id + '.json');
  const libraryPath = path.join('libraries', extraPath);
  for (const [relative, contents] of [[versionPath, JSON.stringify(profile)], [libraryPath, 'generated client data']]) {
    await fs.mkdir(path.join(fixture, path.dirname(relative)), { recursive: true });
    await fs.writeFile(path.join(fixture, relative), contents);
  }
  t.mock.method(globalThis, 'fetch', async target => {
    requests.push(target.href);
    if (!data.has(target.href)) throw Error('offline ' + target);
    return new Response(data.get(target.href));
  });
  const wrongLoader = '47.2.0';
  const wrongUrl = installerUrl.replaceAll(full, pack.mcVersion + '-' + wrongLoader);
  const wrongZip = new AdmZip();
  wrongZip.addFile('install_profile.json', Buffer.from(JSON.stringify({ minecraft: '1.19.4', version: id })));
  wrongZip.addFile('version.json', Buffer.from(JSON.stringify(profile)));
  const wrongInstaller = file(wrongUrl, wrongZip.toBuffer());
  file(wrongUrl + '.sha1', wrongInstaller.sha1);
  await assert.rejects(installPublication(installDir, { ...pack, loaderVersion: wrongLoader }, java), /другой версии Minecraft/);
  assert.deepEqual(await fs.readdir(path.join(installDir, 'instances')), []);
  await assert.rejects(fs.access(path.join(gameRoot, 'fixture-installs.txt')), { code: 'ENOENT' });
  const installed = await installPublication(installDir, pack, java);
  const instanceDir = path.join(installDir, 'instances', installed.id);
  assert.equal(installed.loaderVersion, pack.loaderVersion);
  const runs = path.join(gameRoot, 'fixture-installs.txt');
  assert.equal(await fs.readFile(runs, 'utf8'), 'install\n');
  assert.equal(await fs.readFile(path.join(gameRoot, libraryPath), 'utf8'), 'generated client data');
  await assert.rejects(fs.access(path.join(instanceDir, 'logs')), { code: 'ENOENT' });
  requests.length = 0;
  data.clear();
  const run = async () => {
    let onExit;
    const exit = new Promise(resolve => { onExit = resolve; });
    const { logPath } = await launchGame({ pack: installed, instanceDir, gameRoot,
      settings: { javaPath: java, ramGb: 3, width: 900, height: 600, jvmArgs: '' },
      account: { type: 'offline', name: 'Test', uuid: '1'.repeat(32) }, onExit });
    assert.equal((await exit).code, 0);
    return fs.readFile(logPath, 'utf8');
  };
  const log = await run();
  const resolvedModules = moduleEntries.map(lib => path.join(gameRoot, 'libraries') + '/' + lib.downloads.artifact.path).join(path.delimiter);
  assert.ok(log.includes('-p\n' + resolvedModules + '\n--add-modules\nALL-MODULE-PATH'));
  assert.ok(log.includes('cpw.mods.bootstraplauncher.BootstrapLauncher\n--username\nTest\n--gameDir\n' + instanceDir));
  assert.ok(log.includes('--launchTarget\nforgeclient\n--fml.mcVersion\n1.20.1'));
  assert.ok(log.includes(path.join(gameRoot, libraryPath)));
  assert.equal(await fs.readFile(runs, 'utf8'), 'install\n');
  await run();
  assert.equal(await fs.readFile(runs, 'utf8'), 'install\n');
  await fs.writeFile(path.join(gameRoot, libraryPath), 'damaged client output');
  await run();
  assert.equal(await fs.readFile(runs, 'utf8'), 'install\ninstall\n');
  assert.equal(await fs.readFile(path.join(gameRoot, libraryPath), 'utf8'), 'generated client data');
  assert.deepEqual(requests, []);
});

test('community Fabric installs the pinned loader and instance assets, launches offline and repairs corruption', async t => {
  const directory = await scratch(t);
  const java = await testJava(directory);
  if (!java) return t.skip('Windows .NET Framework test compiler unavailable');
  const data = new Map();
  const put = (url, body) => {
    const value = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    data.set(url, value);
    return { url, sha1: sha1(value), size: value.length };
  };
  const origin = 'https://fixtures.invalid/';
  const client = put(origin + 'client', 'client bytes');
  const library = put(origin + 'library', 'derived library');
  const payload = Buffer.from('game resource');
  const hash = sha1(payload);
  put('https://resources.download.minecraft.net/' + hash.slice(0, 2) + '/' + hash, payload.toString());
  const assets = put(origin + 'index', { objects: { 'sounds/test.ogg': { hash, size: payload.length } }, virtual: true, map_to_resources: true });
  const token = key => '$' + '{' + key + '}';
  const base = put(origin + 'profile', {
    id: '1.21.1', type: 'release', javaVersion: { majorVersion: 21 }, mainClass: 'test.Vanilla',
    downloads: { client }, assetIndex: { id: 'test', ...assets },
    libraries: [{ name: 'test:core:1', url: origin }],
    arguments: { jvm: ['-cp', token('classpath')], game: ['--username', token('auth_player_name'), '--accessToken', token('auth_access_token')] }
  });
  put('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', { versions: [{ id: '1.21.1', ...base }] });
  put('https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.16.0/profile/json', {
    id: 'fabric-loader-0.16.0-1.21.1', inheritsFrom: '1.21.1', mainClass: 'test.Fabric',
    libraries: [{ name: 'test:core:2', downloads: { artifact: library } }]
  });
  let offline = false;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async target => {
    const url = target.toString();
    requests.push(url);
    if (offline) throw Error('unexpected network access');
    const bytes = data.get(url);
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  });
  const installDir = path.join(directory, 'library with spaces'), root = path.join(installDir, 'shared');
  const account = { name: 'Test_Player', uuid: '00000000-0000-3000-8000-000000000001', type: 'microsoft', accessToken: 'fixture-access-token' };
  const phases = new Set();
  const choice = { mcVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.0' };
  const fabricUrl = 'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.16.0/profile/json';
  const correctProfile = data.get(fabricUrl);
  const install = () => installPublication(installDir, choice, java, event => phases.add(event.phase));
  data.delete(fabricUrl);
  await assert.rejects(install(), /Fabric Meta.+0\.16\.0.+1\.21\.1/);
  data.set(fabricUrl, Buffer.from('<html>network sign-in required</html>'));
  await assert.rejects(install(), /прочитать ответ/);
  assert.equal(requests.includes(client.url), false);
  assert.deepEqual(await fs.readdir(path.join(installDir, 'instances')), []);
  data.set(fabricUrl, correctProfile);
  const installed = await install();
  assert.deepEqual(await fs.readdir(path.join(installDir, 'instances')), [installed.id]);
  assert.equal(installed.loaderVersion, choice.loaderVersion);
  const instanceDir = path.join(installDir, 'instances', installed.id);
  await assert.rejects(fs.access(path.join(instanceDir, 'logs')), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(instanceDir, 'resources', 'sounds', 'test.ogg')), payload);
  assert.equal(phases.has('launch'), false);
  requests.length = 0;
  offline = true;
  const run = async identity => {
    let ended;
    const exit = new Promise(resolve => { ended = resolve; });
    const result = await launchGame({
      pack: installed, instanceDir, gameRoot: root,
      settings: { ramGb: 4, width: 1280, height: 720, javaPath: java, jvmArgs: '-Dx="two words"' },
      account: identity, onProgress: event => phases.add(event.phase), onExit: ended
    });
    assert.ok(result.pid > 0);
    assert.equal((await exit).code, 0);
    return fs.readFile(result.logPath, 'utf8');
  };
  const first = await run(account);
  assert.match(first, /test\.Fabric/);
  assert.match(first, /-Xmx4096M/);
  assert.match(first, /-Dx=two words/);
  assert.match(first, /core-2\.jar/);
  assert.doesNotMatch(first, /core-1\.jar|fixture-access-token/);
  assert.ok(phases.has('assets') && phases.has('launch'));
  assert.deepEqual(await fs.readFile(path.join(root, 'assets', 'virtual', 'test', 'sounds', 'test.ogg')), payload);
  await run({ ...account, type: 'offline', accessToken: undefined });
  assert.deepEqual(requests, []);
  offline = false;
  await fs.writeFile(path.join(root, 'libraries', 'test', 'core', '2', 'core-2.jar'), 'damaged');
  await run(account);
  assert.deepEqual(requests, [library.url]);
});

test('imported standalone client launches through the existing runtime with inherited vanilla metadata and its own JAR', async t => {
  const directory = await scratch(t);
  const java = await testJava(directory);
  if (!java) return t.skip('Windows .NET Framework test compiler unavailable');
  const { importCustomVersion, customVersionPack } = require('../../dist/services/customVersions.js');
  const gameRoot = path.join(directory, 'shared');
  await fs.mkdir(gameRoot);
  const source = path.join(directory, 'client');
  await fs.mkdir(source);
  const jar = new AdmZip();
  jar.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\r\n\r\n'));
  const jarBytes = jar.toBuffer();
  const id = 'Standalone';
  await fs.writeFile(path.join(source, id + '.jar'), jarBytes);
  await fs.writeFile(path.join(source, id + '.json'), JSON.stringify({
    id, inheritsFrom: '1.21.1', mainClass: 'standalone.CustomMain',
    arguments: { game: ['--custom', 'enabled'] },
    libraries: [{ name: 'fixture:core:2', downloads: { artifact: { url: 'https://fixtures.invalid/library', sha1: sha1('custom library') } } }],
  }));
  const client = await importCustomVersion(gameRoot, source), pack = customVersionPack(client);
  const vanilla = Buffer.from('vanilla client'), library = Buffer.from('custom library');
  const profile = Buffer.from(JSON.stringify({
    id: '1.21.1', type: 'release', mainClass: 'vanilla.Main', javaVersion: { majorVersion: 21 },
    downloads: { client: { url: 'https://fixtures.invalid/client', sha1: sha1(vanilla) } },
    libraries: [{ name: 'fixture:core:1' }],
    arguments: { jvm: ['-cp', '${classpath}'], game: ['--username', '${auth_player_name}'] },
  }));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async target => {
    const url = target.toString();
    requests.push(url);
    if (target.hostname === 'piston-meta.mojang.com') return Response.json({ versions: [
      { id: '1.21.1', url: 'https://fixtures.invalid/profile', sha1: sha1(profile) },
    ] });
    const body = new Map([['https://fixtures.invalid/profile', profile], ['https://fixtures.invalid/client', vanilla],
      ['https://fixtures.invalid/library', library]]).get(url);
    return body ? new Response(body) : new Response(null, { status: 404 });
  });
  let ended;
  const exit = new Promise(resolve => { ended = resolve; });
  const result = await launchGame({ pack, gameRoot, instanceDir: path.join(directory, 'instance'),
    settings: { ramGb: 2, width: 1280, height: 720, javaPath: java },
    account: { name: 'Test_Player', uuid: '1'.repeat(32), type: 'offline' }, onExit: ended });
  assert.equal((await exit).code, 0);
  const log = await fs.readFile(result.logPath, 'utf8');
  assert.match(log, /standalone\.CustomMain/);
  assert.match(log, /--username\r?\nTest_Player/);
  assert.match(log, /--custom\r?\nenabled/);
  assert.match(log, /core-2\.jar/);
  assert.doesNotMatch(log, /core-1\.jar/);
  assert.ok(log.indexOf('Standalone.jar') < log.indexOf('1.21.1.jar'));
  assert.deepEqual(await fs.readFile(path.join(gameRoot, 'versions', id, id + '.jar')), jarBytes);
  assert.equal(requests.some(url => url.includes('Standalone')), false);
});
