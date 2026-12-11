import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, Check, Clipboard, Download, Gamepad2, Plus, X } from 'lucide-react'
import { api, errorMessage, initialState, isDesktop } from './client'
import type { Bootstrap, CommunityEntry, Pack, Progress, Settings, Tab } from './types'
import { Sidebar, Titlebar } from './components/Shell'
import { PacksPage } from './components/PacksPage'
import { HorizonLibraryCard } from './components/HorizonLibraryCard'
import { HorizonContentDialog } from './components/HorizonContentDialog'
import { SettingsPage } from './components/SettingsPage'
import { ProfileDialog } from './components/ProfileDialog'
import { ContentPage } from './components/ContentPage'
import { ClientsPage } from './components/ClientsPage'
import { CommunityCatalog, PublicationDialog } from './components/CommunityPage'
import { ScreenshotsPage } from './components/ScreenshotsPage'
import { Dialog } from './components/ui'
import { InstanceDialog } from './components/InstanceDialog'
import { UpdateBanner } from './components/LauncherUpdate'

const HorizonSettingsDialog = lazy(() => import('./components/HorizonSettingsDialog').then(module => ({ default: module.HorizonSettingsDialog })))

function storedSelection() { try { return localStorage.getItem('obsidian.selected') || '' } catch { return '' } }

