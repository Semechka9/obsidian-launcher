'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const legacyCopy = /^obsidian-cheat-[a-f0-9]{64}\.jar(?:\.disabled)?$/i;

function report(log, error) {
  if (error?.code === 'ENOENT') return;
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'UNKNOWN';
  try { log('Не удалось очистить старые копии модов (' + code + ').'); }
  catch { /* A logging failure must not prevent the launcher from starting. */ }
}

async function regularDirectory(directory) {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  // Check ancestors too: an install directory can sit inside a Windows junction.
  for (const part of path.relative(current, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  }
  return true;
}

async function removeLegacyModCopies(installDir, log = console.warn) {
  try {
    const instances = path.join(path.resolve(installDir), 'instances');
    if (!await regularDirectory(instances)) return;
    for (const instance of await fs.readdir(instances, { withFileTypes: true })) {
      if (!instance.isDirectory() || instance.isSymbolicLink()) continue;
      const mods = path.join(instances, instance.name, 'mods');
      try {
        if (!await regularDirectory(mods)) continue;
        for (const entry of await fs.readdir(mods, { withFileTypes: true })) {
          if (!legacyCopy.test(entry.name) || !entry.isFile() || entry.isSymbolicLink()) continue;
          try {
            // Recheck the complete directory chain before each individual unlink.
            if (!await regularDirectory(mods)) break;
            const file = path.join(mods, entry.name);
            const stat = await fs.lstat(file);
            if (stat.isFile() && !stat.isSymbolicLink()) await fs.unlink(file);
          } catch (error) { report(log, error); }
        }
      } catch (error) { report(log, error); }
    }
  } catch (error) { report(log, error); }
}

module.exports = { removeLegacyModCopies };
