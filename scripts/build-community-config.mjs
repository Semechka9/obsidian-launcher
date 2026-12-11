import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const config = loadEnv(process.env.NODE_ENV || 'production', root, 'VITE_')
const target = path.join(root, 'dist/services')
await mkdir(target, { recursive: true })
// Whitelist public settings; never copy the full environment into the application.
await writeFile(path.join(target, 'community-config.json'), JSON.stringify({
  VITE_SUPABASE_URL: config.VITE_SUPABASE_URL || '',
  VITE_SUPABASE_ANON_KEY: config.VITE_SUPABASE_ANON_KEY || ''
}, null, 2) + '\n')
