import { useEffect, useRef, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { Box, Cpu, Download, FolderOpen, GitBranch, Package, Play, SlidersHorizontal, Wrench } from 'lucide-react'
import { api, errorMessage } from '../client'
import type { HorizonStatus } from '../types'
import { Dialog } from './ui'
import './library.css'

type Props = {
  refreshKey: string
  busy: boolean
  running: boolean
  onInstall: () => void
  onLaunch: () => void
  onOpenContent?: () => void
  onOpenSettings?: () => void
  notify: (message: string, error?: boolean) => void
}

function Cover({ large = false }: { large?: boolean }) {
  return <div className={'horizon-library-cover' + (large ? ' horizon-library-cover-large' : '')} aria-hidden="true">
    <Cpu size={large ? 54 : 37} strokeWidth={1.35} />
  </div>
}

export function HorizonLibraryCard({ refreshKey, busy, running, onInstall, onLaunch, onOpenContent, onOpenSettings, notify }: Props) {
  const [status, setStatus] = useState<HorizonStatus | null>(null)
  const [details, setDetails] = useState(false)
  const [openingFolder, setOpeningFolder] = useState(false)
  const opening = useRef(false)
  const mounted = useRef(false)
  const lastUpdateVersion = useRef('')
  const notifyRef = useRef(notify)
  useEffect(() => { notifyRef.current = notify }, [notify])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    let live = true
    let request = 0
    setStatus(null)
    async function refresh() {
      const current = ++request
      try {
        const next = await api.horizonStatus()
        if (live && current === request) setStatus(next)
      } catch (error) {
        if (live && current === request) notifyRef.current('Не удалось проверить Horizon: ' + errorMessage(error), true)
      }
    }
    const unsubscribe = api.onTaskEnd(task => {
      if (task.kind === 'horizon-install' || task.kind === 'horizon-launch') void refresh()
    })
    const unsubscribeUpdate = api.onLauncherUpdate(update => {
      if (!update.version || update.version === lastUpdateVersion.current) return
      if (!['available', 'current', 'ready'].includes(update.status)) return
      lastUpdateVersion.current = update.version
      void refresh()
    })
    void refresh()
    return () => { live = false; unsubscribe(); unsubscribeUpdate() }
  }, [refreshKey])

  const locked = status === null || busy || running || openingFolder
  const state = status === null ? 'checking' : running ? 'running' : !status.installed ? 'available' : status.updateAvailable ? 'update' : !status.prepared ? 'downloaded' : 'ready'
  const stateText = state === 'checking' ? 'Проверяем…' : state === 'running' ? 'В игре' : state === 'available' ? 'Не установлена'
    : state === 'update' ? 'Доступно обновление движка' : state === 'downloaded' ? 'Скачана, не подготовлена' : 'Готова к запуску'
  const primaryText = status === null ? 'Проверяем…' : running ? 'В игре' : !status.installed ? 'Установить и играть' : status.updateAvailable ? 'Обновить движок' : !status.prepared ? 'Подготовить' : 'Играть'
  const PrimaryIcon = !status?.installed || status.updateAvailable ? Download : !status.prepared ? Wrench : Play

  async function openFolder() {
    if (locked || opening.current) return
    opening.current = true
    setOpeningFolder(true)
    try { await api.openHorizonFolder() }
    catch (error) { if (mounted.current) notifyRef.current('Не удалось открыть папку Horizon: ' + errorMessage(error), true) }
    finally {
      opening.current = false
      if (mounted.current) setOpeningFolder(false)
    }
  }

  function actions(inDialog = false) {
    return <div className={'horizon-library-actions' + (inDialog ? ' horizon-library-dialog-actions' : '')}>
      <button type="button" className="button primary" disabled={locked} onClick={() => {
        if (locked) return
        setDetails(false)
        if (status?.installed && status.prepared && !status.updateAvailable) onLaunch()
        else onInstall()
      }}><PrimaryIcon size={15} />{primaryText}</button>
      {status?.installed && <button type="button" className="button quiet" disabled={locked} onClick={() => void openFolder()}>
        <FolderOpen size={15} />Открыть папку
      </button>}
      {onOpenContent && <button type="button" className="button quiet" disabled={locked} onClick={() => {
        if (locked) return
        setDetails(false)
        onOpenContent()
      }}><Package size={15} />Контент</button>}
      {onOpenSettings && <button type="button" className="button quiet"
        disabled={status === null || (busy && !running) || openingFolder} onClick={() => {
          setDetails(false)
          onOpenSettings()
        }}><SlidersHorizontal size={15} />Графика</button>}
    </div>
  }

  return <>
    <article className="horizon-library-card" aria-label="Horizon — встроенная сборка на Rust">
      <Cover />
      <div className="horizon-library-copy">
        <div className="horizon-library-heading"><h2><button type="button" className="horizon-library-details" aria-label="Подробнее о Horizon"
          aria-haspopup="dialog" onClick={() => setDetails(true)}>Horizon</button></h2><span className="horizon-library-badge">Встроенная · Rust</span></div>
        <div className="horizon-library-meta"><span>Minecraft 26.3</span><span className={'horizon-library-status horizon-library-status-' + state} role="status"><i />{stateText}</span></div>
        <p>Нативный клиент Minecraft для одиночной игры и совместных приключений.</p>
      </div>
      {actions()}
    </article>
    <AnimatePresence>{details && <Dialog title="Horizon" onClose={() => setDetails(false)}>
      <Cover large />
      <div className="detail-facts horizon-library-facts"><span><Box size={15} />Minecraft 26.3</span><span><Cpu size={15} />Rust</span>
        <span><GitBranch size={15} />{status ? 'Версия ' + (status.updateAvailable ? status.installedVersion + ' → ' : '') + status.version : 'Проверяем версию…'}</span></div>
      <span className={'horizon-library-status horizon-library-status-' + state} role="status"><i />{stateText}</span>
      <p className="detail-description horizon-library-description">Horizon — нативный клиент Minecraft на Rust. Работает без Java и без аккаунта Microsoft.
        Играйте в одиночку или на серверах без проверки аккаунта. Серверы с online-mode не поддерживаются.</p>
      {actions(true)}
    </Dialog>}</AnimatePresence>
  </>
}