export default function App() {
  const [data, setData] = useState<Bootstrap>(initialState)
  const [tab, setTab] = useState<Tab>('packs')
  const [selected, setSelected] = useState(storedSelection)
  const [profile, setProfile] = useState(false)
  const [horizonContentOpen, setHorizonContentOpen] = useState(false)
  const [horizonSettingsOpen, setHorizonSettingsOpen] = useState(false)
  const [editor, setEditor] = useState<Pack | 'create' | null>(null)
  const [publishing, setPublishing] = useState<Pack | null>(null)
  const [desktopHelp, setDesktopHelp] = useState(false)
  const [copied, setCopied] = useState(false)
  const [ready, setReady] = useState(!isDesktop)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [action, setAction] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<{ message: string; error: boolean; id: number } | null>(null)
  const lock = useRef(false)
  const exitEpoch = useRef(0)
  const scroller = useRef<HTMLElement>(null)
  const sequence = useRef(0)
  const catalogRevision = useRef(0)
  const selectedPack = data.packs.find(pack => pack.id === selected) || data.packs[0]
  const notify = useCallback((message: string, error = false) => setNotice({ message, error, id: ++sequence.current }), [])
  const updateCatalog = useCallback(async (announce = false) => {
    const revision = ++catalogRevision.current
    const result = await api.refreshCatalog(announce)
    if (revision !== catalogRevision.current) return
    setData(prev => ({...prev, ...result}))
    if (result.warnings?.length) notify(result.warnings.join(' '), true)
    else if (announce) notify('Каталог обновлён')
  }, [notify])
  useEffect(() => {
    let live = true
    const unsubscribe = [
      api.onProgress(value => { if (live) setProgress(value) }),
      api.onGameExit(exit => {
        if (!live) return
        exitEpoch.current++
        setData(last => ({ ...last, game: null }))
        setProgress(null)
        const title = exit.packId === 'horizon' ? 'Horizon' : 'Minecraft'
        if (exit.code !== 0) notify(title + ' завершился с ошибкой. Журнал игры — ' + exit.logPath, true)
        else notify(title + ' закрыт')
        void api.listScreenshots().then(screenshots => { if (live) setData(last => ({ ...last, screenshots })) }).catch(() => {})
      }),
      api.onTaskEnd(task => {
        if (!live) return
        setProgress(null)
        if (lock.current) return
        if (!task.ok && task.message && !['community-export', 'community-publish', 'horizon-content'].includes(task.kind)) notify(task.message, true)
        if (task.kind === 'horizon-install') return
        if (task.kind === 'launch' || task.kind === 'client-launch' || task.kind === 'install' || task.kind === 'community-install') {
          void api.bootstrap().then(next => { if (live) setData(next) }).catch(err => notify(errorMessage(err), true))
        }
      })
    ]
    void api.bootstrap().then(next => {
      if (!live) return
      setData(next); setReady(true); setProgress(next.activity || null)
      if (next.warnings?.length) notify(next.warnings.join(' '), true)
    }).catch(err => { if (live) notify(errorMessage(err), true) })
    return () => { live = false; unsubscribe.forEach(dispose => dispose()) }
  }, [notify])
  useEffect(() => {
    if (!notice || notice.error) return
    const timeout = window.setTimeout(() => setNotice(null), 4600)
    return () => window.clearTimeout(timeout)
  }, [notice])
  useEffect(() => { scroller.current?.scrollTo(0, 0) }, [tab])
  function select(id: string) {
    setSelected(id)
    try { localStorage.setItem('obsidian.selected', id) } catch { /* The selection still applies to the current window. */ }
  }
  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    try {
      if (!ready) { setData(await api.bootstrap()); setReady(true) }
      await updateCatalog(true)
    } catch (err) { notify(errorMessage(err), true) }
    finally { setRefreshing(false) }
  }
  async function run(play: boolean, id = selectedPack?.id) {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || !id || data.game || progress) return
    const beforeExit = exitEpoch.current
    lock.current = true; setAction(true); setNotice(null)
    setProgress({ message: 'Проверяем файлы сборки', percent: 0, speedMbps: 0, phase: 'verify', packId: id })
    try {
      if (play) {
        const result = await api.launch(id)
        if ('status' in result) {
          setData(prev => ({ ...prev, statuses: { ...prev.statuses, [id]: 'update' } }))
          notify('Для сборки доступно обновление. Нажмите «Обновить» перед запуском.')
        } else if (beforeExit === exitEpoch.current) {
          setData(prev => ({ ...prev, game: { packId: id, ...result } }))
          notify('Minecraft запущен')
        }
      } else {
        await api.install(id)
        setData(prev => ({ ...prev, statuses: { ...prev.statuses, [id]: 'installed' } }))
        notify('Файлы сборки готовы')
      }
    } catch (err) { notify(errorMessage(err), true) }
    finally {
      lock.current = false; setAction(false); setProgress(null)
      try { await updateCatalog() } catch { /* The operation has already returned its own result. */ }
    }
  }
  async function launchClient(id: string) {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || data.game || progress) return
    const beforeExit = exitEpoch.current
    lock.current = true; setAction(true); setNotice(null)
    setProgress({ phase: 'profile', subject: 'Автономные клиенты', message: 'Подготавливаем клиент', percent: 0 })
    try {
      const result = await api.launchCustomVersion(id)
      if (beforeExit === exitEpoch.current) {
        setData(prev => ({ ...prev, game: result }))
        notify('Клиент запущен')
      }
    } catch (err) { notify(errorMessage(err), true) }
    finally { lock.current = false; setAction(false); setProgress(null) }
  }
  async function launchNativeClient(id: string) {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || data.game || progress) return
    const beforeExit = exitEpoch.current
    lock.current = true; setAction(true); setNotice(null)
    setProgress({ phase: 'native', subject: 'Rust-клиент', message: 'Запускаем клиент', percent: 0 })
    try {
      const result = await api.launchNativeClient(id)
      if (beforeExit === exitEpoch.current) {
        setData(prev => ({ ...prev, game: result }))
        notify('Клиент запущен')
      }
    } catch (err) { notify(errorMessage(err), true) }
    finally { lock.current = false; setAction(false); setProgress(null) }
  }
  async function startHorizon() {
    const beforeExit = exitEpoch.current
    setProgress({ phase: 'horizon', subject: 'Horizon (Rust)', message: 'Запускаем Horizon', percent: 0 })
    const result = await api.launchHorizon()
    if (beforeExit === exitEpoch.current) {
      setData(prev => ({ ...prev, game: result }))
      notify('Horizon запущен')
    }
  }
  async function installHorizon() {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || data.game || progress) return
    lock.current = true; setAction(true); setNotice(null)
    setProgress({ phase: 'horizon', subject: 'Horizon (Rust)', message: 'Готовим Horizon', percent: 0 })
    try {
      const previous = await api.horizonStatus()
      await api.installHorizon()
      notify(previous.installed ? 'Движок Horizon обновлён. Мир и моды сохранены.' : 'Horizon установлен')
      if (!previous.installed) await startHorizon()
    } catch (err) { notify(errorMessage(err), true) }
    finally { lock.current = false; setAction(false); setProgress(null) }
  }
  async function launchHorizon() {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || data.game || progress) return
    lock.current = true; setAction(true); setNotice(null)
    setProgress({ phase: 'horizon', subject: 'Horizon (Rust)', message: 'Готовим Horizon', percent: 0 })
    try {
      await startHorizon()
    } catch (err) { notify(errorMessage(err), true) }
    finally { lock.current = false; setAction(false); setProgress(null) }
  }
  function selectInstance(pack: Pack) {
    catalogRevision.current++
    setData(prev => ({ ...prev, packs: prev.packs.some(item => item.id === pack.id)
      ? prev.packs.map(item => item.id === pack.id ? pack : item) : [...prev.packs, pack],
      statuses: { ...prev.statuses, [pack.id]: 'installed' } }))
    select(pack.id)
  }
  function instanceSaved(pack: Pack) {
    selectInstance(pack)
    setEditor(null)
    notify(editor === 'create' ? 'Сборка создана' : 'Изменения сохранены')
  }
  function preparePublication(pack: Pack) {
    selectInstance(pack)
    setEditor(null)
    setPublishing(pack)
  }
  function published() {
    setPublishing(null)
    setTab('community')
    notify('Сборка отправлена на проверку. Она появится в каталоге после одобрения в Telegram.')
  }
  async function installPublication(entry: CommunityEntry) {
    if (!isDesktop) { setCopied(false); setDesktopHelp(true); return }
    if (lock.current || !ready || data.game || progress) return
    lock.current = true
    setAction(true)
    setNotice(null)
    setProgress({ phase: 'community', subject: entry.manifest.name, message: 'Получаем манифест сборки', percent: 0 })
    try {
      const pack = await api.installCommunity(entry.id)
      selectInstance(pack)
      setTab('packs')
      notify('«' + pack.name + '» установлена в библиотеку.')
    } catch (err) { notify(errorMessage(err), true) }
    finally {
      lock.current = false
      setAction(false)
      setProgress(null)
    }
  }
  function instanceRemoved(id: string) {
    catalogRevision.current++
    setData(prev => {
      const statuses = { ...prev.statuses }
      delete statuses[id]
      return { ...prev, statuses, packs: prev.packs.filter(item => item.id !== id), screenshots: prev.screenshots.filter(shot => shot.packId !== id) }
    })
    select(data.packs.find(item => item.id !== id)?.id || '')
    setEditor(null)
    notify('Сборка перемещена в корзину')
  }
  function saved(settings: Settings) {
    const needsReload = settings.catalogUrl !== data.settings.catalogUrl || settings.installDir !== data.settings.installDir
    setData(prev => ({ ...prev, settings }))
    if (needsReload) {
      const revision = ++catalogRevision.current
      setReady(false)
      void api.bootstrap().then(next => {
        if (revision !== catalogRevision.current) return
        setData(next)
        setReady(true)
        if (next.warnings?.length) notify(next.warnings.join(' '), true)
      }).catch(err => { if (revision === catalogRevision.current) notify(errorMessage(err), true) })
    }
  }
  async function copyCommand() {
    try { await navigator.clipboard.writeText('npm run dev'); setCopied(true) } catch { notify('Команду можно скопировать из блока запуска.') }
  }
  const busy = Boolean(progress) || action
  const running = Boolean(data.game)
  const horizonLibraryCard = <HorizonLibraryCard
    refreshKey={JSON.stringify([data.settings.installDir, data.game?.packId, data.game?.pid, exitEpoch.current])}
    busy={busy || running || !ready} running={data.game?.packId === 'horizon'}
    onInstall={() => void installHorizon()} onLaunch={() => void launchHorizon()}
    onOpenContent={() => setHorizonContentOpen(true)} onOpenSettings={() => setHorizonSettingsOpen(true)} notify={notify} />
  return <div className="app-shell">
    <Sidebar tab={tab} changeTab={setTab} account={data.account} editProfile={() => setProfile(true)} version={data.launcherVersion} />
    <div className="workspace"><Titlebar tab={tab} activity={busy} running={running} />
      <UpdateBanner onOpenSettings={() => setTab('settings')} />
      <main className="content-scroll" ref={scroller}><div className="content">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={tab} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -3 }} transition={{ duration: .15 }}>
            {tab === 'settings' ? <SettingsPage settings={data.settings} system={data.system} onSaved={saved} notify={notify} progress={progress} /> :
             tab === 'clients' ? <ClientsPage busy={busy || running || !ready}
               notify={notify} onLaunchNativeClient={id => void launchNativeClient(id)} onLaunchClient={id => void launchClient(id)}
               onInstallHorizon={() => void installHorizon()} onLaunchHorizon={() => void launchHorizon()} libraryKey={data.settings.installDir} /> :
             tab === 'community' ? <CommunityCatalog busy={busy || running || !ready}
               onInstall={entry => void installPublication(entry)} openLibrary={() => setTab('packs')} /> :
             tab === 'screenshots' && selectedPack ? <ScreenshotsPage packs={data.packs} pack={selectedPack} screenshots={data.screenshots}
               onScreenshots={screenshots => setData(prev => ({...prev, screenshots}))} notify={notify} /> :
             tab === 'content' && selectedPack ? <ContentPage packs={data.packs} pack={selectedPack} onSelect={select} status={data.statuses[selectedPack.id] || 'available'}
               onInstall={() => void run(false)} busy={busy || running || !ready} notify={notify} /> :
             selectedPack ? <PacksPage pack={selectedPack} packs={data.packs} statuses={data.statuses} onSelect={select}
               onLaunch={() => void run(true)} onInstall={id => void run(false, id)} onContent={() => setTab('content')} onRefresh={() => void refresh()}
               onCreate={() => setEditor('create')} onEdit={() => setEditor(selectedPack)}
               busy={busy || !ready} running={running} refreshing={refreshing} banner={horizonLibraryCard} /> :
             <div className="packs-page">
               <div className="page-intro library-intro"><h1>Библиотека сборок</h1></div>
               <div className="empty"><Gamepad2 /><h2>{data.warnings?.length ? 'Каталог недоступен' : 'Каталог пока пуст'}</h2>
               <button className="button primary" disabled={!ready || busy || running || refreshing} onClick={() => setEditor('create')}><Plus size={15} />Создать сборку</button>
               <button className="button quiet" disabled={refreshing} onClick={() => void refresh()}>Обновить каталог</button>
               <button className="text-action" onClick={() => setTab('settings')}>Настроить каталог</button></div>
               {horizonLibraryCard}
             </div>}
          </motion.div>
        </AnimatePresence>
      </div></main>
    </div>
    <AnimatePresence>{progress && progress.phase !== 'running' && <motion.section className="progress-dock" aria-label="Ход операции"
      initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
      <div className="progress-top"><span className="progress-icon"><Download size={20} /></span><div><strong>{progress.message}</strong>
        <small>{data.packs.find(item => item.id === progress.packId)?.name || progress.subject || 'Среда Java'}<i />{(progress.speedMbps || 0).toFixed(1).replace('.', ',')} МБ/с</small></div>
        <b>{Math.round(progress.percent)}%</b></div>
      <div className="progress-track" role="progressbar" aria-label={progress.message} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.percent)}>
        <motion.div animate={{ width: Math.max(0, Math.min(100, progress.percent)) + '%' }} transition={{ duration: .13 }} />
      </div></motion.section>}</AnimatePresence>
    <AnimatePresence>{notice && <motion.div key={notice.id} role={notice.error ? 'alert' : 'status'} className={'toast' + (notice.error ? ' error' : '') + (progress ? ' raised' : '')}
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 5 }}>
      {notice.error ? <AlertCircle size={18} /> : <Check size={18} />}<span>{notice.message}</span>
      <button aria-label="Скрыть уведомление" onClick={() => setNotice(null)}><X size={15} /></button></motion.div>}</AnimatePresence>
    <AnimatePresence>{horizonContentOpen && <HorizonContentDialog busy={busy || running || !ready}
      refreshKey={data.settings.installDir} onClose={() => setHorizonContentOpen(false)} notify={notify} />}</AnimatePresence>
    <AnimatePresence>{horizonSettingsOpen && <Suspense fallback={null}><HorizonSettingsDialog busy={busy || !ready}
      running={data.game?.packId === 'horizon'} refreshKey={data.settings.installDir}
      onClose={() => setHorizonSettingsOpen(false)} notify={notify} /></Suspense>}</AnimatePresence>
    <AnimatePresence>{profile && <ProfileDialog account={data.account} onAccount={account => setData(prev => ({ ...prev, account }))}
      onClose={() => setProfile(false)} />}</AnimatePresence>
    <AnimatePresence mode="wait">{publishing ? <PublicationDialog key={'publish-' + publishing.id} pack={publishing}
      onClose={() => setPublishing(null)} onPublished={published} /> : editor ? <InstanceDialog
      key={editor === 'create' ? 'create' : editor.id} pack={editor === 'create' ? undefined : editor} onSaved={instanceSaved}
      onPublish={preparePublication} onRemoved={instanceRemoved} onClose={() => setEditor(null)} /> : null}</AnimatePresence>
    <AnimatePresence>{desktopHelp && <Dialog title="Запуск в приложении" onClose={() => setDesktopHelp(false)}>
      <p className="detail-description">Obsidian открывает Minecraft через настольное приложение. В папке проекта установите пакеты командой <code>npm install</code>, затем запустите лаунчер.</p>
      <div className="command-line"><code>npm run dev</code><button className="icon-button" title="Скопировать команду" aria-label="Скопировать команду" onClick={() => void copyCommand()}>
        {copied ? <Check size={16}/> : <Clipboard size={16}/>}</button></div>
    </Dialog>}</AnimatePresence>
  </div>
}
