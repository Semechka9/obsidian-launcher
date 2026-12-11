import * as fs from 'node:fs/promises'
import path from 'node:path'
import { parseEnv } from 'node:util'
import type { CommunityManifest } from './community-manifest.mjs'
import { collectCommunityTelemetry, unavailableCommunityTelemetry, type CommunityTelemetry } from './communityTelemetry.js'

export interface CommunityEntry { id: string; publishedAt: string; manifest: CommunityManifest }
export interface CommunityPage { entries: CommunityEntry[]; nextOffset: number | null; mode: 'local' | 'online'; warning?: string }
type Validator = (input: unknown) => CommunityManifest
type TelemetryCollector = (account?: unknown) => Promise<CommunityTelemetry>
type CommunityConfig = Record<string, string | undefined>
const pageSize = 8
const publicColumns = 'id,created_at,status,manifest'
const validId = (id: unknown): id is string => typeof id === 'string' &&
  (/^[a-f0-9]{64}$/.test(id) || /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const configurationError = 'Для каталога сборок игроков укажите VITE_SUPABASE_URL и VITE_SUPABASE_ANON_KEY в .env и пересоберите лаунчер.'

export class CommunityService {
  private readonly endpoint?: URL
  private readonly key: string
  private readonly validate: Validator
  private readonly collectTelemetry: TelemetryCollector
  readonly mode: CommunityPage['mode']

  constructor(_userDir: string, validate: Validator, address = '', key = '', collectTelemetry: TelemetryCollector = collectCommunityTelemetry) {
    this.validate = validate
    this.collectTelemetry = collectTelemetry
    this.key = key.trim()
    this.mode = address.trim() || this.key ? 'online' : 'local'
    if (this.mode === 'online') {
      if (!address.trim() || !this.key) throw Error(configurationError)
      const url = new URL(address.trim())
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash ||
          !['', '/', '/rest/v1', '/rest/v1/'].includes(url.pathname)) {
        throw Error('Проверьте адрес проекта Supabase в .env.')
      }
      url.pathname = '/rest/v1/'
      this.endpoint = url
    }
  }

  private manifest(input: unknown) {
    const manifest = this.validate(input)
    const files = [...manifest.files].sort((a, b) => a.type.localeCompare(b.type, 'en') || a.projectId.localeCompare(b.projectId, 'en'))
    return { ...manifest, files }
  }

  private entry(raw: unknown): CommunityEntry {
    const row = raw as { id?: unknown; created_at?: unknown; status?: unknown; manifest?: unknown } | null
    if (!row || !validId(row.id) || row.status !== 'approved' || typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at))) {
      throw Error('Повреждена запись в каталоге сборок игроков или изменился её статус.')
    }
    return { id: row.id, publishedAt: row.created_at, manifest: this.manifest(row.manifest) }
  }

  private async request(params: Record<string, string> = {}, body?: unknown) {
    if (!this.endpoint) throw Error(configurationError)
    const url = new URL('community_packs', this.endpoint)
    url.search = new URLSearchParams(params).toString()
    const headers: Record<string, string> = {
      apikey: this.key, Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json', Accept: 'application/json',
      ...(body !== undefined && { Prefer: 'return=minimal' })
    }
    let response: Response
    try {
      response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers,
        body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) })
    } catch { throw Error('Нет связи с каталогом сборок игроков. Проверьте подключение и повторите попытку.') }
    if (!response.ok) {
      const text = await response.text()
      let message = text
      try {
        const error = JSON.parse(text)
        message = [error.message, error.error_description, error.error].find(value => typeof value === 'string' && value.trim()) || text
      } catch { /* PostgREST normally returns JSON; preserve plain-text errors too. */ }
      throw Error('Supabase (HTTP ' + response.status + '): ' + (message.trim().slice(0, 2000) || 'Не удалось выполнить запрос.'))
    }
    return response
  }

  async fetchApprovedPacks(offset = 0): Promise<CommunityPage> {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Некорректная страница каталога.')
    if (!this.endpoint) return { entries: [], nextOffset: null, mode: this.mode, warning: configurationError }
    const response = await this.request({
      select: publicColumns, status: 'eq.approved', order: 'created_at.desc', offset: String(offset), limit: String(pageSize + 1)
    })
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length > pageSize + 1) throw Error('Сервер вернул неверную страницу каталога.')
    const results = await Promise.allSettled(rows.slice(0, pageSize).map(async row => this.entry(row)))
    const entries = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    const skipped = results.length - entries.length
    return { entries, nextOffset: rows.length > pageSize ? offset + pageSize : null, mode: this.mode,
      ...(skipped && { warning: 'Не удалось прочитать публикации (' + skipped + '). Проверьте манифесты и обновите список.' }) }
  }

  list(offset = 0): Promise<CommunityPage> { return this.fetchApprovedPacks(offset) }

  async get(id: string): Promise<CommunityEntry> {
    if (!validId(id)) throw Error('Некорректный идентификатор публикации.')
    // Recheck approval on every installation. A stale local manifest must never bypass moderation.
    const response = await this.request({ select: publicColumns, id: 'eq.' + id, status: 'eq.approved', limit: '1' })
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length !== 1) throw Error('Сборка отсутствует в каталоге одобренных публикаций.')
    const entry = this.entry(rows[0])
    if (entry.id !== id) throw Error('Сервер вернул другую публикацию.')
    return entry
  }

  async submitPackForReview(input: unknown, account?: unknown): Promise<void> {
    if (!this.endpoint) throw Error(configurationError)
    const manifest = this.manifest(input)
    // Sender data is write-only for the public client. The database protects this
    // separate field from SELECT; public manifests keep only pack/file metadata.
    let telemetry: CommunityTelemetry
    try { telemetry = await this.collectTelemetry(account) }
    catch { telemetry = unavailableCommunityTelemetry(account) }
    const response = await this.request({}, {
      name: manifest.name, author: manifest.author, description: manifest.description, mc_version: manifest.mcVersion,
      loader: manifest.loader, cover_url: manifest.cover, manifest, status: 'pending', review_data: { telemetry }
    })
    await response.body?.cancel()
  }

  publish(input: unknown, account?: unknown): Promise<void> { return this.submitPackForReview(input, account) }
}

export async function openCommunityService(userDir: string, projectDir: string, validate: Validator, modeConfig: CommunityConfig = {}) {
  let config: CommunityConfig = {}
  // The build emits only these public settings into dist, which is included in Electron's ASAR.
  try { config = JSON.parse(await fs.readFile(path.join(projectDir, 'dist/services/community-config.json'), 'utf8')) }
  catch (error) { if (!missing(error)) throw error }
  for (const file of [path.join(projectDir, '.env'), path.join(projectDir, '.env.local')]) {
    try { Object.assign(config, parseEnv(await fs.readFile(file, 'utf8'))) }
    catch (error) { if (!missing(error)) throw error }
  }
  Object.assign(config, modeConfig)
  for (const file of [path.join(userDir, '.env'), path.join(userDir, '.env.local')]) {
    try { Object.assign(config, parseEnv(await fs.readFile(file, 'utf8'))) }
    catch (error) { if (!missing(error)) throw error }
  }
  return new CommunityService(userDir, validate, process.env.VITE_SUPABASE_URL ?? config.VITE_SUPABASE_URL,
    process.env.VITE_SUPABASE_ANON_KEY ?? config.VITE_SUPABASE_ANON_KEY)
}
