import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Archive, Blocks, Box, Check, Download, FolderOpen, Layers3, ListFilter, PackageOpen, Plus, Search, Sparkles, Trash2, X } from 'lucide-react'
import { api, errorMessage, isDesktop, loaderName } from '../client'
import type { ContentKind, ModFile, ModrinthHit, Pack, PackStatus } from '../types'
import { Dialog, ModIcon } from './ui'
import { CustomSelect } from './CustomSelect'
import './library.css'
import './mods.css'

interface ContentPageProps {
  packs: Pack[]
  pack: Pack
  onSelect: (id: string) => void
  status: PackStatus
  onInstall: () => void
  busy: boolean
  notify: (message: string, error?: boolean) => void
}

const featured: Record<string, [string, string]> = {
  'Fabric API': ['Общие компоненты и интерфейсы для модов Fabric.', 'Библиотека'],
  Sodium: ['Ускоряет рендеринг мира и делает частоту кадров стабильнее.', 'Оптимизация'],
  Iris: ['Добавляет поддержку шейдеров в связке с Sodium.', 'Графика'],
  Create: ['Кинетические механизмы, фабрики и автоматизация производства.', 'Механизмы'],
  'Just Enough Items': ['Показывает рецепты и способы применения предметов.', 'Рецепты'],
  Lithium: ['Оптимизирует игровую логику, физику и обработку сущностей.', 'Оптимизация'],
  'Presence Footsteps': ['Детализирует звуки шагов на разных поверхностях.', 'Звук'],
  'Sound Physics Remastered': ['Моделирует отражение и затухание звука в мире.', 'Звук'],
}

type View = 'catalog' | 'files' | 'modrinth'
type Filter = 'all' | 'enabled' | 'disabled' | 'custom'

const downloads = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })

const categories = {
  mod: { title: 'Моды', search: 'Поиск модов', folder: 'Папка модов', icon: Blocks },
  resourcepack: { title: 'Ресурспаки', search: 'Поиск ресурспаков', folder: 'Папка ресурспаков', icon: Layers3 },
  shader: { title: 'Шейдеры', search: 'Поиск шейдеров', folder: 'Папка шейдеров', icon: Sparkles },
}
function FileIcon({ kind, name }: { kind: ContentKind; name: string }) {
  const Icon = categories[kind].icon
  return kind === 'mod' ? <ModIcon name={name} size={38} /> : <span className="mod-picture mod-other content-file-icon"><Icon size={20} /></span>
}

