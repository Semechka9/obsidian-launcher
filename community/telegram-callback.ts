/**
 * Drop-in callback branch for notify-telegram; this file is not a deployed Edge Function.
 * The button producer must use `approve:<UUID>` or `reject:<UUID>` as callback_data.
 * A legacy 64-character hash plus a prefix exceeds Telegram's 64-byte limit.
 */
export interface TelegramCallbackConfig {
  botToken: string
  supabaseUrl: string
  serviceRoleKey: string
  adminUserId: string
  adminChatId?: string
  webhookSecret: string
}

export interface TelegramCallbackDependencies {
  fetch?: typeof globalThis.fetch
  log?: (level: 'info' | 'error', event: string, details: Record<string, unknown>) => void
}

type JsonObject = Record<string, unknown>
type FinalStatus = 'approved' | 'rejected'
type MessageTarget = { chat_id: string; message_id: number } | { inline_message_id: string }

class StepError extends Error {
  constructor(readonly step: string, readonly reason: string) { super(reason) }
}

function object(value: unknown): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null
}

function constantTimeEqual(left: string, right: string): boolean {
  // Best-effort comparison without early exits for individual character differences.
  let difference = left.length ^ right.length
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++) difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0)
  return difference === 0
}

function identifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return value.trim()
  return null
}

