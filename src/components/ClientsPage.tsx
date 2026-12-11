import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MotionConfig, motion } from 'framer-motion'
import { AlertTriangle, Archive, Cpu, FolderOpen, GitBranch, LoaderCircle, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import { Dialog } from './ui'
import type { CustomVersion, HorizonStatus, NativeClient } from '../types'
import './library.css'
import './clients.css'

interface ClientsPageProps {
  busy: boolean
  notify: (message: string, error?: boolean) => void
  onLaunchClient: (id: string) => void
  onLaunchNativeClient: (id: string) => void
  onInstallHorizon: () => void
  onLaunchHorizon: () => void
  libraryKey: string
}

interface ReadResult { items: CustomVersion[]; error?: string }

function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <div className="clients-empty panel"><span className="clients-empty-icon">{icon}</span><h2>{title}</h2><p>{children}</p></div>
}
function ReadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="clients-read-error panel" role="alert"><AlertTriangle size={19} /><p>{message}</p>
    <button type="button" className="button quiet" onClick={retry}><RefreshCw size={14} />Повторить</button></div>
}
function Loading({ children }: { children: ReactNode }) {
  return <div className="clients-loading" role="status"><LoaderCircle size={17} className="clients-spin" />{children}</div>
}

export function ClientsPage(props: ClientsPageProps) {
  return <MotionConfig reducedMotion="user"><ClientsWorkspace key={props.libraryKey} {...props} /></MotionConfig>
}

function JavaWorkspace({ busy, notify, onLaunchClient }: ClientsPageProps) {
  const [clients, setClients] = useState<ReadResult | null>(null)
  const [refreshClients, setRefreshClients] = useState(0)
  const [pending, setPending] = useState('')
  const operation = useRef(false)
  const mounted = useRef(true)
  const locked = busy || Boolean(pending)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let live = true
    setClients(null)
    void api.listCustomVersions().then(items => {
      if (live) setClients({ items })
    }).catch(error => { if (live) setClients({ items: [], error: errorMessage(error) }) })
    return () => { live = false }
  }, [refreshClients])

  async function importClient(kind: 'zip' | 'folder') {
    if (operation.current || busy) return
    if (!isDesktop) { notify('Импорт клиентов доступен в настольном лаунчере.'); return }
    operation.current = true
    setPending('client-' + kind)
    try {
      const client = await api.importCustomVersion(kind)
      if (client && mounted.current) {
        setRefreshClients(value => value + 1)
        notify('Клиент «' + client.name + '» импортирован и готов к запуску.')
      }
    } catch (error) {
      if (mounted.current) notify(errorMessage(error), true)
    } finally {
      operation.current = false
      if (mounted.current) setPending('')
    }
  }

  return <section className="clients-page" aria-label="Клиенты">
    <header className="page-intro clients-heading">
      <div><h1>Клиенты</h1><p>Самостоятельные клиенты Minecraft</p></div>
    </header>
    <div className="clients-client-intro panel"><span className="clients-context-icon"><Cpu size={27} /></span>
      <div><h2>Автономные Java-клиенты</h2><p>Импортируйте клиент с парой файлов &lt;name&gt;.json и &lt;name&gt;.jar. Базовая версия Minecraft будет подготовлена при запуске.</p></div>
    </div>
    <div className="clients-section-heading"><div><h2>Установленные клиенты</h2><p>Каждый клиент запускается с собственным игровым профилем.</p></div>
      <div className="clients-actions"><motion.button type="button" className="button primary" disabled={locked} whileTap={{ scale: .97 }} onClick={() => void importClient('zip')}>
        {pending === 'client-zip' ? <LoaderCircle size={16} className="clients-spin" /> : <Plus size={16} />}Импортировать клиент (.zip)
      </motion.button><motion.button type="button" className="button quiet" disabled={locked} whileTap={{ scale: .97 }} onClick={() => void importClient('folder')}>
        {pending === 'client-folder' ? <LoaderCircle size={16} className="clients-spin" /> : <FolderOpen size={16} />}Из папки
      </motion.button></div>
    </div>
    {!clients ? <Loading>Проверяем установленные клиенты…</Loading> : clients.error ? <ReadError message={clients.error} retry={() => setRefreshClients(value => value + 1)} />
      : clients.items.length ? <ul className="clients-client-list">{clients.items.map((client, index) => <motion.li className="panel" key={client.id}
        initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .16, delay: Math.min(index, 6) * .025 }}>
        <span className="clients-client-icon"><Cpu size={25} /></span><div className="clients-client-copy"><h3>{client.name}</h3>
          <span><GitBranch size={13} />Minecraft {client.mcVersion}</span><small title={client.mainClass}>{client.mainClass}</small></div>
        <motion.button type="button" className="button primary" disabled={locked} whileTap={{ scale: .97 }} onClick={() => onLaunchClient(client.id)} aria-label={'Запустить ' + client.name}><Play size={15} fill="currentColor" />Запустить</motion.button>
      </motion.li>)}</ul> : <Empty icon={<Archive size={27} />} title="Импортируйте первый клиент">Выберите ZIP-архив или папку готового клиента. После импорта профиль появится здесь.</Empty>}
  </section>
}