function ModrinthResults({ pack, kind, search, files, pending, busy, install }: {
  pack: Pack; kind: ContentKind; search: string; files: ModFile[]; pending: string; busy: boolean; install: (hit: ModrinthHit) => void
}) {
  const query = search.trim()
  const [history, setHistory] = useState({ query, offsets: [0] })
  const [retry, setRetry] = useState(0)
  const offsets = history.query === query ? history.offsets : [0]
  const offset = offsets[offsets.length - 1]
  const request = JSON.stringify([pack.id, pack.mcVersion, pack.loader, kind, query, offset, retry])
  const [result, setResult] = useState<{ request: string; hits: ModrinthHit[]; nextOffset: number | null; error?: string } | null>(null)
  const page = result?.request === request ? result : null
  const installed = new Set(files.filter(file => file.enabled).map(file => file.projectId))

  useEffect(() => {
    if (kind === 'mod' && pack.loader === 'vanilla') return
    let live = true
    const timer = window.setTimeout(() => {
      void api.searchContent(pack.id, kind, query, offset)
        .then(next => { if (live) setResult({ request, ...next }) })
        .catch(error => { if (live) setResult({ request, hits: [], nextOffset: null, error: errorMessage(error) }) })
    }, 300)
    return () => { live = false; window.clearTimeout(timer) }
  }, [request, pack.id, pack.loader, kind, query, offset])

  if (kind === 'mod' && pack.loader === 'vanilla') return <div className="library-empty panel">
    <span className="library-empty-icon"><Box size={25} /></span><h2>Для модов нужен загрузчик</h2>
    <p>Выберите сборку с Fabric или Forge, чтобы искать совместимые моды на Modrinth.</p>
  </div>
  if (!page) return <p className="library-loading" role="status">{categories[kind].search} для Minecraft {pack.mcVersion}…</p>
  if (page.error) return <div className="library-empty panel" role="alert">
    <span className="library-empty-icon"><Search size={25} /></span><h2>Не удалось загрузить каталог Modrinth</h2><p>{page.error}</p>
    <button type="button" className="button quiet" onClick={() => setRetry(n => n + 1)}>Повторить</button>
  </div>

  return <div className="modrinth-results">
    {page.hits.length ? <ul className="library-mod-list panel">
      {page.hits.map((hit, i) => <motion.li className="modrinth-result" key={hit.id}
        initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .16, delay: Math.min(i, 6) * .025 }}>
        <span className="library-mod-icon modrinth-icon">
          <FileIcon kind={kind} name={hit.title} />
          {hit.iconUrl && <img src={hit.iconUrl} alt="" loading="lazy" referrerPolicy="no-referrer"
            onError={event => { event.currentTarget.hidden = true }} />}
        </span>
        <div className="library-mod-copy"><strong>{hit.title}</strong><p title={hit.description}>{hit.description}</p>
          <span className="modrinth-downloads" title={hit.downloads.toLocaleString('ru-RU') + ' скачиваний'}>
            <Download size={12} />{downloads.format(hit.downloads)} скачиваний
          </span>
        </div>
        <motion.button type="button" className="button quiet" disabled={busy} whileTap={{ scale: .97 }} onClick={() => install(hit)}
          aria-label={(installed.has(hit.id) ? 'Проверить ' : 'Установить ') + hit.title}>
          {installed.has(hit.id) ? <Check size={15} /> : <Download size={15} />}
          {pending === hit.id ? 'Установка…' : installed.has(hit.id) ? 'Проверить' : 'Установить'}
        </motion.button>
      </motion.li>)}
    </ul> : <div className="library-empty panel" role="status">
      <span className="library-empty-icon"><Search size={25} /></span><h2>Совместимые проекты не найдены</h2>
      <p>{page.nextOffset !== null ? 'Проверьте следующую страницу результатов.' : 'Попробуйте другое название для Minecraft ' + pack.mcVersion + '.'}</p>
    </div>}
    {(offsets.length > 1 || page.nextOffset !== null) && <nav className="modrinth-pagination" aria-label="Страницы каталога Modrinth">
      <button className="button quiet" type="button" disabled={offsets.length < 2} onClick={() => setHistory({ query, offsets: offsets.slice(0, -1) })}>Назад</button>
      <span>Страница {offsets.length}</span>
      <button className="button quiet" type="button" disabled={page.nextOffset === null} onClick={() => {
        if (page.nextOffset !== null) setHistory({ query, offsets: [...offsets, page.nextOffset] })
      }}>Далее</button>
    </nav>}
  </div>
}

export function ContentPage(props: ContentPageProps) {
  const [kind, setKind] = useState<ContentKind>('mod')
  const [mode, setMode] = useState<View | null>(null)
  const hasComposition = kind === 'mod' && !props.pack.custom
  const view = mode ?? (props.status === 'available' && hasComposition ? 'catalog' : 'files')
  return <InstanceContent key={[props.pack.id, props.pack.mcVersion, props.pack.loader, kind].join('/')} {...props}
    kind={kind} onKind={setKind} view={!hasComposition && view === 'catalog' ? 'files' : view} setMode={setMode} />
}

