import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, BookOpen, Check, ChevronDown, Coffee, Download, FolderOpen, Link2, Monitor, Search, SlidersHorizontal } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { Progress, Settings, SystemInfo } from '../types'
import './settings.css'
import { RuntimePicker } from './RuntimePicker'
import { CustomSelect } from './CustomSelect'
import { LauncherUpdateCard } from './LauncherUpdate'

interface Props {
  settings: Settings
  system: SystemInfo
  onSaved: (value: Settings) => void
  notify: (message: string) => void
  progress: Progress | null
}

const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const keys = ['ramGb', 'width', 'height', 'installDir', 'javaPath', 'jvmArgs', 'catalogUrl'] as const
const tap = { scale: 0.97 }

function VersionBrowser() {
  const [open, setOpen] = useState(false)

  return <section className="panel settings-directory">
    <motion.button type="button" className="settings-disclosure" aria-expanded={open} aria-controls="game-versions"
      whileTap={{ scale: 0.995 }} onClick={() => setOpen(!open)}>
      <span className="settings-title-icon"><BookOpen size={17} /></span>
      <span>Справочник версий</span>
      <motion.span className="settings-chevron" animate={{ rotate: open ? 180 : 0 }}><ChevronDown size={18} /></motion.span>
    </motion.button>
    <AnimatePresence initial={false}>
      {open && <motion.div id="game-versions" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
        exit={{ height: 0, opacity: 0 }} className="settings-collapse">
        <div className="settings-version-body">
          <RuntimePicker defaultLoader="fabric" />
        </div>
      </motion.div>}
    </AnimatePresence>
  </section>
}

