// Read-only Telegram diagnostics. Pass the bot token in the process environment;
// it is never saved or included in diagnostics/errors.
const token = process.env.TELEGRAM_BOT_TOKEN?.trim()
if (!token) {
  console.error('Set TELEGRAM_BOT_TOKEN in this process environment before running diagnostics.')
  process.exitCode = 1
} else {
  const expected = 'https://vpshtyeamejseeeqdllt.supabase.co/functions/v1/notify-telegram'
  const results = await Promise.all(['getMe', 'getWebhookInfo'].map(async method => {
    try {
      const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
        signal: AbortSignal.timeout(8000), redirect: 'error'
      })
      const data = await response.json()
      if (!response.ok || data.ok !== true) return { method, http: response.status, ok: false, description: data.description }
      if (method === 'getMe') return { method, http: response.status, ok: true, botId: data.result.id, username: data.result.username }
      const info = data.result
      let publicUrl = ''
      try {
        const url = new URL(info.url)
        publicUrl = url.origin + url.pathname
      } catch { /* An unset webhook has an empty URL. */ }
      return {
        method, http: response.status, ok: true, url: publicUrl, matchesExpectedUrl: info.url === expected,
        pending_update_count: info.pending_update_count, allowed_updates: info.allowed_updates,
        last_error_date: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
        last_error_message: info.last_error_message ?? null
      }
    } catch (error) {
      // Do not print Error.message/stack: fetch errors can contain the token URL.
      return { method, ok: false, networkError: error.cause?.code ?? error.name }
    }
  }))
  console.log(JSON.stringify(results, null, 2))
  if (results.some(result => !result.ok)) process.exitCode = 1
}
