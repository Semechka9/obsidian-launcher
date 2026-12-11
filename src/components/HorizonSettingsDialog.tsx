import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { AlertCircle, Check, Cpu, FolderOpen, Layers3, LoaderCircle, Monitor, RefreshCw, RotateCcw, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import { api, errorMessage } from '../client'
import type { HorizonSettingsPatch, HorizonSettingsState, HorizonSettingsValues } from '../types'
import './horizon-settings.css'

type Props = {
  refreshKey: string
  busy: boolean
  running: boolean
  onClose: () => void
  notify: (message: string, error?: boolean) => void
}
type Key = keyof HorizonSettingsValues
type NumberKey = { [K in Key]: HorizonSettingsValues[K] extends number ? K : never }[Key]
type BooleanKey = { [K in Key]: HorizonSettingsValues[K] extends boolean ? K : never }[Key]
type StringKey = { [K in Key]: HorizonSettingsValues[K] extends string ? K : never }[Key]
type Errors = Partial<Record<Key, string>>

const sections = [
  { id: 'distance', title: 'Прорисовка', Icon: Layers3 },
  { id: 'quality', title: 'Качество', Icon: Monitor },
  { id: 'performance', title: 'Производительность', Icon: Cpu },
  { id: 'extras', title: 'Дополнительно', Icon: Sparkles },
  { id: 'files', title: 'Файлы', Icon: FolderOpen },
] as const
const displayKeys = new Set<Key>(['maxFps', 'enableVsync', 'guiScale', 'fullscreen'])
const restartKeys = new Set<Key>(['graphicsApi', 'workers', 'resolutionScale'])
const safeValues: HorizonSettingsPatch = {
  renderDistance: 12, simulationDistance: 12, lodDistance: 0, farDetail: 'full',
  resolutionScale: 100, enableVsync: true, preset: 'custom',
}
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const maxLod = 4194304

function bytes(size: number) {
  return size < 1024 ? format.format(size) + ' Б' : format.format(size / 1024) + ' КБ'
}

export function HorizonSettingsDialog({ refreshKey, busy, running, onClose, notify }: Props) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  const mounted = useRef(false)
  const operation = useRef(false)
  const [state, setState] = useState<HorizonSettingsState | null>(null)
  const [draft, setDraft] = useState<HorizonSettingsValues | null>(null)
  const [raw, setRaw] = useState<Partial<Record<NumberKey, string>>>({})
  const [errors, setErrors] = useState<Errors>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [pending, setPending] = useState<'save' | 'folder' | null>(null)
  const [retry, setRetry] = useState(0)
  const [presetOnly, setPresetOnly] = useState(false)
  const [resetPending, setResetPending] = useState(false)
  close.current = onClose

  useEffect(() => {
    mounted.current = true
    const previous = document.activeElement as HTMLElement | null
    const selector = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]'
    const focusables = () => Array.from(panel.current?.querySelectorAll<HTMLElement>(selector) || [])
      .filter(element => !element.closest('fieldset:disabled') && element.getClientRects().length)
    const frame = requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[data-initial-focus]') || focusables()[0] || panel.current)?.focus())
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        if (!operation.current) close.current()
        return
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
    setLoadError('')
    setActionError('')
    setState(null)
    setDraft(null)
    setRaw({})
    setErrors({})
    setPresetOnly(false)
    setResetPending(false)
    void api.horizonSettings().then(next => {
      if (live) { setState(next); setDraft(next.values) }
    }).catch(error => { if (live) setLoadError(errorMessage(error)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [refreshKey, retry])

  const locked = busy || running || loading || !!pending || !state?.ready
  const dirtyKeys = draft && state ? (Object.keys(draft) as Key[]).filter(key => !Object.is(draft[key], state.values[key])) : []
  const hasErrors = Object.values(errors).some(Boolean)
  const hasChanges = dirtyKeys.length > 0 || resetPending

  function change<K extends Key>(key: K, value: HorizonSettingsValues[K]) {
    if (locked) return
    setDraft(previous => previous ? { ...previous, [key]: value, ...(!displayKeys.has(key) || presetOnly ? { preset: 'custom' as const } : {}) } : previous)
    setPresetOnly(false)
    setActionError('')
    setErrors(previous => ({ ...previous, [key]: undefined }))
  }

  function changeNumber(key: NumberKey, value: string, min: number, max: number, step = 1) {
    setRaw(previous => ({ ...previous, [key]: value }))
    const number = value.trim() === '' ? NaN : Number(value)
    let error = !Number.isFinite(number) ? 'Введи конечное число.'
      : step === 1 && !Number.isInteger(number) ? 'Нужно целое число.'
        : number < min || number > max ? `Допустимо от ${format.format(min)} до ${format.format(max)}.` : ''
    if (key === 'lodDistance' && Number.isFinite(number) && number !== 0 && number < 64) error = 'Допустимо 0 (выключен) или от 64 до 4 194 304.'
    change(key, number as HorizonSettingsValues[typeof key])
    setErrors(previous => ({ ...previous, [key]: error || undefined }))
  }

  function choosePreset(preset: HorizonSettingsValues['preset']) {
    if (locked || !state) return
    setDraft({ ...state.values, preset })
    setRaw({})
    setErrors({})
    setActionError('')
    setPresetOnly(true)
    setResetPending(false)
  }

  function resetSafe() {
    if (locked || !draft) return
    setDraft({ ...draft, ...safeValues })
    setRaw(previous => {
      const next = { ...previous }
      for (const key of ['renderDistance', 'simulationDistance', 'lodDistance', 'resolutionScale'] as NumberKey[]) delete next[key]
      return next
    })
    setErrors(previous => ({ ...previous, renderDistance: undefined, simulationDistance: undefined, lodDistance: undefined, resolutionScale: undefined }))
    setPresetOnly(false)
    setResetPending(true)
    setActionError('')
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (locked || operation.current || !draft || !state || !hasChanges || hasErrors) return
    operation.current = true
    setPending('save')
    setActionError('')
    const resetPatch = resetPending ? Object.fromEntries((Object.keys(safeValues) as Key[]).map(key => [key, draft[key]])) : {}
    const patch: HorizonSettingsPatch = presetOnly ? { preset: draft.preset }
      : { ...resetPatch, ...Object.fromEntries(dirtyKeys.map(key => [key, draft[key]])) }
    try {
      const result = await api.saveHorizonSettings(patch)
      if (!mounted.current) return
      setDraft(result.values)
      setState(previous => previous ? { ...previous, values: result.values } : previous)
      setRaw({})
      setErrors({})
      setResetPending(false)
      setPresetOnly(false)
      notify(result.changed ? 'Графика Horizon сохранена. Настройки применятся при следующем запуске.' : 'Графика Horizon уже сохранена.')
      try {
        const next = await api.horizonSettings()
        if (mounted.current) { setState(next); setDraft(next.values) }
      } catch { /* The save succeeded; a later metadata read must not turn it into a failure. */ }
    } catch (error) {
      if (mounted.current) {
        const message = errorMessage(error)
        setActionError(message)
        const key = (Object.keys(draft) as Key[]).find(field => message.includes(field + ':'))
        if (key) setErrors(previous => ({ ...previous, [key]: message }))
      }
    } finally {
      operation.current = false
      if (mounted.current) setPending(null)
    }
  }

  async function openFolder() {
    if (pending || operation.current || loading || !state) return
    operation.current = true
    setPending('folder')
    setActionError('')
    try { await api.openHorizonGameFolder() }
    catch (error) { if (mounted.current) setActionError(errorMessage(error)) }
    finally { operation.current = false; if (mounted.current) setPending(null) }
  }

  function field(key: Key, label: string, control: ReactNode, hint?: string) {
    return <div className={'horizon-settings-field' + (errors[key] ? ' has-error' : '')} key={key}>
      <label htmlFor={id + '-' + key}>{label}</label>
      {control}
      {restartKeys.has(key) && <small className="horizon-settings-restart">Применится после перезапуска</small>}
      {hint && <small id={id + '-' + key + '-hint'}>{hint}</small>}
      {errors[key] && <small className="horizon-settings-field-error" id={id + '-' + key + '-error'} role="alert">{errors[key]}</small>}
    </div>
  }

  function numberField(key: NumberKey, label: string, min: number, max: number, step = 1, hint?: string) {
    if (!draft) return null
    return field(key, label, <input id={id + '-' + key} type="number" inputMode={step === 1 ? 'numeric' : 'decimal'}
      min={min} max={max} step={step} required value={raw[key] ?? draft[key]}
      aria-invalid={!!errors[key]} aria-describedby={errors[key] ? id + '-' + key + '-error' : hint ? id + '-' + key + '-hint' : undefined}
      onChange={event => changeNumber(key, event.target.value, min, max, step)} />, hint)
  }

  function selectField<K extends StringKey>(key: K, label: string, options: readonly (readonly [HorizonSettingsValues[K], string])[], hint?: string) {
    if (!draft) return null
    return field(key, label, <select id={id + '-' + key} value={draft[key]}
      onChange={event => change(key, event.target.value as HorizonSettingsValues[K])}>
      {options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
    </select>, hint)
  }

  function toggle(key: BooleanKey, label: string, hint?: string) {
    if (!draft) return null
    return <label key={key} className="horizon-settings-toggle" htmlFor={id + '-' + key}>
      <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
      <input id={id + '-' + key} type="checkbox" role="switch" checked={draft[key]} onChange={event => change(key, event.target.checked)} />
    </label>
  }

  function section(title: string, sectionId: typeof sections[number]['id'], content: ReactNode, description?: string) {
    const Icon = sections.find(item => item.id === sectionId)!.Icon
    return <section className="horizon-settings-section" id={id + '-' + sectionId} aria-labelledby={id + '-' + sectionId + '-title'}>
      <h2 id={id + '-' + sectionId + '-title'}><Icon size={19} />{title}</h2>
      {description && <p className="horizon-settings-section-description">{description}</p>}
      {content}
    </section>
  }

  const lod = draft?.lodDistance ?? 0
  const lodOn = lod !== 0
  const validLod = Number.isFinite(lod) && Number.isInteger(lod) && lod >= 64 && lod <= maxLod
  const sliderValue = validLod ? (Math.log2(lod) - 6) / 16 * 1000 : 0

  return createPortal(<motion.div className="horizon-settings-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: .15 }}>
    <div className="horizon-settings-dialog" ref={panel} role="dialog" aria-modal="true" aria-labelledby={id + '-title'} tabIndex={-1}>
      <header className="horizon-settings-header">
        <span className="horizon-settings-emblem"><SlidersHorizontal size={25} /></span>
        <div><p>Horizon{state?.build ? ' ' + state.build : ''}{state?.minecraft ? ' · Minecraft ' + state.minecraft : ''}</p><h1 id={id + '-title'}>Графика Horizon</h1></div>
        <button type="button" className="icon-button" disabled={!!pending} data-initial-focus aria-label="Закрыть настройки графики" onClick={onClose}><X size={21} /></button>
      </header>
      <nav className="horizon-settings-nav" aria-label="Разделы графики">
        {sections.map(({ id: sectionId, title, Icon }) => <button key={sectionId} type="button" onClick={() => document.getElementById(id + '-' + sectionId)?.scrollIntoView({ block: 'start' })}>
          <Icon size={15} />{title}
        </button>)}
      </nav>
      <form className="horizon-settings-form" onSubmit={save} noValidate>
        <div className="horizon-settings-scroll">
          {running && <div className="horizon-settings-banner warning" role="alert"><AlertCircle size={19} /><p>Закрой Horizon перед сохранением, иначе игра перезапишет файлы при выходе</p></div>}
          {loading ? <div className="horizon-settings-empty" role="status"><LoaderCircle className="horizon-settings-spin" size={29} /><p>Читаем настройки Horizon…</p></div>
            : loadError ? <div className="horizon-settings-empty" role="alert"><AlertCircle size={29} /><h2>Не удалось прочитать настройки</h2><p>{loadError}</p><button type="button" className="button quiet" onClick={() => setRetry(value => value + 1)}><RefreshCw size={15} />Повторить</button></div>
              : state && draft && <>
                {!state.ready && <div className="horizon-settings-banner warning" role="status"><AlertCircle size={19} /><p>{state.installed
                  ? 'Один раз запусти Horizon и закрой его: игра создаст options.txt. Затем обнови настройки.'
                  : 'Установи Horizon и один раз запусти его, затем закрой игру: появится options.txt.'}</p>
                  <button type="button" className="button quiet" disabled={!!pending} onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} />Обновить</button></div>}
                <fieldset className="horizon-settings-fields" disabled={locked}>
                  <legend className="horizon-settings-sr">Настройки графики Horizon</legend>
                  {section('Прорисовка', 'distance', <>
                    <p className="horizon-settings-explanation">Полная детализация: 2–32 чанка. Это единственная полноценная прорисовка.</p>
                    <div className="horizon-settings-grid">
                      {field('renderDistance', 'Полная детализация', <div className="horizon-settings-range-row">
                        <input id={id + '-renderDistance'} type="range" min={2} max={32} step={1} value={draft.renderDistance}
                          aria-valuetext={draft.renderDistance + ' чанков'} onChange={event => change('renderDistance', Number(event.target.value))} />
                        <output htmlFor={id + '-renderDistance'}>{draft.renderDistance} <span>чанков</span></output>
                      </div>)}
                      {numberField('simulationDistance', 'Дальность симуляции, чанки', 2, 32)}
                    </div>
                    <div className="horizon-settings-lod">
                      <label className="horizon-settings-toggle" htmlFor={id + '-lod-toggle'}><span><strong>Дальний LOD</strong><small>{lodOn ? 'Включён' : 'Выключен'}</small></span>
                        <input id={id + '-lod-toggle'} type="checkbox" role="switch" checked={lodOn} onChange={event => {
                          setRaw(previous => ({ ...previous, lodDistance: undefined }))
                          change('lodDistance', event.target.checked ? 256 : 0)
                        }} /></label>
                      <p className="horizon-settings-explanation">Дальний LOD: 64–4 194 304 чанка. Дальние чанки грубее, не симулируются и не заменяют полную детализацию.</p>
                      <div className="horizon-settings-grid">
                        <div className="horizon-settings-field">
                          <label htmlFor={id + '-lod-slider'}>Дальность LOD · логарифмическая шкала</label>
                          <input id={id + '-lod-slider'} type="range" min={0} max={1000} step={1} disabled={!lodOn || locked} value={sliderValue}
                            aria-valuetext={validLod ? format.format(lod) + ' чанков' : 'LOD выключен'} onChange={event => {
                              setRaw(previous => ({ ...previous, lodDistance: undefined }))
                              change('lodDistance', Math.round(2 ** (6 + Number(event.target.value) / 1000 * 16)))
                            }} />
                          <div className="horizon-settings-scale"><span>64</span><span>4 194 304</span></div>
                        </div>
                        {numberField('lodDistance', 'Дальность LOD, чанки', 0, maxLod, 1, '0 — выключен. Рекомендуем начать с 256–1024.')}
                        {selectField('farDetail', 'Детализация дальних клеток', [['full', 'Full — полная'], ['reduced', 'Reduced — упрощённая']], 'Reduced примерно в 4 раза дешевле по дальним квадам, но меняет картинку.')}
                      </div>
                      {lod > 65536 && <div className="horizon-settings-banner warning" role="alert"><AlertCircle size={18} /><p>На 2 ГБ VRAM начнутся лаги/вылеты. Начни с 256–1024</p></div>}
                    </div>
                  </>)}
                  {section('Качество', 'quality', <>
                    <div className="horizon-settings-grid">
                      {field('preset', 'Пресет Horizon', <select id={id + '-preset'} value={draft.preset} onChange={event => choosePreset(event.target.value as HorizonSettingsValues['preset'])}>
                        <option value="full_performance">Full Performance</option><option value="performance">Performance</option><option value="balanced">Balanced</option>
                        <option value="quality">Quality</option><option value="ultra">Ultra</option><option value="custom">Custom</option>
                      </select>, 'Выбор пресета заменяет несохранённые правки. Сохраняется только имя; игра применит таблицу сама при запуске.')}
                      {selectField('graphicsPreset', 'Базовое качество Minecraft', [['fast', 'Быстро'], ['fancy', 'Красиво'], ['fabulous', 'Великолепно']])}
                      {numberField('resolutionScale', 'Масштаб рендеринга, %', 50, 100)}
                      {numberField('maxFps', 'Максимум FPS', 10, 260)}
                      {numberField('guiScale', 'Масштаб интерфейса', 0, 4, 1, '0 — автоматически.')}
                      {numberField('gamma', 'Яркость', 0, 1, .05)}
                      {field('particles', 'Частицы', <select id={id + '-particles'} value={draft.particles} onChange={event => change('particles', Number(event.target.value))}>
                        <option value={0}>Все</option><option value={1}>Меньше</option><option value={2}>Минимум</option>
                      </select>)}
                      {selectField('renderClouds', 'Облака', [['true', 'Красивые'], ['fast', 'Быстрые'], ['false', 'Выключены']])}
                      {numberField('entityDistanceScaling', 'Дальность сущностей, множитель', .5, 1.5, .05)}
                      {numberField('biomeBlendRadius', 'Смешивание биомов', 0, 7)}
                      {numberField('mipmapLevels', 'Уровни mipmap', 0, 4)}
                    </div>
                    <div className="horizon-settings-toggle-grid">
                      {toggle('enableVsync', 'VSync')}{toggle('fullscreen', 'Полный экран')}{toggle('entityShadows', 'Тени сущностей')}
                      {toggle('cutoutLeaves', 'Вырезная листва')}{toggle('improvedTransparency', 'Улучшенная прозрачность')}{toggle('ao', 'Плавное освещение')}
                    </div>
                    {presetOnly && draft.preset !== 'custom' && <p className="horizon-settings-preset-note" role="status">Выбран {draft.preset}. Остальные поля показывают значения из файлов до применения пресета игрой. Ручная правка переключит режим на Custom.</p>}
                  </>)}
                  {section('Производительность', 'performance', <>
                    <div className="horizon-settings-grid">
                      {selectField('graphicsApi', 'Графический API', [['auto', 'Автоматически'], ['vulkan', 'Vulkan'], ['dx12', 'DirectX 12'], ['opengl', 'OpenGL']])}
                      {selectField('presentMode', 'Режим показа кадров', [['auto', 'Автоматически'], ['fifo', 'FIFO'], ['mailbox', 'Mailbox'], ['immediate', 'Immediate']])}
                      {selectField('framePacing', 'Планирование кадров', [['efficient', 'Efficient — экономное'], ['precise', 'Precise — точное']])}
                      {numberField('workers', 'Рабочие потоки', 0, 64, 1, '0 — автоматически.')}
                      {selectField('overlay', 'Оверлей', [['off', 'Выключен'], ['fps', 'FPS'], ['graph', 'График']])}
                      {field('weatherRadius', 'Радиус погоды', <select id={id + '-weatherRadius'} value={draft.weatherRadius} onChange={event => change('weatherRadius', Number(event.target.value) as HorizonSettingsValues['weatherRadius'])}>
                        <option value={3}>3</option><option value={5}>5</option><option value={10}>10</option>
                      </select>)}
                    </div>
                    <div className="horizon-settings-toggle-grid">
                      {toggle('caveCulling', 'Отсечение пещер')}{toggle('entityCulling', 'Отсечение сущностей')}{toggle('sky', 'Небо')}
                      {toggle('fog', 'Туман')}{toggle('weather', 'Погода')}{toggle('animatedTextures', 'Анимированные текстуры')}{toggle('batteryMode', 'Экономия батареи')}
                    </div>
                  </>)}
                  {section('Дополнительно', 'extras', <div className="horizon-settings-toggle-grid">
                    {toggle('fullbright', 'Fullbright', 'Полная яркость мира.')}{toggle('dynamicLights', 'Динамическое освещение')}{toggle('hdr', 'HDR')}{toggle('fxaa', 'FXAA')}
                  </div>)}
                </fieldset>
                {section('Файлы', 'files', <>
                  <div className="horizon-settings-files">
                    {(['options', 'graphics', 'extras'] as const).map(key => <div key={key}><div><strong>{key === 'options' ? 'options.txt' : key === 'graphics' ? 'horizon-graphics.txt' : 'horizon-extras.txt'}</strong><span>{state.files[key].exists ? bytes(state.files[key].sizeBytes) : 'Ещё не создан'}</span></div><code>{state.files[key].path}</code></div>)}
                  </div>
                  <div className="horizon-settings-file-actions">
                    <button type="button" className="button quiet" disabled={loading || !!pending} onClick={() => void openFolder()}><FolderOpen size={15} />{pending === 'folder' ? 'Открываем…' : 'Открыть папку game'}</button>
                    <button type="button" className="button quiet" disabled={locked} onClick={resetSafe}><RotateCcw size={15} />Сбросить к безопасным</button>
                  </div>
                  <p className="horizon-settings-safe-note">Безопасные значения: полная детализация и симуляция — 12, LOD — выключен, дальние клетки — Full, масштаб — 100%, VSync — включён, пресет — Custom. Нажми «Сохранить», чтобы применить сброс.</p>
                </>)}
              </>}
          {actionError && <div className="horizon-settings-banner error" role="alert"><AlertCircle size={18} /><p>{actionError}</p></div>}
        </div>
        <footer className="horizon-settings-footer">
          <p role="status">{hasErrors ? 'Исправь ошибки в полях.' : resetPending ? 'Подготовлен безопасный сброс.' : hasChanges ? 'Есть несохранённые изменения.' : 'Изменения применяются при следующем запуске Horizon.'}</p>
          <button type="button" className="button quiet" disabled={!!pending} onClick={onClose}>Отмена</button>
          <button type="submit" className="button primary" disabled={locked || !hasChanges || hasErrors}>
            {pending === 'save' ? <LoaderCircle size={16} className="horizon-settings-spin" /> : <Check size={16} />}{pending === 'save' ? 'Сохранение…' : 'Сохранить'}
          </button>
        </footer>
      </form>
    </div>
  </motion.div>, document.body)
}
