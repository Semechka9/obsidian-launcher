const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const { randomUUID } = require('node:crypto');
const { allowed } = require('./manifests.cjs');

function splitArguments(input = '') {
  if (Array.isArray(input)) return input.map(String);
  const args = [];
  let word = '', quote = '', started = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\') {
      let end = i;
      while (input[end] === '\\') end++;
      const count = end - i, next = input[end];
      const beforeQuote = next && (next === quote || (!quote && (next === '"' || next === "'")));
      if (beforeQuote) {
        word += '\\'.repeat(Math.floor(count / 2));
        if (count % 2) { word += next; end++; }
      } else if (count === 1 && !quote && next && /\s/.test(next)) {
        word += next;
        end++;
      } else word += '\\'.repeat(count);
      i = end - 1;
      started = true;
    } else if (quote && ch === quote) {
      quote = '';
    } else if (!quote && (ch === '"' || ch === "'")) {
      quote = ch;
      started = true;
    } else if (!quote && /\s/.test(ch)) {
      if (started) args.push(word);
      word = '';
      started = false;
    } else {
      word += ch;
      started = true;
    }
  }
  if (quote) throw new Error('В аргументах JVM не закрыта кавычка');
  if (started) args.push(word);
  return args;
}

function resolveArguments(items, values) {
  return items.flatMap(item => {
    const raw = typeof item === 'string' ? item : allowed(item.rules) ? item.value : [];
    return (Array.isArray(raw) ? raw : [raw]).map(value => value.replace(/\$\{([^}]+)\}/g, (_token, key) => {
      if (!Object.hasOwn(values, key)) throw new Error('Неизвестный аргумент манифеста: ' + key);
      return String(values[key]);
    }));
  });
}

function gameArguments({ profiles, account, settings, root, instanceDir, nativesDir, client, clientJars, libraries, assets, logArgs }) {
  const base = profiles[0], effective = profiles.at(-1);
  const uuid = String(account.uuid || '').replaceAll('-', '');
  if (!/^[a-f0-9]{32}$/i.test(uuid) || !/^[A-Za-z0-9_]{1,16}$/.test(account.name || '') ||
    !['offline', 'microsoft'].includes(account.type) || (account.type === 'microsoft' && !account.accessToken)) {
    throw new Error('Для запуска нужен действительный игровой профиль');
  }
  const memory = Number(settings.ramGb);
  const width = Number(settings.width), height = Number(settings.height);
  if (!Number.isFinite(memory) || memory < 2 || memory > 32 || ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 32768)) {
    throw new Error('Проверьте объём памяти и разрешение игры в настройках');
  }
  const accessToken = account.type === 'offline' ? '0' : account.accessToken;
  const values = {
    auth_player_name: account.name, auth_uuid: uuid, auth_access_token: accessToken,
    auth_session: account.type === 'offline' ? '0' : 'token:' + accessToken + ':' + uuid,
    auth_xuid: account.xuid || '', clientid: account.clientId || '',
    user_type: account.type === 'microsoft' ? 'msa' : 'legacy', user_properties: '{}', profile_properties: '{}',
    game_directory: instanceDir, natives_directory: nativesDir, library_directory: path.join(root, 'libraries'),
    assets_root: assets.directory, assets_index_name: assets.index, game_assets: assets.legacy,
    version_name: effective.id, version_type: base.type || 'release', resolution_width: width, resolution_height: height,
    launcher_name: 'ObsidianLauncher', launcher_version: '1.0', classpath_separator: path.delimiter,
    // A standalone client may replace vanilla classes; its JAR must precede the base JAR.
    classpath: [...new Set(clientJars ? [client, ...libraries, ...clientJars] : [...libraries, client])].join(path.delimiter), primary_jar: client
  };
  const jvm = [
    ...splitArguments(settings.jvmArgs || ''),
    '-Xms512M', '-Xmx' + Math.round(memory * 1024) + 'M'
  ];
  if (!base.arguments?.jvm) {
    if (process.platform === 'darwin') jvm.push('-XstartOnFirstThread');
    jvm.push('-Djava.library.path=' + nativesDir, '-cp', values.classpath);
  }
  let rawGame = [];
  for (const profile of profiles) {
    jvm.push(...resolveArguments(profile.arguments?.jvm || [], values));
    if (profile.minecraftArguments) rawGame = splitArguments(profile.minecraftArguments);
    rawGame.push(...(profile.arguments?.game || []));
  }
  const game = resolveArguments(rawGame, values);
  // AlphaVanillaTweaker forwards positional arguments to applet-era clients.
  // Extra switches can be interpreted as a multiplayer address and port.
  if (!['old_alpha', 'old_beta'].includes(base.type) && rawGame[0] !== '${auth_player_name}') {
    if (!game.includes('--width')) game.push('--width', String(width));
    if (!game.includes('--height')) game.push('--height', String(height));
  }
  const mainClass = [...profiles].reverse().find(profile => profile.mainClass)?.mainClass;
  if (typeof mainClass !== 'string' || !mainClass) throw new Error('В профиле Minecraft отсутствует mainClass.');
  return { jvm: [...jvm, ...logArgs], mainClass, game, classpath: values.classpath };
}