type View = 'java' | 'native'
function ClientsWorkspace(props: ClientsPageProps) {
  const [view, setView] = useState<View>('java')
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  return <div className="clients-page">
    <div className="clients-tabs" role="tablist" aria-label="Тип клиента">
      {(['java', 'native'] as const).map((value, index) => <button type="button" role="tab" key={value}
        id={'clients-tab-' + value} aria-controls={'clients-panel-' + value} aria-selected={view === value}
        tabIndex={view === value ? 0 : -1} ref={element => { tabs.current[index] = element }}
        onClick={() => setView(value)} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index
          setView(next === 0 ? 'java' : 'native'); tabs.current[next]?.focus()
        }}>{value === 'java' ? 'Java-клиенты' : 'Rust / нативные'}</button>)}
    </div>
    <div role="tabpanel" id="clients-panel-java" aria-labelledby="clients-tab-java" hidden={view !== 'java'}><JavaWorkspace {...props} /></div>
    <div role="tabpanel" id="clients-panel-native" aria-labelledby="clients-tab-native" hidden={view !== 'native'}><NativeWorkspace {...props} /></div>
  </div>
}

function nativeSize(bytes: number) {
  return bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' МБ' : Math.max(1, Math.ceil(bytes / 1024)) + ' КБ'
}

