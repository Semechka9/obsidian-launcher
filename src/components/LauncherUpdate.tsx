import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Check, Download, RefreshCw, Rocket } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { HorizonStatus, LauncherUpdateState } from '../types'
import './updates.css'

type Pending = 'check' | 'download' | 'install' | 'dismiss' | null

function formatDate(value: string | null) {
  if (!value) return 'ещё не проверялось'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'ещё не проверялось' : date.toLocaleString('ru-RU')
}

function formatSize(bytes: number) {
  return bytes > 0 ? (bytes / 1024 / 1024).toFixed(1).replace('.', ',') + ' МБ' : ''
}

export function useLauncherUpdate() {
  const [state, setState] = useState<LauncherUpdateState | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void api.launcherUpdate().then(next => { if (live) setState(next) }).catch(error => { if (live) setFailure(errorMessage(error)) })
    const dispose = api.onLauncherUpdate(next => {
      if (!live) return
      setState(next)
      if (next.status !== 'error') setFailure(null)
    })
    return () => { live = false; dispose() }
  }, [])

  const run = useCallback(async (kind: Exclude<Pending, null>, action: () => Promise<LauncherUpdateState>) => {
    setPending(kind)
    setFailure(null)
    try { setState(await action()) }
    catch (error) { setFailure(errorMessage(error)) }
    finally { setPending(null) }
  }, [])

  return {
    state, pending, failure,
    check: () => run('check', () => api.checkLauncherUpdate()),
    download: () => run('download', () => api.downloadLauncherUpdate()),
    install: () => run('install', () => api.installLauncherUpdate()),
    dismiss: (version: string) => run('dismiss', () => api.dismissLauncherUpdate(version)),
  }
}

export function UpdateBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const update = useLauncherUpdate()
  const state = update.state
  if (!state) return null
  if (!['available', 'downloading', 'ready', 'error'].includes(state.status)) return null
  if (state.status === 'available' && state.dismissedVersion === state.version) return null
  const visibleError = update.failure || (state.status === 'error' ? state.error : null)
  return <section className={'update-banner update-banner-' + state.status} aria-label="Обновление лаунчера">
    <span className="update-banner-icon" aria-hidden="true">
      {state.status === 'error' ? <AlertCircle size={18} /> : state.status === 'ready' ? <Rocket size={18} /> : <Download size={18} />}
    </span>
    <div className="update-banner-copy">
      {state.status === 'available' && <><strong>Доступно обновление {state.version}</strong>
        <span>Лаунчер {state.currentVersion} → {state.version}{state.sizeBytes ? ' · ' + formatSize(state.sizeBytes) : ''}</span></>}
      {state.status === 'downloading' && <><strong>Скачиваем обновление {state.version}</strong>
        <span className="update-banner-progress"><i style={{ width: Math.max(0, Math.min(100, state.percent)) + '%' }} /></span>
        <small>{state.percent}%</small></>}
      {state.status === 'ready' && <><strong>Обновление {state.version} скачано</strong>
        <span>Перезапустите лаунчер, чтобы установить его.</span></>}
      {state.status === 'error' && <><strong>Не удалось обновить лаунчер</strong>
        <span>{visibleError || 'Повторите проверку обновлений в настройках.'}</span></>}
    </div>
    <div className="update-banner-actions">
      {state.status === 'available' && <>
        <button type="button" className="button primary" disabled={update.pending !== null} onClick={() => void update.download()}>
          <Download size={15} />{update.pending === 'download' ? 'Скачиваем…' : 'Скачать'}
        </button>
        <button type="button" className="button quiet" disabled={update.pending !== null || !state.version} onClick={() => state.version && void update.dismiss(state.version)}>Позже</button>
      </>}
      {state.status === 'downloading' && <span className="update-banner-percent">{state.percent}%</span>}
      {state.status === 'ready' && <button type="button" className="button primary" disabled={update.pending !== null || !state.canInstall}
        onClick={() => void update.install()}><Rocket size={15} />{update.pending === 'install' ? 'Запускаем…' : 'Перезапустить и установить'}</button>}
      {state.status === 'error' && <button type="button" className="button quiet" disabled={update.pending !== null}
        onClick={() => void update.check()}><RefreshCw size={15} />Повторить</button>}
      {state.status !== 'downloading' && <button type="button" className="button quiet" onClick={onOpenSettings}>Настройки</button>}
    </div>
  </section>
}

