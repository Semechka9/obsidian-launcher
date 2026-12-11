'use strict'
const path = require('node:path')
const { spawn } = require('node:child_process')

async function main() {
  const { createServer, loadEnv } = await import('vite')
  const server = await createServer({ server: { host: '127.0.0.1', port: 5173 } })
  await server.listen()
  const url = server.resolvedUrls.local[0]
  const config = loadEnv('development', path.resolve(__dirname, '..'), 'VITE_')
  const env = { ...process.env, VITE_DEV_SERVER_URL: url,
    VITE_SUPABASE_URL: config.VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: config.VITE_SUPABASE_ANON_KEY }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), [path.resolve(__dirname, '..')], { env, stdio: 'inherit' })
  let closing = false
  async function finish(code) {
    if (closing) return
    closing = true
    if (child.exitCode === null) child.kill()
    await server.close()
    process.exit(code)
  }
  child.on('exit', code => finish(code ?? 0))
  child.on('error', error => { console.error(error.message); finish(1) })
  process.once('SIGINT', () => finish(0))
  process.once('SIGTERM', () => finish(0))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
