import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { openCommunityService } from './electron/communityService'
import { defineConfig, loadEnv, type Connect, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const localRequire = createRequire(import.meta.url)

function previewCommunity(mode: string) {
  const home = homedir()
  const dataRoot = process.platform === 'win32' ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming') :
    process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  const { validateCommunityManifest } = localRequire('./electron/community-manifest.mjs')
  const projectDir = path.dirname(localRequire.resolve('./package.json'))
  return openCommunityService(path.join(dataRoot, 'Obsidian Launcher'), projectDir, validateCommunityManifest, loadEnv(mode, projectDir, 'VITE_'))
}

function publicCatalog(mode: string): Plugin {
  function configure(server: { middlewares: Connect.Server }) {
    server.middlewares.use('/api/launcher-catalog', async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      function reject(status: number, message: string) {
        res.statusCode = status
        res.end(JSON.stringify({ error: message }))
      }
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET')
          return reject(405, 'Команда каталога не поддерживается.')
        }
        const runtime = localRequire('./electron/runtime/index.cjs')
        let result: unknown
        if (url.pathname === '/versions') {
          result = await runtime.listVersions()
        } else if (url.pathname === '/loaders') {
          const loader = url.searchParams.get('loader'), version = url.searchParams.get('version')
          if (!loader || !['fabric', 'forge', 'vanilla'].includes(loader) || !runtime.validVersionId(version)) {
            return reject(400, 'Проверьте версию Minecraft и загрузчик.')
          }
          result = await runtime.listLoaderVersions(loader, version)
        } else if (url.pathname === '/mods') {
          const { packs } = localRequire('./catalog/modpacks.json') as { packs: { id: string }[] }
          const pack = packs.find(item => item.id === url.searchParams.get('pack'))
          if (!pack) return reject(404, 'Сборка отсутствует во встроенном каталоге.')
          const query = url.searchParams.get('query') || '', offset = Number(url.searchParams.get('offset') || 0)
          if (query.length > 200 || !Number.isSafeInteger(offset) || offset < 0) return reject(400, 'Некорректный запрос поиска.')
          const kind = url.searchParams.get('kind') ?? 'mod'
          if (!['mod', 'resourcepack', 'shader'].includes(kind)) return reject(400, 'Неизвестный тип контента.')
          result = await localRequire('./electron/content.cjs').searchContent(pack, kind, query, offset)
        } else if (url.pathname === '/community') {
          const offset = Number(url.searchParams.get('offset') || 0)
          if (!Number.isSafeInteger(offset) || offset < 0) return reject(400, 'Некорректная страница каталога.')
          const service = await previewCommunity(mode)
          result = await service.fetchApprovedPacks(offset)
        } else return reject(404, 'Раздел каталога отсутствует.')
        res.end(JSON.stringify(result))
      } catch (error) { reject(502, error instanceof Error ? error.message : 'Не удалось получить каталог.') }
    })
  }
  return { name: 'obsidian-public-catalog', configureServer: configure, configurePreviewServer: configure }
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    publicCatalog(mode),
    {
      name: 'local-react-refresh-csp',
      apply: 'serve',
      transformIndexHtml: html => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    }
  ],
  server: { host: '127.0.0.1' },
  build: { target: 'es2022', sourcemap: false }
}))