export function LauncherUpdateCard() {
  const update = useLauncherUpdate()
  const state = update.state
  const [horizon, setHorizon] = useState<HorizonStatus | null>(null)

  useEffect(() => {
    if (!isDesktop) return
    let live = true
    void api.horizonStatus().then(next => { if (live) setHorizon(next) }).catch(() => {})
    return () => { live = false }
  }, [state?.version, state?.checkedAt])

  const failure = update.failure
  const error = failure || (state?.status === 'error' ? state.error : null)
  const canDownload = Boolean(state?.version) && (state?.status === 'available' || state?.status === 'error')
  const horizonText = horizon
    ? horizon.installed
      ? (horizon.installedVersion || 'неизвестно') + ' → ' + horizon.version + (horizon.updateAvailable ? ' · доступно обновление' : ' · актуально')
      : 'не установлен → ' + horizon.version
    : 'проверяем…'

  return <section className="settings-card panel update-card" aria-label="Обновления">
    <h2><span className="settings-title-icon"><Download size={18} /></span>Обновления</h2>
    {error && <div className="update-card-error" role="alert"><AlertCircle size={15} />{error}</div>}
    {state?.status === 'disabled' && <p className="settings-hint">{state.manifestUrl
      ? state.error || 'Обновления не настроены.'
      : 'Обновления не настроены. Укажите VITE_UPDATE_URL при сборке.'}</p>}
    {state?.status === 'unsupported' && <p className="settings-hint">Автообновление сейчас доступно только в установленной версии для Windows.</p>}
    <div className="update-card-grid">
      <div><span>Лаунчер</span><strong>{state?.currentVersion || '—'}</strong></div>
      <div><span>Канал</span><strong>{state?.channel || 'stable'}</strong></div>
      <div><span>Последняя проверка</span><strong>{formatDate(state?.checkedAt || null)}</strong></div>
      <div><span>Движок Horizon</span><strong>{horizonText}</strong></div>
      <div><span>Реестр контента</span><strong>обновляется автоматически раз в 24 часа</strong></div>
    </div>
    {state?.version && state.status !== 'current' && state.status !== 'disabled' && <div className="update-card-version">
      <strong>Доступна версия {state.version}</strong>
      {state.publishedAt && <small>опубликована {formatDate(state.publishedAt)}</small>}
      {state.sizeBytes > 0 && <small>{formatSize(state.sizeBytes)}</small>}
    </div>}
    {state?.notes && <p className="update-card-notes">{state.notes}</p>}
    <div className="update-card-actions">
      <button type="button" className="button" disabled={update.pending !== null || state?.status === 'disabled'}
        onClick={() => void update.check()}><RefreshCw size={15} />{update.pending === 'check' ? 'Проверяем…' : 'Проверить обновления'}</button>
      {canDownload && <button type="button" className="button primary" disabled={update.pending !== null}
        onClick={() => void update.download()}><Download size={15} />{update.pending === 'download' ? 'Скачиваем…' : 'Скачать обновление'}</button>}
      {state?.status === 'ready' && <button type="button" className="button primary" disabled={update.pending !== null || !state.canInstall}
        onClick={() => void update.install()}><Rocket size={15} />Перезапустить и установить</button>}
      {state?.status === 'downloading' && <span className="update-card-progress"><i style={{ width: state.percent + '%' }} /><small>{state.percent}%</small></span>}
      {state?.status === 'current' && <span className="update-card-current"><Check size={15} />Установлена последняя версия</span>}
    </div>
    {!isDesktop && <p className="settings-hint">Проверка доступна в настольном приложении.</p>}
    {isDesktop && state && !state.canInstall && state.status === 'ready' && <p className="settings-hint">Установка доступна только в собранной версии лаунчера.</p>}
    {isDesktop && state?.status === 'ready' && state.canInstall && <p className="settings-hint">Игра будет закрыта. Установщик перезапустит лаунчер автоматически.</p>}
  </section>
}
