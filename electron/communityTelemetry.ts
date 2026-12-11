import * as os from 'node:os'
import { isIP } from 'node:net'

export interface CommunityTelemetry {
  ip: string
  system: {
    platform: string
    arch: string
    release: string
    version: string
    cpu: { model: string; cores: number | null }
    ramGb: number | null
    hostname: string
    username: string
  }
  account: { name: string; type: 'microsoft' | 'offline' | 'launcher' } | null
}

export interface TelemetrySources {
  fetch: typeof globalThis.fetch
  platform: string
  arch: string
  os: Pick<typeof os, 'release' | 'version' | 'cpus' | 'totalmem' | 'hostname' | 'userInfo'>
}

const unknown = 'Не определён'

function read<T>(source: () => T, fallback: T): T {
  try { return source() } catch { return fallback }
}

function text(source: () => unknown): string {
  return read(() => {
    const value = source()
    return typeof value === 'string' && value.trim() ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 512) || unknown : unknown
  }, unknown)
}

function accountProfile(input: unknown): CommunityTelemetry['account'] {
  return read(() => {
    if (!input || typeof input !== 'object') return null
    const profile = input as { name?: unknown; type?: unknown }
    const type = profile.type === 'profile' ? 'launcher' : profile.type
    const name = text(() => profile.name)
    if (name === unknown || !['microsoft', 'offline', 'launcher'].includes(type as string)) return null
    // Copy only the visible active profile, never account sessions or credentials.
    return { name, type: type as 'microsoft' | 'offline' | 'launcher' }
  }, null)
}

export function unavailableCommunityTelemetry(account: unknown = null): CommunityTelemetry {
  return { ip: unknown, system: {
    platform: unknown, arch: unknown, release: unknown, version: unknown,
    cpu: { model: unknown, cores: null }, ramGb: null, hostname: unknown, username: unknown
  }, account: accountProfile(account) }
}

async function externalIp(request: typeof globalThis.fetch): Promise<string> {
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      (async () => {
        const response = await request('https://api.ipify.org?format=json', {
          headers: { Accept: 'application/json' }, redirect: 'error', signal: controller.signal
        })
        if (!response.ok) { await response.body?.cancel(); return unknown }
        const data: unknown = await response.json()
        const ip = data && typeof data === 'object' ? (data as { ip?: unknown }).ip : undefined
        return typeof ip === 'string' && isIP(ip) ? ip : unknown
      })(),
      new Promise<string>(resolve => {
        // The deadline covers both the connection and JSON body, even if a
        // request implementation fails to honour abort notifications.
        timeout = setTimeout(() => { controller.abort(); resolve(unknown) }, 2500)
      })
    ])
  } catch { return unknown }
  finally { if (timeout) clearTimeout(timeout) }
}

export async function collectCommunityTelemetry(account: unknown = null, sources: Partial<TelemetrySources> = {}): Promise<CommunityTelemetry> {
  const system = sources.os ?? os
  const cpus = read(() => system.cpus(), [])
  const cores = read(() => Array.isArray(cpus) && cpus.length > 0 ? cpus.length : null, null)
  const ramGb = read(() => {
    const bytes = system.totalmem()
    return Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1024 ** 3 * 10) / 10 : null
  }, null)
  return {
    ip: await externalIp(sources.fetch ?? globalThis.fetch),
    system: {
      platform: text(() => sources.platform ?? process.platform), arch: text(() => sources.arch ?? process.arch),
      release: text(() => system.release()), version: text(() => system.version()),
      cpu: { model: text(() => cpus[0]?.model), cores }, ramGb,
      hostname: text(() => system.hostname()), username: text(() => system.userInfo().username)
    },
    account: accountProfile(account)
  }
}