function NativeWorkspace({ busy, notify, onLaunchNativeClient, onInstallHorizon, onLaunchHorizon }: ClientsPageProps) {
  const [clients, setClients] = useState<NativeClient[] | null>(null)
  const [horizon, setHorizon] = useState<HorizonStatus | null>(null)
  const [horizonError, setHorizonError] = useState('')
  const [reinstallingHorizon, setReinstallingHorizon] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState('')
  const [removing, setRemoving] = useState<NativeClient | null>(null)
  const operation = useRef(false)
  const mounted = useRef(true)
  const locked = busy || Boolean(pending)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    let live = true
    setClients(null); setError('')
    void api.listNativeClients().then(items => { if (live) setClients(items) })
      .catch(reason => { if (live) setError(errorMessage(reason)) })
    return () => { live = false }
  }, [revision])
  useEffect(() => {
    let live = true
    setHorizonError('')
    void api.horizonStatus().then(status => { if (live) setHorizon(status) })
      .catch(reason => { if (live) setHorizonError(errorMessage(reason)) })
    return () => { live = false }
  }, [revision, busy])
  useEffect(() => api.onTaskEnd(task => {
    if (task.kind === 'horizon-install') setRevision(value => value + 1)
  }), [])
  async function perform(key: string, action: () => Promise<void>) {
    if (operation.current || busy) return
    operation.current = true; setPending(key)
    try { await action() } catch (reason) { if (mounted.current) notify(errorMessage(reason), true) }
    finally { operation.current = false; if (mounted.current) setPending('') }
  }
  function importClient(kind: 'exe' | 'zip' | 'folder') {
    if (!isDesktop) { notify('Импорт клиентов доступен в настольном лаунчере.'); return }
    void perform(kind, async () => {
      const client = await api.importNativeClient(kind)
      if (client && mounted.current) { setRevision(value => value + 1); notify('Клиент «' + client.name + '» импортирован') }
    })
  }
  return <section className="clients-page" aria-label="Rust и нативные клиенты">
    <header className="page-intro clients-heading"><div><h1>Rust / нативные</h1><p>Самостоятельные клиенты Minecraft без Java</p></div></header>
    <div className="panel clients-horizon-card">
      <div className="clients-horizon-heading"><span className="clients-context-icon"><Cpu size={27} /></span>
        <div className="clients-horizon-title"><div><h2>Horizon</h2><span className="clients-horizon-badge">Встроенный</span></div><p>Minecraft 26.3 на Rust</p></div>
        <span className={'clients-horizon-status' + (horizon?.prepared ? ' clients-horizon-ready' : '')} role="status">
          {horizon ? horizon.prepared ? 'Готов к запуску' : horizon.installed ? 'Скачан, готовится' : 'Не установлен' : 'Проверяем статус…'}
        </span>
      </div>
      <p className="clients-horizon-description">Клиент скачивается с официального GitHub при первом запуске, SHA-256 проверяется. Первая установка: клиент 30 МБ + файлы Minecraft 26.3 и Java 25 (около 700 МБ). Horizon работает без Java и без аккаунта в одиночной игре; серверы с online-mode требуют аккаунт Microsoft — этот лаунчер его не поддерживает.</p>
      {horizonError && <div className="clients-horizon-error" role="alert"><AlertTriangle size={16} /><p>{horizonError}</p>
        <button type="button" className="button quiet" disabled={locked} onClick={() => setRevision(value => value + 1)}><RefreshCw size={14} />Повторить</button>
      </div>}
      <div className="clients-actions clients-horizon-actions">
        <button type="button" className="button primary" disabled={locked || !horizon} onClick={horizon?.installed ? onLaunchHorizon : onInstallHorizon}><Play size={15} />{horizon?.installed ? 'Играть' : 'Установить и играть'}</button>
        {horizon?.installed && <>
          <button type="button" className="button quiet" disabled={locked} onClick={() => void perform('horizon-open', async () => { await api.openHorizonFolder() })}><FolderOpen size={15} />Открыть папку</button>
          <button type="button" className="button quiet" disabled={locked} onClick={() => setReinstallingHorizon(true)}><RefreshCw size={15} />Переустановить</button>
        </>}
      </div>
    </div>
    <div className="clients-client-intro panel"><span className="clients-context-icon"><Cpu size={27} /></span><div>
      <h2>Другие нативные клиенты</h2>
      <p>Скачайте клиент с официального сайта и импортируйте файл. Импортированные клиенты не обновляются автоматически.</p>
      <p>Аккаунт и настройки вводятся в самом клиенте. Примеры: Pomme, Leafish, Mako.</p>
    </div></div>
    <div className="clients-section-heading"><h2>Установленные клиенты</h2><div className="clients-actions">
      <button type="button" className="button primary" disabled={locked} onClick={() => importClient('exe')}><Plus size={16} />Импортировать .exe</button>
      <button type="button" className="button quiet" disabled={locked} onClick={() => importClient('zip')}><Archive size={16} />Импортировать .zip</button>
      <button type="button" className="button quiet" disabled={locked} onClick={() => importClient('folder')}><FolderOpen size={16} />Из папки</button>
    </div></div>
    {pending && <Loading>Выполняем операцию…</Loading>}
    {error ? <ReadError message={error} retry={() => setRevision(value => value + 1)} /> : !clients ? <Loading>Проверяем установленные клиенты…</Loading>
      : clients.length ? <ul className="clients-client-list clients-native-list">{clients.map(client => <li className="panel" key={client.id}>
        <span className="clients-client-icon"><Cpu size={25} /></span><div className="clients-client-copy"><h3>{client.name}</h3>
          <span>{nativeSize(client.sizeBytes)} · Импорт: {new Date(client.importedAt).toLocaleDateString('ru-RU')}</span>
          <small title={client.executable}>{client.executable}</small></div>
        <div className="clients-actions">
          <button type="button" className="button primary" disabled={locked} onClick={() => onLaunchNativeClient(client.id)} aria-label={'Запустить ' + client.name}><Play size={15} />Запустить</button>
          <button type="button" className="button quiet" disabled={locked} onClick={() => void perform('open', async () => { await api.openNativeClientFolder(client.id) })}><FolderOpen size={15} />Открыть папку</button>
          <button type="button" className="button quiet" disabled={locked} onClick={() => setRemoving(client)} aria-label={'Удалить ' + client.name}><Trash2 size={15} />Удалить</button>
        </div>
      </li>)}</ul> : <Empty icon={<Archive size={27} />} title="Добавьте Rust-клиент">Импортируйте .exe, ZIP-архив или папку готового клиента с официального сайта.</Empty>}
    {removing && <Dialog title={'Удалить «' + removing.name + '»?'} description="Папка клиента со всеми настройками и логами будет перемещена в корзину."
      onClose={() => { if (!operation.current) setRemoving(null) }}>
      <div className="clients-actions clients-dialog-actions"><button type="button" className="button quiet" disabled={locked} onClick={() => setRemoving(null)}>Отмена</button>
        <button type="button" className="button primary" disabled={locked} onClick={() => void perform('remove', async () => {
          const items = await api.removeNativeClient(removing.id)
          if (mounted.current) { setClients(items); setRevision(value => value + 1); setRemoving(null); notify('Клиент удалён') }
        })}>Удалить</button></div>
    </Dialog>}
    {reinstallingHorizon && <Dialog title="Переустановить Horizon?" description="Клиент будет скачан заново. Папка Horizon с настройками, мирами и журналами будет заменена."
      onClose={() => { if (!locked) setReinstallingHorizon(false) }}>
      <div className="clients-actions clients-dialog-actions"><button type="button" className="button quiet" disabled={locked} onClick={() => setReinstallingHorizon(false)}>Отмена</button>
        <button type="button" className="button primary" disabled={locked} onClick={() => { setReinstallingHorizon(false); onInstallHorizon() }}>Переустановить</button></div>
    </Dialog>}
  </section>
}
