import { useCallback, useEffect, useId, useState } from 'react'
import { AlertCircle, Search } from 'lucide-react'
import { api, errorMessage, loaderName } from '../client'
import type { Loader, RuntimeChoice } from '../types'
import { CustomSelect } from './CustomSelect'
import './instances.css'

function useVersionList<T>(load: (() => Promise<T[]>) | null) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ load: typeof load; attempt: number; rows: T[]; error?: string }>()
  useEffect(() => {
    if (!load) return
    let current = true
    void load().then(rows => {
      if (current) setResult({ load, attempt, rows })
    }).catch(cause => {
      if (current) setResult({ load, attempt, rows: [], error: errorMessage(cause) })
    })
    return () => { current = false }
  }, [load, attempt])
  const current = result?.load === load && result.attempt === attempt ? result : undefined
  return { rows: current?.rows ?? [], error: current?.error, loading: !!load && !current, retry: () => setAttempt(n => n + 1) }
}

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="settings-feedback error" role="alert"><AlertCircle size={15} />
    <div>{message}<button type="button" className="settings-link" onClick={retry}>Повторить</button></div></div>
}

export function RuntimePicker({ initial, defaultLoader = 'vanilla', onChange }: {
  initial?: RuntimeChoice; defaultLoader?: Loader; onChange?: (choice: RuntimeChoice | null) => void
}) {
  const field = useId()
  const [group, setGroup] = useState(initial ? 'all' : 'release')
  const [query, setQuery] = useState('')
  const [wantedVersion, setWantedVersion] = useState(initial?.mcVersion || '')
  const [loader, setLoader] = useState<Loader>(initial?.loader ?? defaultLoader)
  const [wantedBuild, setWantedBuild] = useState(initial?.loaderVersion || '')
  const loadVersions = useCallback(() => api.listVersions(), [])
  const versions = useVersionList(loadVersions)
  const term = query.trim().toLowerCase()
  const visible = versions.rows.filter(row => (group === 'all' || row.type === group ||
    (group === 'old' && (row.type === 'old_beta' || row.type === 'old_alpha'))) && row.id.toLowerCase().includes(term)).map(row => row.id)
  // Keep existing instances editable when a service is offline or has retired a build.
  if (initial && group === 'all' && initial.mcVersion.toLowerCase().includes(term) && !visible.includes(initial.mcVersion)) {
    visible.unshift(initial.mcVersion)
  }
  const mcVersion = visible.includes(wantedVersion) ? wantedVersion : visible.find(id => id.toLowerCase() === term) || visible[0] || ''
  const loadBuilds = useCallback(() => api.listLoaderVersions(loader, mcVersion), [loader, mcVersion])
  const builds = useVersionList(mcVersion && loader !== 'vanilla' ? loadBuilds : null)
  const originalBuild = initial?.mcVersion === mcVersion && initial.loader === loader ? initial.loaderVersion : ''
  const options = originalBuild && !builds.rows.includes(originalBuild) ? [originalBuild, ...builds.rows] : builds.rows
  const loaderVersion = loader === 'vanilla' ? '' : options.includes(wantedBuild) ? wantedBuild : options[0] || ''
  useEffect(() => {
    onChange?.(mcVersion && (loader === 'vanilla' || loaderVersion) ? { mcVersion, loader, loaderVersion } : null)
  }, [mcVersion, loader, loaderVersion, onChange])

  return <div className="runtime-picker">
    <div className="settings-group">
      <label htmlFor={field + '-mc'}>Версия Minecraft</label>
      <div className="runtime-filters">
        <label className="runtime-search"><Search size={15} /><input type="search" aria-label="Поиск по номеру версии"
          placeholder="Поиск по номеру" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <CustomSelect className="settings-control" aria-label="Тип версии Minecraft" value={group} onChange={setGroup}
          options={[{ value: 'all', label: 'Все версии' }, { value: 'release', label: 'Релизы' },
            { value: 'snapshot', label: 'Снапшоты' }, { value: 'old', label: 'Старые версии' }]} />
      </div>
      <CustomSelect className="settings-control" id={field + '-mc'} value={mcVersion} disabled={!visible.length} onChange={setWantedVersion}
        placeholder={versions.loading ? 'Получаем манифест Mojang…' : versions.error ? 'Список версий недоступен' : 'Версии не найдены'}
        options={visible.map(id => ({ value: id, label: id }))} />
      {versions.error && <LoadError message={versions.error} retry={versions.retry} />}
    </div>
    <div className="settings-group">
      <span className="settings-label" id={field + '-loader'}>Загрузчик</span>
      <CustomSelect className="settings-control" aria-labelledby={field + '-loader'} value={loader} onChange={value => setLoader(value as Loader)}
        options={(['vanilla', 'fabric', 'forge'] as const).map(value => ({ value, label: loaderName(value) }))} />
    </div>
    {loader !== 'vanilla' && <div className="settings-group">
      <label htmlFor={field + '-build'}>Версия {loaderName(loader)}</label>
      <CustomSelect className="settings-control" id={field + '-build'} disabled={!options.length} value={loaderVersion} onChange={setWantedBuild}
        placeholder={builds.loading ? 'Получаем список…' : !mcVersion ? 'Выберите версию Minecraft' :
          builds.error ? 'Список загрузчиков недоступен' : 'Нет совместимых версий'}
        options={options.map(id => ({ value: id, label: id }))} />
      {builds.error && <LoadError message={builds.error} retry={builds.retry} />}
    </div>}
  </div>
}