export function SettingsPage({ settings, system, onSaved, notify, progress }: Props) {
  const [draft, setDraft] = useState(settings)
  const [pending, setPending] = useState<'save' | 'folder' | 'file' | 'find' | 'download' | null>(null)
  const [error, setError] = useState('')
  const [major, setMajor] = useState<17 | 21>(21)
  const [javaInfo, setJavaInfo] = useState<{ message: string; path?: string; error?: boolean } | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const dirtyKeys = keys.filter(key => draft[key] !== settings[key])
  const newPaths = draft.installDir !== settings.installDir || draft.javaPath !== settings.javaPath
  const javaProgress = pending === 'download' && !progress?.packId && progress?.phase === 'java' ? progress : null
  const busy = !!pending

  useEffect(() => { setDraft(settings) }, [settings])

  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft(previous => ({ ...previous, [key]: value }))
    setError('')
    if (key === 'javaPath' || key === 'installDir') setJavaInfo(null)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!dirtyKeys.length || pending) return
    setPending('save')
    setError('')
    try {
      const patch = Object.fromEntries(dirtyKeys.map(key => [key, draft[key]]))
      const saved = await api.saveSettings(patch)
      setDraft(saved)
      onSaved(saved)
      notify('Настройки сохранены')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setPending(null) }
  }

  async function choose(file: boolean) {
    if (busy) return
    setError('')
    if (!isDesktop) { setError('Файлы и папки можно выбрать в настольном лаунчере.'); return }
    setPending(file ? 'file' : 'folder')
    try {
      const selected = await (file ? api.chooseJava() : api.chooseDirectory())
      if (selected) change(file ? 'javaPath' : 'installDir', selected)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setPending(null) }
  }

  async function javaAction(install: boolean) {
    if (busy || newPaths) return
    setJavaInfo(null)
    if (!isDesktop) { setJavaInfo({ message: 'Управление Java доступно в настольном лаунчере.', error: true }); return }
    setPending(install ? 'download' : 'find')
    try {
      const file = await (install ? api.installJava(major) : api.findJava(major))
      setJavaInfo(file
        ? { message: install ? 'Java ' + major + ' готова к запуску' : 'Java ' + major + ' найдена', path: file }
        : { message: 'Java ' + major + ' не найдена. Выберите файл Java или скачайте Temurin.' })
    } catch (cause) { setJavaInfo({ message: errorMessage(cause), error: true }) }
    finally { setPending(null) }
  }

  return <section className="settings-page" aria-label="Настройки">
    <header className="page-intro settings-heading">
      <div><h1>Настройки</h1><p>Память, Java и параметры запуска Minecraft.</p></div>
      <motion.button form="launcher-settings" type="submit" className="button primary" disabled={busy || !dirtyKeys.length} whileTap={tap}>
        <Check size={17} />{pending === 'save' ? 'Сохранение…' : 'Сохранить'}
      </motion.button>
    </header>
    {error && <div className="settings-feedback error" role="alert"><AlertCircle size={16} />{error}</div>}
    <form id="launcher-settings" onSubmit={save}>
      <fieldset className="settings-grid" disabled={pending === 'save'}>
        <legend className="settings-sr">Настройки игры и лаунчера</legend>
        <section className="settings-card panel">
          <h2><span className="settings-title-icon"><Monitor size={18} /></span>Параметры игры</h2>
          <div className="settings-group">
            <div className="settings-label-row">
              <label htmlFor="settings-ram">Оперативная память</label>
              <output htmlFor="settings-ram">{draft.ramGb} <span>ГБ</span></output>
            </div>
            <input className="settings-range" id="settings-ram" type="range" min={2} max={32} step={1}
              value={draft.ramGb} aria-valuetext={draft.ramGb + ' ГБ'} aria-describedby="ram-capacity"
              style={{ '--range-progress': (100 * (draft.ramGb - 2) / 30) + '%' } as CSSProperties}
              onChange={e => change('ramGb', Number(e.target.value))} />
            <div className="settings-range-labels"><span>2 ГБ</span><span>32 ГБ</span></div>
            <p className="settings-hint" id="ram-capacity">{system.totalRamGb > 0
              ? 'Установлено на компьютере ' + format.format(system.totalRamGb) + ' ГБ'
              : 'Объём памяти компьютера определяется в настольном лаунчере.'}</p>
          </div>
          <div className="settings-group settings-rule">
            <h3>Разрешение окна</h3>
            <div className="settings-resolution">
              <label>Ширина<input className="settings-control" type="number" inputMode="numeric" required min={320} max={16384}
                value={draft.width || ''} onChange={e => change('width', Number(e.target.value))} /></label>
              <span aria-hidden="true">×</span>
              <label>Высота<input className="settings-control" type="number" inputMode="numeric" required min={240} max={16384}
                value={draft.height || ''} onChange={e => change('height', Number(e.target.value))} /></label>
            </div>
          </div>
          <div className="settings-group settings-rule">
            <label htmlFor="settings-folder">Папка установки</label>
            <div className="settings-input-action">
              <input className="settings-control" id="settings-folder" value={draft.installDir} required={isDesktop}
                spellCheck={false} placeholder="Путь к библиотеке" disabled={busy}
                onChange={e => change('installDir', e.target.value)} />
              <motion.button type="button" className="icon-button" aria-label="Выбрать папку установки" title="Выбрать папку"
                disabled={busy} whileTap={tap} onClick={() => void choose(false)}><FolderOpen size={17} /></motion.button>
            </div>
          </div>
        </section>
        <section className="settings-card panel">
          <h2><span className="settings-title-icon"><Coffee size={18} /></span>Среда Java</h2>
          <div className="settings-group">
            <div className="settings-label-row"><label htmlFor="settings-java">Исполняемый файл</label>
              {!!draft.javaPath && <button type="button" className="settings-link" disabled={busy} onClick={() => change('javaPath', '')}>Сбросить путь</button>}</div>
            <div className="settings-input-action">
              <input className="settings-control" id="settings-java" value={draft.javaPath} placeholder="Автоопределение"
                spellCheck={false} disabled={busy} onChange={e => change('javaPath', e.target.value)} />
              <motion.button type="button" className="icon-button" aria-label="Выбрать исполняемый файл Java" title="Выбрать файл Java"
                disabled={busy} whileTap={tap} onClick={() => void choose(true)}><FolderOpen size={17} /></motion.button>
            </div>
            <p className="settings-hint">Оставьте поле пустым, чтобы лаунчер подобрал Java для каждой сборки.</p>
          </div>
          <div className="settings-group settings-rule">
            <div className="settings-label-row"><span className="settings-label">Установка Temurin</span>
              <CustomSelect aria-label="Версия Java" value={String(major)} disabled={busy}
                onChange={value => { setMajor(Number(value) as 17 | 21); setJavaInfo(null) }}
                options={[{ value: '17', label: 'Java 17' }, { value: '21', label: 'Java 21' }]} /></div>
            <div className="settings-actions">
              <motion.button className="button quiet" type="button" disabled={busy || newPaths} whileTap={tap}
                onClick={() => void javaAction(false)}><Search size={15} />{pending === 'find' ? 'Ищем…' : 'Найти'}</motion.button>
              <motion.button className="button quiet" type="button" disabled={busy || newPaths} whileTap={tap}
                onClick={() => void javaAction(true)}><Download size={15} />{pending === 'download' || javaProgress ? 'Загрузка…' : 'Скачать'}</motion.button>
            </div>
            {newPaths && <p className="settings-hint">Сохраните изменённые пути для проверки и установки Java.</p>}
            {javaProgress && <div className="settings-java-progress" role="status">
              <div><span>{javaProgress.message}</span><b>{Math.round(javaProgress.percent)}%</b></div>
              <div className="settings-track"><motion.i animate={{ width: Math.min(100, Math.max(0, javaProgress.percent)) + '%' }} /></div>
              {Number(javaProgress.speedMbps) > 0 && <small>{format.format(javaProgress.speedMbps!)} МБ/с</small>}
            </div>}
            {javaInfo && <div className={'settings-feedback' + (javaInfo.error ? ' error' : '')} role={javaInfo.error ? 'alert' : 'status'}>
              {javaInfo.error ? <AlertCircle size={15} /> : javaInfo.path ? <Check size={15} /> : <Search size={15} />}
              <div>{javaInfo.message}{javaInfo.path && <code>{javaInfo.path}</code>}</div>
            </div>}
          </div>
          <div className="settings-rule">
            <button className="settings-detail-toggle" type="button" aria-expanded={advanced} aria-controls="jvm-options"
              onClick={() => setAdvanced(!advanced)}><SlidersHorizontal size={15} />Аргументы JVM
              <motion.span animate={{ rotate: advanced ? 180 : 0 }}><ChevronDown size={15} /></motion.span></button>
            <AnimatePresence initial={false}>
              {advanced && <motion.div id="jvm-options" className="settings-collapse" initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
                <textarea className="settings-control settings-mono" aria-label="Аргументы JVM" value={draft.jvmArgs}
                  maxLength={8192} rows={2} placeholder="-XX:+UseG1GC" spellCheck={false} onChange={e => change('jvmArgs', e.target.value)} />
              </motion.div>}
            </AnimatePresence>
          </div>
        </section>
        <section className="settings-card settings-connections panel">
          <h2><span className="settings-title-icon"><Link2 size={18} /></span>Подключения</h2>
          <div className="settings-connection-grid">
            <div className="settings-group">
              <label htmlFor="settings-catalog">Каталог сборок</label>
              <input id="settings-catalog" className="settings-control" type="url" value={draft.catalogUrl}
                placeholder="https://example.com/modpacks.json" maxLength={4096} spellCheck={false} onChange={e => change('catalogUrl', e.target.value)} />
              <p className="settings-hint">Пустое поле включает встроенный каталог.</p>
            </div>
          </div>
        </section>
      </fieldset>
    </form>
    <LauncherUpdateCard />
    <VersionBrowser />
  </section>
}
