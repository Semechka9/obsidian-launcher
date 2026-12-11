'use strict';

const { createHash } = require('node:crypto');

const username = /^[A-Za-z0-9_]{3,16}$/;

function uuidText(hex) {
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function offlineProfile(name) {
  if (typeof name !== 'string' || !username.test(name)) {
    throw new Error('Ник должен содержать от 3 до 16 латинских букв, цифр или подчёркиваний.');
  }
  const digest = createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  digest[6] = (digest[6] & 15) | 0x30;
  digest[8] = (digest[8] & 63) | 0x80;
  return {
    type: 'offline', name, uuid: uuidText(digest.toString('hex')),
    avatarUrl: `https://mc-heads.net/avatar/${name}/64`,
    skinUrl: `https://mc-heads.net/skin/${name}`,
  };
}

class AccountManager {
  constructor(store) {
    this.store = store;
    const saved = store.read().account;
    this.offlineName = username.test(saved?.offlineName || '') ? saved.offlineName : 'Obsidian';
    this.revision = 0;
  }

  public() {
    const profile = offlineProfile(this.offlineName);
    return this.profiles ? this.profiles.public(profile) : profile;
  }

  async commit(name, revision, profilePatch = {}) {
    const check = () => { if (revision !== this.revision) throw new Error('Профиль изменился. Повторите действие.'); };
    await this.store.update(state => {
      check();
      const profiles = state.account?.profiles;
      return { ...state, account: { offlineName: name, vault: null,
        profiles: { ...(profiles && typeof profiles === 'object' && !Array.isArray(profiles) ? profiles : {}), ...profilePatch },
      } };
    });
    check();
    this.offlineName = name;
  }

  async setOffline(name) {
    const profile = offlineProfile(name);
    const previous = offlineProfile(this.offlineName);
    const revision = ++this.revision;
    const commit = patch => this.commit(profile.name, revision, patch);
    if (this.profiles) await this.profiles.migrateOffline(previous, profile, commit);
    else await commit();
    return this.public();
  }

  async forLaunch() {
    return offlineProfile(this.offlineName);
  }
}

module.exports = { AccountManager, offlineProfile };