function boundedText(value: string, limit: number): string {
  const text = value.slice(0, limit)
  const last = text.charCodeAt(text.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text
}

function resultText(status: FinalStatus): string {
  return status === 'approved' ? 'Заявка одобрена' : 'Заявка отклонена'
}

export async function handleTelegramCallback(
  request: Request,
  payload: unknown,
  config: TelegramCallbackConfig,
  dependencies: TelegramCallbackDependencies = {}
): Promise<Response> {
  const started = Date.now()
  const requestId = globalThis.crypto?.randomUUID?.() || 'callback-' + started.toString(36) + '-' + Math.random().toString(36).slice(2)
  const update = object(payload)
  const updateId = typeof update?.update_id === 'number' && Number.isSafeInteger(update.update_id) ? update.update_id : undefined
  const fetchRequest = dependencies.fetch ?? globalThis.fetch
  const log = (level: 'info' | 'error', event: string, details: JsonObject = {}) => {
    const record = { request_id: requestId, update_id: updateId, elapsed_ms: Date.now() - started, ...details }
    try {
      if (dependencies.log) dependencies.log(level, event, record)
      else (level === 'error' ? console.error : console.log)(event, record)
    } catch { /* Diagnostic output must never prevent callback acknowledgement. */ }
  }
  const done = (status = 200) => new Response(status === 200 ? 'OK' : 'Forbidden', {
    status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  })
  const secret = typeof config.webhookSecret === 'string' ? config.webhookSecret.trim() : ''
  const providedSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || ''
  if (!secret || secret.length > 256 || providedSecret.length > 256 || !constantTimeEqual(providedSecret, secret)) {
    log('error', 'webhook.rejected', { reason: 'invalid_webhook_secret' })
    return done(403)
  }

  const query = object(update?.callback_query)
  if (!query) { log('info', 'callback.ignored', { reason: 'no_callback_query' }); return done() }
  const callbackId = typeof query.id === 'string' ? query.id : ''
  if (!callbackId || callbackId.length > 256) { log('error', 'callback.invalid', { reason: 'invalid_callback_id' }); return done() }
  log('info', 'callback.received', { callback_id: callbackId })

  const token = typeof config.botToken === 'string' ? config.botToken.trim() : ''
  let acknowledged = false
  let acknowledgement = 'Не удалось обработать заявку. Повторите нажатие.'
  const message = object(query.message)
  const chatId = identifier(object(message?.chat)?.id)
  const messageId = message?.message_id
  const inlineId = typeof query.inline_message_id === 'string' ? query.inline_message_id : ''
  const target: MessageTarget | null = chatId && typeof messageId === 'number' && Number.isSafeInteger(messageId) ?
    { chat_id: chatId, message_id: messageId } : inlineId ? { inline_message_id: inlineId } : null
  const original = typeof message?.text === 'string' ? message.text : ''
  const withStatus = (status: string) => {
    const suffix = '\n\n' + status
    return original ? boundedText(original, 4096 - suffix.length) + suffix : status
  }
  const safeMessage = (value: unknown): string | undefined => {
    if (typeof value !== 'string') return undefined
    let text = value
    for (const secretValue of [token, config.serviceRoleKey, secret]) {
      if (secretValue) text = text.split(secretValue).join('[REDACTED]')
    }
    return boundedText(text.replace(/https?:\/\/[^\s]+/gi, '[URL]').replace(/[\x00-\x1f\x7f]/g, ' '), 350)
  }

  // Each deadline covers both fetch and body reading, including a stalled body.
  async function jsonRequest(step: string, url: string, init: RequestInit, timeoutMs: number) {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    log('info', step + '.start')
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchRequest(url, { ...init, signal: controller.signal, redirect: 'error' })
          const text = await response.text()
          let data: unknown = null
          try { data = text ? JSON.parse(text) : null } catch { /* Report non-JSON through a safe fixed error. */ }
          const body = object(data)
          const apiCode = typeof body?.error_code === 'number' ? body.error_code :
            typeof body?.code === 'string' && /^[A-Z0-9_]{1,32}$/i.test(body.code) ? body.code : undefined
          const retryAfter = object(body?.parameters)?.retry_after
          log(response.ok ? 'info' : 'error', step + '.response', {
            http_status: response.status, api_code: apiCode,
            ...(!response.ok && { message: safeMessage(body?.message ?? body?.description) }),
            ...(typeof retryAfter === 'number' && { retry_after: retryAfter })
          })
          if (!response.ok) throw new StepError(step, 'http_' + response.status + (apiCode === undefined ? '' : '_code_' + apiCode))
          if (data === null) throw new StepError(step, 'invalid_json')
          return data
        })(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new StepError(step, 'timeout')) }, timeoutMs)
        })
      ])
    } catch (error) {
      // Never log a raw fetch error: Telegram request URLs contain the bot token.
      const failure = error instanceof StepError ? error : new StepError(step, 'network_error')
      log('error', step + '.failed', { reason: failure.reason })
      throw failure
    } finally { if (timer) clearTimeout(timer) }
  }

  async function telegram(method: string, body: JsonObject, timeoutMs: number): Promise<void> {
    if (!token) throw new StepError('telegram.' + method, 'missing_bot_token')
    const data = object(await jsonRequest('telegram.' + method, 'https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }, timeoutMs))
    if (data?.ok !== true) {
      const code = typeof data?.error_code === 'number' ? data.error_code : undefined
      log('error', 'telegram.' + method + '.api_error', { api_code: code, message: safeMessage(data?.description),
        retry_after: object(data?.parameters)?.retry_after })
      throw new StepError('telegram.' + method, 'api_not_ok')
    }
  }

  async function acknowledge(text: string, timeoutMs: number, showAlert = false): Promise<void> {
    try {
      await telegram('answerCallbackQuery', {
        callback_query_id: callbackId, text: boundedText(text, 200), show_alert: showAlert, cache_time: 0
      }, timeoutMs)
      acknowledged = true
      log('info', 'callback.acknowledged')
    } catch { /* Retry once from finally, after all other processing. */ }
  }

  async function edit(target: MessageTarget, text: string): Promise<void> {
    try {
      await telegram('editMessageText', { ...target, text, reply_markup: { inline_keyboard: [] } }, 1800)
      log('info', 'message.updated')
    } catch {
      // Editing text can fail (deleted message, text limits, inaccessible message).
      // Database success remains committed; try removing the obsolete buttons.
      log('error', 'message.update_failed', { status_committed: true })
      try {
        await telegram('editMessageReplyMarkup', { ...target, reply_markup: { inline_keyboard: [] } }, 1200)
        log('info', 'message.buttons_cleared')
      } catch { log('error', 'message.buttons_clear_failed') }
    }
  }

  try {
    const adminUserId = identifier(config.adminUserId)
    const senderId = identifier(object(query.from)?.id)
    const allowedChat = config.adminChatId === undefined ? undefined : identifier(config.adminChatId)
    if (!adminUserId || senderId !== adminUserId || (config.adminChatId !== undefined && (!allowedChat || chatId !== allowedChat))) {
      acknowledgement = 'Нет доступа к модерации.'
      log('error', 'callback.denied', { reason: 'admin_or_chat_mismatch', sender_id: senderId, expected_admin_id: adminUserId,
        chat_matches: config.adminChatId === undefined || !!allowedChat && chatId === allowedChat })
      await acknowledge(acknowledgement, 1200, true)
      return done()
    }
    const match = typeof query.data === 'string' ? /^(approve|reject):([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(query.data) : null
    if (!match) {
      acknowledgement = 'Некорректная или устаревшая кнопка заявки.'
      log('error', 'callback.invalid', { reason: 'unsupported_callback_data' })
      await acknowledge(acknowledgement, 1200, true)
      return done()
    }
    const packId = match[2]
    const status: FinalStatus = match[1].toLowerCase() === 'approve' ? 'approved' : 'rejected'
    log('info', 'callback.parsed', { action: match[1].toLowerCase(), pack_id: packId })
    acknowledgement = 'Проверяем заявку…'
    await acknowledge(acknowledgement, 1200)

    const serviceKey = typeof config.serviceRoleKey === 'string' ? config.serviceRoleKey.trim() : ''
    if (!serviceKey) throw new StepError('database', 'missing_service_role_key')
    let database: URL
    try {
      database = new URL('/rest/v1/community_packs', config.supabaseUrl)
      if (database.protocol !== 'https:' || database.username || database.password) throw Error('invalid')
    } catch { throw new StepError('database', 'invalid_supabase_url') }
    const headers = { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json' }
    database.search = new URLSearchParams({ id: 'eq.' + packId, status: 'eq.pending', select: 'id,status' }).toString()
    const changed = await jsonRequest('database.patch', database.href, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify({ status })
    }, 2500)
    if (!Array.isArray(changed)) throw new StepError('database.patch', 'expected_rows')
    log('info', 'database.patch.rows', { count: changed.length })
    let actualStatus: FinalStatus
    if (changed.length === 1 && object(changed[0])?.id === packId && object(changed[0])?.status === status) {
      actualStatus = status
    } else if (changed.length === 0) {
      // An already processed callback is safe to replay; never overwrite another decision.
      database.search = new URLSearchParams({ id: 'eq.' + packId, select: 'id,status', limit: '1' }).toString()
      const rows = await jsonRequest('database.lookup', database.href, { method: 'GET', headers }, 1500)
      if (!Array.isArray(rows) || rows.length !== 1 || object(rows[0])?.id !== packId) throw new StepError('database.lookup', 'pack_not_found')
      const existing = object(rows[0])?.status
      if (existing !== 'approved' && existing !== 'rejected') throw new StepError('database.lookup', 'pending_not_updated_check_privileges')
      actualStatus = existing
      log('info', 'database.already_processed', { same_decision: existing === status, status: existing })
    } else throw new StepError('database.patch', 'unexpected_rows')

    acknowledgement = resultText(actualStatus)
    log('info', 'database.status_confirmed', { status: actualStatus })
    if (target) {
      await edit(target, withStatus(acknowledgement))
    } else log('error', 'message.unavailable', { status_committed: true })
    return done()
  } catch (error) {
    const failure = error instanceof StepError ? error : new StepError('callback', 'unexpected_error')
    acknowledgement = failure.reason === 'pack_not_found' ? 'Заявка не найдена. Обновите список заявок.' :
      'Ошибка обработки заявки. Статус не подтверждён; повторите нажатие.'
    log('error', 'callback.failed', { step: failure.step, reason: failure.reason })
    // A second answer may be rejected once the first acknowledgement has been
    // consumed. Attempt it, and also try visible message feedback with buttons
    // retained so a timeout or transient database failure can be retried.
    await acknowledge(acknowledgement, 1000, true)
    if (target) {
      try {
        const markup = object(message?.reply_markup)
        await telegram('editMessageText', { ...target, text: withStatus(acknowledgement),
          ...(markup && { reply_markup: markup }) }, 1800)
        log('info', 'message.error_shown', { buttons_retained: !!markup })
      } catch { log('error', 'message.error_feedback_failed') }
    }
    return done()
  } finally {
    if (!acknowledged) await acknowledge(acknowledgement, 1000, true)
    log('info', 'callback.complete', { acknowledged })
  }
}
