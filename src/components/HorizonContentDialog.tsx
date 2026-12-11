import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { AlertCircle, Blocks, Check, Cpu, Download, Layers3, LoaderCircle, Package, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react'
import { api, errorMessage } from '../client'
import type { HorizonContentStatus, HorizonProject } from '../types'
import { CustomSelect } from './CustomSelect'
import './horizon-content.css'

type Props = {
  busy: boolean
  onClose: () => void
  notify: (message: string, error?: boolean) => void
  refreshKey?: string
}
type Category = 'mods' | 'resourcepacks' | 'shaders'
type ModFilter = 'content' | 'native' | 'all'

const tabs = [
  { id: 'mods', title: 'Моды', icon: Blocks },
  { id: 'resourcepacks', title: 'Ресурспаки', icon: Layers3 },
  { id: 'shaders', title: 'Шейдеры', icon: Sparkles },
] as const
const number = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 })
const categoryOf = (project: HorizonProject): Category => project.kind === 'mod' || project.kind === 'native-mod' ? 'mods'
  : project.kind === 'resourcepack' ? 'resourcepacks' : 'shaders'
const fileGroup = (project: HorizonProject): keyof HorizonContentStatus['files'] => project.kind === 'mod' || project.kind === 'native-mod' ? 'mods'
  : project.kind === 'resourcepack' ? 'resourcepacks' : 'shaderpacks'
const fileName = (value: string) => value.split(/[\\/]/).pop()?.toLocaleLowerCase() || ''

function installIssue(project: HorizonProject) {
  if (project.kind === 'native-mod') return 'Нужна сборка Rust'
  if (!project.available || !project.latest) return 'Нет версии для 26.3'
  const extension = project.latest.file?.name.toLowerCase().match(/\.[^.]+$/)?.[0]
  const allowed = project.kind === 'mod' ? ['.hmod'] : project.kind === 'shader' ? ['.hshader', '.zip'] : ['.zip']
  return extension && allowed.includes(extension) ? '' : 'Формат не поддерживается'
}

function Tile({ project }: { project: HorizonProject }) {
  let hash = 0
  for (const letter of project.id) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0
  const hue = hash % 360
  const words = project.name.trim().split(/\s+/).filter(Boolean)
  const initials = (words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]).join('') : Array.from(words[0] || '?').slice(0, 2).join('')).toLocaleUpperCase()
  return <span className="horizon-content-tile" aria-hidden="true"
    style={{ background: `linear-gradient(140deg,hsl(${hue} 38% 34%),hsl(${(hue + 48) % 360} 32% 17%))` }}>{initials}</span>
}

