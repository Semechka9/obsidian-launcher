import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, Check, Download, RefreshCw, Rocket } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { HorizonStatus, LauncherUpdateState } from '../types'
import './updates.css'

type Pending = 'check' | 'download' | 'install' | 'dismiss' | null
type UpdateFailure = { message: string; operation: LauncherUpdateState['errorOperation'] }

function errorTitle(operation: LauncherUpdateState['errorOperation']) {
  return operation === 'check' ? 'Не удалось проверить обновления' : 'Не удалось обновить лаунчер'
}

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
  const [failure, setFailure] = useState<UpdateFailure | null>(null)

  useEffect(() => {
    let live = true
    void api.launcherUpdate().then(next => { if (live) setState(next) })
      .catch(error => { if (live) setFailure({ message: errorMessage(error), operation: 'check' }) })
    const dispose = api.onLauncherUpdate(next => {
      if (!live) return
      setState(next)
      setFailure(null)
    })
    return () => { live = false; dispose() }
  }, [])

  const run = useCallback(async (kind: Exclude<Pending, null>, action: () => Promise<LauncherUpdateState>) => {
    setPending(kind)
    setFailure(null)
    try { setState(await action()) }
    catch (error) { setFailure({ message: errorMessage(error), operation: kind === 'dismiss' ? null : kind }) }
    finally { setPending(null) }
  }, [])

  return {
    state, pending,
    failure: failure?.message ?? (state?.errorOperation ? state.error : null),
    errorOperation: failure ? failure.operation : state?.errorOperation || null,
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
  const updateFailed = update.failure !== null && (update.errorOperation === 'download' || update.errorOperation === 'install')
  const status = updateFailed ? 'error' : state.status
  if (!['available', 'downloading', 'ready', 'error'].includes(status)) return null
  if (status === 'error' && !updateFailed) return null
  if (status === 'available' && state.dismissedVersion === state.version) return null
  return <section className={'update-banner update-banner-' + status} aria-label="Обновление лаунчера">
    <span className="update-banner-icon" aria-hidden="true">
      {status === 'error' ? <AlertCircle size={18} /> : status === 'ready' ? <Rocket size={18} /> : <Download size={18} />}
    </span>
    <div className="update-banner-copy">
      {status === 'available' && <><strong>Доступно обновление {state.version}</strong>
        <span>Лаунчер {state.currentVersion} → {state.version}{state.sizeBytes ? ' · ' + formatSize(state.sizeBytes) : ''}</span></>}
      {status === 'downloading' && <><strong>Скачиваем обновление {state.version}</strong>
        <span className="update-banner-progress"><i style={{ width: Math.max(0, Math.min(100, state.percent)) + '%' }} /></span>
        <small>{state.percent}%</small></>}
      {status === 'ready' && <><strong>Обновление {state.version} скачано</strong>
        <span>Перезапустите лаунчер, чтобы установить его.</span></>}
      {status === 'error' && <><strong>{errorTitle(update.errorOperation)}</strong>
        <span>{update.failure}</span></>}
    </div>
    <div className="update-banner-actions">
      {status === 'available' && <>
        <button type="button" className="button primary" disabled={update.pending !== null} onClick={() => void update.download()}>
          <Download size={15} />{update.pending === 'download' ? 'Скачиваем…' : 'Скачать'}
        </button>
        <button type="button" className="button quiet" disabled={update.pending !== null || !state.version} onClick={() => state.version && void update.dismiss(state.version)}>Позже</button>
      </>}
      {status === 'downloading' && <span className="update-banner-percent">{state.percent}%</span>}
      {status === 'ready' && <button type="button" className="button primary" disabled={update.pending !== null || !state.canInstall}
        onClick={() => void update.install()}><Rocket size={15} />{update.pending === 'install' ? 'Запускаем…' : 'Перезапустить и установить'}</button>}
      {status === 'error' && <button type="button" className="button quiet" disabled={update.pending !== null}
        onClick={() => void update.check()}><RefreshCw size={15} />Повторить</button>}
      {status !== 'downloading' && <button type="button" className="button quiet" onClick={onOpenSettings}>Настройки</button>}
    </div>
  </section>
}

export function LauncherUpdateCard() {
  const update = useLauncherUpdate()
  const state = update.state
  const [horizon, setHorizon] = useState<HorizonStatus | null>(null)
  const [horizonError, setHorizonError] = useState<string | null>(null)
  const [horizonRetry, setHorizonRetry] = useState(0)

  useEffect(() => {
    if (!isDesktop) return
    let live = true
    setHorizon(null)
    setHorizonError(null)
    void api.horizonStatus().then(next => { if (live) setHorizon(next) })
      .catch(error => { if (live) setHorizonError(errorMessage(error)) })
    return () => { live = false }
  }, [state?.version, state?.checkedAt, horizonRetry])

  const error = update.failure
  const horizonFailed = horizonError !== null
  const canDownload = Boolean(state?.version) && (state?.status === 'available' || state?.status === 'error')
  const horizonText = horizonFailed ? 'не удалось получить' : horizon
    ? horizon.installed
      ? (horizon.installedVersion || 'неизвестно') + ' → ' + horizon.version + (horizon.updateAvailable ? ' · доступно обновление' : ' · актуально')
      : 'не установлен → ' + horizon.version
    : isDesktop ? 'проверяем…' : 'доступно в настольном приложении'

  return <section className="settings-card panel update-card" aria-label="Обновления">
    <h2><span className="settings-title-icon"><Download size={18} /></span>Обновления</h2>
    {error !== null && <div className="update-card-error" role="alert"><AlertCircle size={15} />
      <span><strong>{errorTitle(update.errorOperation)}</strong>: {error}</span></div>}
    {state?.status === 'disabled' && <p className="settings-hint">{state.manifestUrl
      ? state.error || 'Обновления не настроены.'
      : 'Обновления не настроены. Укажите VITE_UPDATE_URL при сборке.'}</p>}
    {state?.status === 'unsupported' && <p className="settings-hint">Автообновление сейчас доступно только в установленной версии для Windows.</p>}
    <div className="update-card-grid">
      <div><span>Лаунчер</span><strong>{state?.currentVersion || '—'}</strong></div>
      <div><span>Канал</span><strong>{state?.channel || 'stable'}</strong></div>
      <div><span>Последняя проверка</span><strong>{formatDate(state?.checkedAt || null)}</strong></div>
      <div><span>Движок Horizon</span><strong role={horizonFailed ? 'alert' : undefined} title={horizonError || undefined}>{horizonText}</strong>
        {horizonFailed && <button type="button" className="button quiet" onClick={() => setHorizonRetry(value => value + 1)}>
          <RefreshCw size={15} />Повторить</button>}</div>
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