async function commandLine(args, major, nativesDir) {
  let jvm = args.jvm;
  // CreateProcessW limits the complete command line to 32,767 UTF-16 units.
  if (process.platform === 'win32' && [...jvm, ...args.game].join(' ').length > 22000) {
    if (major >= 9) {
      const file = path.join(nativesDir, 'jvm.args');
      const quote = arg => '"' + arg.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\r', '\\r').replaceAll('\n', '\\n') + '"';
      await fsp.writeFile(file, jvm.map(quote).join('\n'), { mode: 0o600 });
      jvm = ['@' + file];
    } else {
      const AdmZip = require('adm-zip');
      const jar = new AdmZip();
      const header = 'Class-Path: ' + args.classpath.split(path.delimiter).map(item => pathToFileURL(item).href).join(' ');
      const wrapped = header.match(/.{1,69}/g).join('\r\n ');
      jar.addFile('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\r\n' + wrapped + '\r\n\r\n'));
      const file = path.join(nativesDir, 'classpath.jar');
      await fsp.writeFile(file, jar.toBuffer());
      jvm = jvm.map(arg => arg === args.classpath ? file : arg);
    }
  }
  return [...jvm, args.mainClass, ...args.game];
}

async function startProcess({ java, args, cwd, nativesDir, account, onExit }) {
  const logs = path.join(cwd, 'logs');
  await fsp.mkdir(logs, { recursive: true });
  const logPath = path.join(logs, 'obsidian-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8) + '.log');
  const stream = fs.createWriteStream(logPath, { flags: 'wx', mode: 0o600 });
  await new Promise((resolve, reject) => { stream.once('open', resolve); stream.once('error', reject); });
  // The game may print account arguments. Keep the access token out of the launcher log.
  const secrets = [account.accessToken].filter(Boolean);
  let child;
  try { child = spawn(java, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { stream.end(); throw error; }
  const copy = async source => {
    try {
      const lines = createInterface({ input: source, crlfDelay: Infinity });
      for await (let line of lines) {
        for (const secret of secrets) line = line.replaceAll(secret, '[скрыто]');
        if (!stream.destroyed && !stream.write(line + '\n')) await once(stream, 'drain').catch(() => {});
      }
    } catch { source.resume(); }
  };
  const copied = Promise.all([copy(child.stdout), copy(child.stderr)]);
  const flushed = finished(stream).catch(() => {});
  let started = false;
  child.once('close', async (code, signal) => {
    await copied;
    stream.end();
    await Promise.all([flushed, fsp.rm(nativesDir, { recursive: true, force: true }).catch(() => {})]);
    if (started) onExit?.({ code, signal, logPath });
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', () => { started = true; resolve(); });
    child.once('error', reject);
  });
  return { pid: child.pid, logPath };
}

module.exports = { splitArguments, resolveArguments, gameArguments, commandLine, startProcess };