function InstanceContent({ packs, pack, onSelect, status, onInstall, busy, notify, view, setMode, kind, onKind }: ContentPageProps & {
  kind: ContentKind; onKind: (kind: ContentKind) => void; view: View; setMode: (mode: View) => void
}) {
  const mods = kind === 'mod'
  const extension = mods ? 'JAR' : 'ZIP'
  const [files, setFiles] = useState<ModFile[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [pending, setPending] = useState('')
  const working = Boolean(pending)
  const [deleting, setDeleting] = useState<ModFile | null>(null)
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const mounted = useRef(true)
  const operation = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (working) return
    let live = true
    setReadError('')
    setLoading(true)
    api.listContent(pack.id, kind)
      .then(next => { if (live) setFiles(next) })
      .catch(error => { if (live) setReadError(errorMessage(error)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [pack.id, kind, busy, status, refresh, working])

  async function modify(id: string, action: () => Promise<ModFile[]>, success?: (next: ModFile[]) => void) {
    if (operation.current || busy) return
    if (!isDesktop) { notify('Управление файлами доступно в настольном лаунчере.'); return }
    operation.current = true
    setPending(id)
    setLoading(false)
    try {
      const next = await action()
      if (!mounted.current) return
      setFiles(next)
      setReadError('')
      success?.(next)
    } catch (error) {
      if (mounted.current) notify(errorMessage(error), true)
    } finally {
      operation.current = false
      if (mounted.current) setPending('')
    }
  }

  function importFiles() {
    void modify('import', () => api.importContent(pack.id, kind), next => {
      if (next.length <= files.length) return
      setMode('files')
      setSearch('')
      setFilter('all')
      notify('Файлы добавлены в «' + pack.name + '».')
    })
  }

  const needle = search.trim().toLocaleLowerCase('ru')
  const catalogNames = [...new Set(pack.mods)]
  const names = catalogNames.filter(name => name.toLocaleLowerCase('ru').includes(needle))
  const visibleFiles = files.filter(file => {
    if ((filter === 'enabled' && !file.enabled) || (filter === 'disabled' && file.enabled) || (filter === 'custom' && file.managed)) return false
    return (file.name + ' ' + file.fileName).toLocaleLowerCase('ru').includes(needle)
  })
  const noMatches = !!needle || (view === 'files' && filter !== 'all')
  const statusText = { installed: 'Установлена', update: 'Доступно обновление', available: 'Доступна' }[status]

  return (
    <section className="library-page" aria-label="Контент">
      <header className="page-intro library-heading">
        <div><h1>Контент</h1></div>
        <motion.button type="button" className="button primary" disabled={busy || working || loading}
          whileTap={{ scale: 0.97 }} onClick={importFiles}>
          <Plus size={17} strokeWidth={2.4} /> Импорт {extension}
        </motion.button>
      </header>

      <div className="library-context panel">
        <div className="library-pack-art" aria-hidden="true">
          <Box size={25} />
          {pack.bannerUrl && <img key={pack.bannerUrl} src={pack.bannerUrl} alt="" onError={e => { e.currentTarget.hidden = true }} />}
        </div>
        <div className="library-context-info">
          <label className="library-label" htmlFor="mod-pack-picker">Выбранная сборка</label>
          <div className="library-pack-select">
            <CustomSelect id="mod-pack-picker" value={pack.id} disabled={working} onChange={onSelect}
              options={packs.map(item => ({ value: item.id, label: item.name }))} />
          </div>
          <span className="library-runtime">{loaderName(pack.loader)} {pack.mcVersion}</span>
        </div>
        <div className="library-context-actions">
          <span className={'library-state library-state-' + status}><i aria-hidden="true" />{statusText}</span>
          {status !== 'installed' && <motion.button type="button" className="button quiet" disabled={busy || working}
            whileTap={{ scale: 0.97 }} onClick={onInstall}><Download size={15} />{status === 'update' ? 'Обновить' : 'Установить'}</motion.button>}
        </div>
      </div>

      <div className="content-kinds settings-segment" role="group" aria-label="Тип контента">
        {(Object.keys(categories) as ContentKind[]).map(value => {
          const { title, icon: Icon } = categories[value]
          return <motion.button type="button" key={value} disabled={working} aria-pressed={kind === value}
            whileTap={{ scale: .97 }} onClick={() => onKind(value)}><Icon size={16} />{title}</motion.button>
        })}
      </div>
      <div className="library-tabs" aria-label="Источник контента">
        {mods && !pack.custom && <button type="button" aria-pressed={view === 'catalog'} onClick={() => setMode('catalog')} className={view === 'catalog' ? 'is-current' : ''}>
          Состав сборки <span>{catalogNames.length}</span>
        </button>}
        <button type="button" aria-pressed={view === 'files'} onClick={() => setMode('files')} className={view === 'files' ? 'is-current' : ''}>
          Локальные файлы <span>{files.length}</span>
        </button>
        <button type="button" aria-pressed={view === 'modrinth'} onClick={() => setMode('modrinth')} className={view === 'modrinth' ? 'is-current' : ''}>
          Каталог Modrinth
        </button>
      </div>

      <div className="library-tools">
        <label className="library-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label={categories[kind].search} placeholder={view === 'modrinth' ? 'Найти на Modrinth…' : 'Найти в сборке…'}
            maxLength={200} disabled={mods && view === 'modrinth' && pack.loader === 'vanilla'} value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        {mods && view === 'files' && <label className="library-select">
          <ListFilter size={15} aria-hidden="true" />
          <CustomSelect aria-label="Фильтр локальных модов" value={filter} onChange={value => setFilter(value as Filter)}
            options={[{ value: 'all', label: 'Все моды' }, { value: 'enabled', label: 'Включённые' },
              { value: 'disabled', label: 'Отключённые' }, { value: 'custom', label: 'Свои моды' }]} />
        </label>}
        <motion.button type="button" className="button quiet library-folder" whileTap={{ scale: 0.97 }}
          onClick={() => void api.openContentFolder(pack.id, kind).catch(error => notify(errorMessage(error), true))}>
          <FolderOpen size={16} /><span>{categories[kind].folder}</span>
        </motion.button>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={pack.id + view} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }} aria-busy={view === 'files' && loading}>
          {view === 'modrinth' ? <ModrinthResults pack={pack} kind={kind} search={search} files={files} busy={working || busy} pending={pending}
            install={hit => void modify(hit.id, () => api.installContent(pack.id, kind, hit.id),
              () => notify('«' + hit.title + '» установлен в «' + pack.name + '».'))} />
          : view === 'files' && readError ? (
            <div className="library-empty panel" role="status">
              <span className="library-empty-icon"><Archive size={25} /></span><h2>Не удалось прочитать файлы сборки</h2><p>{readError}</p>
              <button type="button" className="button quiet" onClick={() => setRefresh(n => n + 1)}>Повторить</button>
            </div>
          ) : view === 'files' && loading && !files.length ? <p className="library-loading" role="status">Читаем файлы сборки…</p>
          : (view === 'catalog' ? names.length : visibleFiles.length) > 0 ? (
            <ul className="library-mod-list panel">
              {view === 'catalog' ? names.map((name, i) => (
                <motion.li key={name} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.16, delay: Math.min(i, 7) * 0.025 }}>
                  <span className="library-mod-icon"><ModIcon name={name} size={38} /></span>
                  <div className="library-mod-copy"><strong>{name}</strong>{featured[name] && <p>{featured[name][0]}</p>}</div>
                  {featured[name] && <span className="library-tag">{featured[name][1]}</span>}
                </motion.li>
              )) : visibleFiles.map(file => (
                <li key={file.id} className={!file.enabled ? 'library-mod-off' : ''}>
                  <span className="library-mod-icon"><FileIcon kind={kind} name={file.name} /></span>
                  <div className="library-mod-copy"><strong>{file.name}</strong><p title={file.fileName}>{file.fileName}</p></div>
                  <span className="library-tag">{file.managed ? 'Из сборки' : file.projectId ? 'Modrinth' : 'Свой файл'}</span>
                  {mods && <button type="button" role="switch" className={'library-switch' + (file.enabled ? ' is-on' : '')}
                    aria-checked={file.enabled} aria-label={(file.enabled ? 'Отключить ' : 'Включить ') + file.name}
                    title={file.enabled ? 'Включён' : 'Отключён'} disabled={working || busy}
                    onClick={() => void modify(file.id, () => api.toggleMod(pack.id, file.id, !file.enabled))}>
                    <motion.span animate={{ x: file.enabled ? 15 : 0 }} transition={{ type: 'spring', stiffness: 520, damping: 34 }} />
                  </button>}
                  <button type="button" className="icon-button mod-delete" disabled={working || busy}
                    aria-label={'Удалить ' + file.name} title="Удалить файл" onClick={() => setDeleting(file)}><Trash2 size={15} /></button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="library-empty panel">
              <span className="library-empty-icon">{noMatches ? <Search size={25} /> : <PackageOpen size={27} />}</span>
              <h2>{noMatches ? 'Ничего не найдено' : view === 'catalog' ? 'Моды не указаны' : 'В этой папке пока нет файлов'}</h2>
              <p>{noMatches ? 'Попробуйте другое название или сбросьте фильтры.' : view === 'catalog'
                ? 'Автор сборки не добавил список ключевых модов в каталог.'
                : isDesktop ? 'Выберите файл в каталоге Modrinth или нажмите «Импорт ' + extension + '».' : 'Файлы сборки доступны в настольном Obsidian Launcher.'}</p>
              {noMatches && <button type="button" className="button quiet" onClick={() => { setSearch(''); setFilter('all') }}><X size={14} />Сбросить фильтры</button>}
            </div>
          )}
        </motion.div>
      </AnimatePresence>
      {deleting && <Dialog title="Удалить файл?" description={'Файл «' + deleting.fileName + '» будет удалён из сборки «' + pack.name + '».'}
        onClose={() => { if (!working) setDeleting(null) }}>
        <div className="library-dialog-actions">
          <button type="button" className="button quiet" data-initial-focus disabled={working} onClick={() => setDeleting(null)}>Отмена</button>
          <button type="button" className="button library-danger" disabled={working || busy} onClick={() =>
            void modify(deleting.id, () => api.removeContent(pack.id, kind, deleting.id), () => { setDeleting(null); notify('Файл удалён из «' + pack.name + '».') })}>
            <Trash2 size={15} />{working ? 'Удаление…' : 'Удалить'}
          </button>
        </div>
      </Dialog>}
    </section>
  )
}