export function HorizonContentDialog({ busy, onClose, notify, refreshKey = '' }: Props) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  const operation = useRef(false)
  const previousAction = useRef('')
  const mounted = useRef(false)
  const [projects, setProjects] = useState<HorizonProject[]>([])
  const [status, setStatus] = useState<HorizonContentStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [registryError, setRegistryError] = useState('')
  const [statusError, setStatusError] = useState('')
  const [actionError, setActionError] = useState('')
  const [retry, setRetry] = useState({ count: 0, force: false })
  const [category, setCategory] = useState<Category>('mods')
  const [filter, setFilter] = useState<ModFilter>('content')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('downloads')
  const [pending, setPending] = useState('')
  const [removing, setRemoving] = useState<HorizonProject | null>(null)
  const removingRef = useRef(removing)
  removingRef.current = removing
  close.current = onClose

  useEffect(() => {
    mounted.current = true
    const previous = document.activeElement as HTMLElement | null
    const selector = 'button:not(:disabled),input:not(:disabled),[tabindex="0"]'
    const focusables = () => Array.from(panel.current?.querySelectorAll<HTMLElement>(selector) || []).filter(el => el.getClientRects().length)
    const frame = requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[data-initial-focus]') || focusables()[0] || panel.current)?.focus())
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        if (operation.current) return
        if (removingRef.current) setRemoving(null)
        else close.current()
      }
      if (event.key !== 'Tab') return
      const list = focusables()
      if (!list.length) { event.preventDefault(); panel.current?.focus(); return }
      const first = list[0], last = list[list.length - 1]
      if (event.shiftKey && (document.activeElement === first || !panel.current?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && (document.activeElement === last || !panel.current?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      mounted.current = false
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey)
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  useEffect(() => {
    let live = true
    setLoading(true)
    setRegistryError('')
    setStatusError('')
    setStatus(null)
    setProjects([])
    setRemoving(null)
    void Promise.allSettled([api.horizonRegistry({ force: retry.force }), api.horizonContentStatus()]).then(([registry, installed]) => {
      if (!live) return
      if (registry.status === 'fulfilled') setProjects(registry.value)
      else setRegistryError(errorMessage(registry.reason))
      if (installed.status === 'fulfilled') setStatus(installed.value)
      else setStatusError(errorMessage(installed.reason))
      setLoading(false)
    })
    return () => { live = false }
  }, [refreshKey, retry])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (removing) panel.current?.querySelector<HTMLElement>('[data-confirm-cancel]')?.focus()
      else if (!pending && previousAction.current) document.getElementById(previousAction.current)?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [removing, pending])

  const counts = useMemo(() => ({
    mods: projects.filter(project => categoryOf(project) === 'mods').length,
    resourcepacks: projects.filter(project => categoryOf(project) === 'resourcepacks').length,
    shaders: projects.filter(project => categoryOf(project) === 'shaders').length,
    content: projects.filter(project => project.kind === 'mod').length,
    native: projects.filter(project => project.kind === 'native-mod').length,
  }), [projects])
  const visible = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return projects.filter(project => categoryOf(project) === category
      && (category !== 'mods' || filter === 'all' || project.kind === (filter === 'native' ? 'native-mod' : 'mod'))
      && (!search || [project.name, project.summary, ...project.tags].join(' ').toLocaleLowerCase().includes(search)))
      .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'ru') : b.downloads - a.downloads || a.name.localeCompare(b.name, 'ru'))
  }, [projects, category, filter, query, sort])
  const installedIds = new Set(status?.installedIds || [])
  const managedIds = new Set(status?.ledger.map(entry => entry.id) || [])
  const installedFiles = {
    mods: new Set(status?.files.mods.map(fileName) || []),
    resourcepacks: new Set(status?.files.resourcepacks.map(fileName) || []),
    shaderpacks: new Set(status?.files.shaderpacks.map(fileName) || []),
  }
  const installed = (project: HorizonProject) => project.kind !== 'native-mod' && (installedIds.has(project.id) || managedIds.has(project.id)
    || project.versions.some(version => version.file && installedFiles[fileGroup(project)].has(fileName(version.file.name))))
  const locked = busy || !!pending || loading || !status

  async function install(project: HorizonProject) {
    if (locked || operation.current || installIssue(project)) return
    operation.current = true
    setPending(project.id)
    setActionError('')
    try {
      const result = await api.installHorizonContent({ id: project.id })
      notify(result.kind === 'mod'
        ? result.enabled ? 'Мод установлен и включён. Перезапусти Horizon' : 'Мод установлен. Он отключён в настройках Horizon. Перезапусти Horizon'
        : result.kind === 'resourcepack' ? 'Установлено. Выбери в игре: Настройки → Ресурспаки'
          : 'Установлено. Выбери в игре: Настройки → Шейдеры')
      try {
        const next = await api.horizonContentStatus()
        if (mounted.current) { setStatus(next); setStatusError('') }
      } catch (error) {
        if (mounted.current) { setStatus(null); setStatusError(errorMessage(error)) }
      }
    } catch (error) {
      const message = 'Не удалось скачать файл: ' + errorMessage(error)
      if (mounted.current) setActionError(message)
      notify(message, true)
    } finally {
      operation.current = false
      if (mounted.current) setPending('')
    }
  }

  async function remove() {
    if (!removing || locked || operation.current || !managedIds.has(removing.id)) return
    operation.current = true
    setPending(removing.id)
    setActionError('')
    try {
      const result = await api.removeHorizonContent({ id: removing.id })
      if (mounted.current) setRemoving(null)
      notify(result.removed ? 'Контент удалён. Перезапусти Horizon, чтобы применить изменения' : 'Файл уже удалён')
      try {
        const next = await api.horizonContentStatus()
        if (mounted.current) { setStatus(next); setStatusError('') }
      } catch (error) {
        if (mounted.current) { setStatus(null); setStatusError(errorMessage(error)) }
      }
    } catch (error) {
      const message = 'Не удалось удалить контент: ' + errorMessage(error)
      if (mounted.current) setActionError(message)
      notify(message, true)
    } finally {
      operation.current = false
      if (mounted.current) setPending('')
    }
  }

  return createPortal(<motion.div className="horizon-content-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
    <div className="horizon-content-dialog" ref={panel} role="dialog" aria-modal="true" aria-labelledby={id + '-title'} tabIndex={-1}>
      <header className="horizon-content-header">
        <span className="horizon-content-emblem" aria-hidden="true"><Package size={25} strokeWidth={1.6} /></span>
        <div><p>Официальный реестр · Minecraft 26.3</p><h1 id={id + '-title'}>Контент Horizon</h1></div>
        <button type="button" className="button quiet horizon-content-refresh" disabled={!!pending || loading} onClick={() => setRetry(value => ({ count: value.count + 1, force: true }))}>
          <RefreshCw size={15} />Обновить</button>
        <button type="button" className="icon-button" aria-label="Закрыть контент Horizon" disabled={!!pending} onClick={onClose}><X size={21} /></button>
      </header>
      {removing ? <div className="horizon-content-confirm">
        <span className="horizon-content-confirm-icon"><Trash2 size={28} /></span>
        <h2>Удалить «{removing.name}»?</h2>
        <p>Файл будет удалён из Horizon.{removing.kind === 'mod' ? ' Мод будет отключён.' : ''} Его можно установить снова из реестра.</p>
        {actionError && <p className="horizon-content-error" role="alert">{actionError}</p>}
        <div><button type="button" className="button quiet" data-confirm-cancel disabled={!!pending} onClick={() => setRemoving(null)}>Отмена</button>
          <button type="button" className="button horizon-content-danger" disabled={locked} onClick={() => void remove()}>
            {pending ? <LoaderCircle className="horizon-content-spin" size={15} /> : <Trash2 size={15} />}{pending ? 'Удаляем…' : 'Удалить'}</button></div>
      </div> : <>
        <nav className="horizon-content-tabs" role="tablist" aria-label="Тип контента Horizon">
          {tabs.map((tab, index) => <button key={tab.id} id={id + '-' + tab.id} type="button" role="tab" aria-selected={category === tab.id}
            aria-controls={id + '-results'} tabIndex={category === tab.id ? 0 : -1} onClick={() => setCategory(tab.id)}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
              setCategory(tabs[next].id)
              document.getElementById(id + '-' + tabs[next].id)?.focus()
            }}><tab.icon size={17} />{tab.title}<span>{loading ? '…' : counts[tab.id]}</span></button>)}
        </nav>
        <div className="horizon-content-toolbar">
          <label className="horizon-content-search"><Search size={17} aria-hidden="true" /><input data-initial-focus type="search" value={query}
            onChange={event => setQuery(event.target.value)} placeholder="Название, описание или тег" aria-label="Поиск контента Horizon" /></label>
          <CustomSelect value={sort} aria-label="Сортировка проектов" options={[{ value: 'downloads', label: 'По скачиваниям' }, { value: 'name', label: 'По названию' }]} onChange={setSort} />
        </div>
        <div className="horizon-content-context">
          {category === 'mods' ? <div className="horizon-content-filters" role="group" aria-label="Виды модов">
            {([{ value: 'content', label: 'Контентные', count: counts.content }, { value: 'native', label: 'Нативные', count: counts.native }, { value: 'all', label: 'Все', count: counts.mods }] as const)
              .map(item => <button key={item.value} type="button" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>{item.label}<span>{loading ? '…' : item.count}</span></button>)}
          </div> : <p>{category === 'resourcepacks' ? 'После установки выбери ресурспак в настройках игры.' : 'После установки выбери шейдер в настройках игры. Shaderpack — экспериментальный формат.'}</p>}
          {!loading && !registryError && <span className="horizon-content-found">Найдено: {visible.length}</span>}
        </div>
        {category === 'mods' && filter !== 'content' && <p className="horizon-content-native-note"><Cpu size={16} />Нативные моды содержат исходники Rust. Для них нужна отдельная сборка Horizon.</p>}
        {statusError && <div className="horizon-content-status-error" role="alert"><AlertCircle size={17} /><p>Не удалось проверить установленный контент: {statusError}</p>
          <button type="button" className="text-action" disabled={!!pending} onClick={() => setRetry(value => ({ count: value.count + 1, force: false }))}>Повторить</button></div>}
        {actionError && <p className="horizon-content-error" role="alert">{actionError}</p>}
        <div id={id + '-results'} className="horizon-content-results" role="tabpanel" aria-labelledby={id + '-' + category} aria-busy={loading}>
          {loading ? <div className="horizon-content-empty" role="status"><LoaderCircle className="horizon-content-spin" size={28} /><h2>Загружаем реестр…</h2><p>Проверяем проекты и установленные файлы.</p></div>
            : registryError ? <div className="horizon-content-empty" role="alert"><AlertCircle size={32} /><h2>Реестр недоступен</h2><p>{registryError}</p>
              <button type="button" className="button quiet" onClick={() => setRetry(value => ({ count: value.count + 1, force: true }))}>Повторить</button></div>
              : !visible.length ? <div className="horizon-content-empty"><Search size={32} /><h2>Нет проектов по фильтру</h2><p>Попробуй другое название или измени фильтр.</p></div>
                : <ul className="horizon-content-grid">{visible.map(project => {
                  const isInstalled = installed(project)
                  const managed = managedIds.has(project.id)
                  const issue = installIssue(project)
                  const isPending = pending === project.id
                  const version = project.latest
                  return <li key={project.id} className="horizon-content-card">
                    <div className="horizon-content-card-top"><Tile project={project} /><div><h2>{project.name}</h2><p className="horizon-content-authors">{project.authors.join(', ') || 'Автор не указан'}</p></div></div>
                    <div className="horizon-content-badges">
                      {isInstalled && <span className="installed"><Check size={12} />Установлено</span>}
                      {project.kind === 'native-mod' && <span className="native"><Cpu size={12} />Нужна сборка Rust</span>}
                      {project.kind === 'shaderpack' && <span className="experimental">Экспериментально</span>}
                      {!project.available && project.kind !== 'native-mod' && <span>Нет версии для 26.3</span>}
                    </div>
                    <p className="horizon-content-summary">{project.summary || project.description || 'Описание пока не добавлено.'}</p>
                    <div className="horizon-content-categories">{project.categories.map(item => <span key={item}>{item}</span>)}</div>
                    <div className="horizon-content-meta"><span title={project.downloads.toLocaleString('ru-RU') + ' скачиваний'}><Download size={13} />{number.format(project.downloads)}</span>
                      <span>{version ? version.version + ' · ' + version.game : 'Нет совместимой версии'}</span></div>
                    <div className="horizon-content-card-action">
                      {isInstalled ? <button id={id + '-action-' + project.id} type="button" className="button quiet" disabled={locked || !managed}
                        title={!managed ? 'Файл установлен вручную. Удали его из папки игры.' : undefined} onClick={event => { previousAction.current = event.currentTarget.id; setActionError(''); setRemoving(project) }}>
                        {isPending ? <LoaderCircle className="horizon-content-spin" size={15} /> : <Trash2 size={15} />}{isPending ? 'Устанавливаем…' : 'Удалить'}</button>
                        : <button id={id + '-action-' + project.id} type="button" className="button quiet" disabled={locked || !!issue} title={issue || undefined} onClick={() => void install(project)}>
                          {isPending ? <LoaderCircle className="horizon-content-spin" size={15} /> : <Download size={15} />}{isPending ? 'Устанавливаем…' : issue || 'Установить'}</button>}
                      {isInstalled && project.kind === 'mod' && status?.enabledMods[project.id] === false && <span className="horizon-content-disabled-note">Отключён в игре</span>}
                    </div>
                  </li>
                })}</ul>}
        </div>
      </>}
    </div>
  </motion.div>, document.body)
}
