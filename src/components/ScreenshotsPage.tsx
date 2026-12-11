import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Camera, Expand, ExternalLink, FolderOpen, Layers3, RefreshCw, Trash2 } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { Pack, Screenshot } from '../types'
import { Dialog } from './ui'
import { CustomSelect } from './CustomSelect'
import './library.css'

interface ScreenshotsPageProps {
  packs: Pack[]
  pack: Pack
  screenshots: Screenshot[]
  onScreenshots: (items: Screenshot[]) => void
  notify: (message: string) => void
}

const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
const time = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
const plurals = new Intl.PluralRules('ru')
function shotCount(n: number) {
  const form = plurals.select(n)
  return n + ' ' + (form === 'one' ? 'снимок' : form === 'few' ? 'снимка' : 'снимков')
}
function dateText(value: string, full = false) {
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return ''
  return date.format(instant) + (full ? ', ' + time.format(instant) : '')
}

export function ScreenshotsPage({ packs, pack, screenshots, onScreenshots, notify }: ScreenshotsPageProps) {
  const [filter, setFilter] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [loading, setLoading] = useState(false)
  const [readError, setReadError] = useState('')
  const revision = useRef(0)
  const publish = useRef(onScreenshots)
  publish.current = onScreenshots
  const active = screenshots.find(shot => shot.id === preview)
  const titles = new Map(packs.map(item => [item.id, item.name]))
  // Screenshots remain visible when their pack has been removed from the remote catalog.
  for (const shot of screenshots) if (!titles.has(shot.packId)) titles.set(shot.packId, shot.packId)
  const visible = screenshots.filter(shot => !filter || shot.packId === filter)
  const folderPack = filter && packs.some(item => item.id === filter) ? filter : pack.id

  const reload = useCallback(async () => {
    const ticket = ++revision.current
    setLoading(true)
    setReadError('')
    try {
      const next = await api.listScreenshots()
      if (ticket === revision.current) publish.current(next)
    } catch (error) {
      if (ticket === revision.current) setReadError(errorMessage(error))
    } finally { if (ticket === revision.current) setLoading(false) }
  }, [])

  useEffect(() => {
    if (isDesktop) void reload()
    return () => { revision.current++ }
  }, [reload])

  function close() {
    if (deleting) return
    setPreview(null)
    setConfirmDelete(false)
  }

  async function remove(shot: Screenshot) {
    if (deleting) return
    const ticket = ++revision.current
    setDeleting(true)
    try {
      const result = await api.removeScreenshot(shot.id)
      if (ticket !== revision.current) return
      if (Array.isArray(result)) onScreenshots(result as Screenshot[])
      else onScreenshots(screenshots.filter(item => item.id !== shot.id))
      setPreview(null)
      setConfirmDelete(false)
      notify('Скриншот перемещён в корзину.')
    } catch (error) { if (ticket === revision.current) notify(errorMessage(error)) }
    finally { if (ticket === revision.current) { setDeleting(false); setLoading(false) } }
  }

  return (
    <section className="library-page" aria-label="Скриншоты">
      <header className="page-intro library-heading">
        <div><h1>Скриншоты</h1><p>Кадры из ваших миров Minecraft.</p></div>
        <motion.button type="button" className="button quiet library-gallery-folder" whileTap={{ scale: 0.97 }}
          title={'Открыть папку снимков ' + (titles.get(folderPack) || folderPack)}
          onClick={() => void api.openScreenshotsFolder(folderPack).catch(error => notify(errorMessage(error)))}>
          <FolderOpen size={16} />Папка снимков
        </motion.button>
      </header>
      <div className="library-gallery-tools">
        <label className="library-select">
          <Layers3 size={16} aria-hidden="true" />
          <CustomSelect value={filter} aria-label="Скриншоты сборки" onChange={setFilter}
            options={[{ value: '', label: 'Все сборки' }, ...[...titles].map(([id, name]) => ({ value: id, label: name }))]} />
        </label>
        <span className="library-shot-count">{shotCount(visible.length)}</span>
        <motion.button type="button" className="icon-button library-refresh" whileTap={{ scale: 0.95 }} disabled={loading || deleting}
          title="Обновить галерею" aria-label="Обновить галерею" onClick={() => void reload()}>
          <motion.span animate={{ rotate: loading ? 360 : 0 }} transition={loading ? { duration: 1, repeat: Infinity, ease: 'linear' } : { duration: 0 }}>
            <RefreshCw size={16} />
          </motion.span>
        </motion.button>
      </div>

      {readError && <div className="library-read-error" role="alert"><span>{readError}</span><button type="button" onClick={() => void reload()}>Повторить</button></div>}
      {visible.length ? (
        <div className="library-shot-grid">
          {visible.map((shot, i) => (
            <motion.button key={shot.id} type="button" className="library-shot" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
              whileHover={{ y: -2 }} whileTap={{ scale: 0.985 }} transition={{ duration: 0.17, delay: Math.min(i, 6) * 0.02 }}
              aria-label={'Просмотреть ' + shot.name} onClick={() => { setConfirmDelete(false); setPreview(shot.id) }}>
              <span className="library-shot-image"><img src={shot.url} alt={shot.name} loading="lazy" /><span className="library-expand"><Expand size={15} /></span></span>
              <span className="library-shot-caption"><strong>{titles.get(shot.packId)}</strong><time dateTime={shot.createdAt}>{dateText(shot.createdAt)}</time></span>
            </motion.button>
          ))}
        </div>
      ) : !readError && (
        <div className="library-empty library-gallery-empty panel" role="status" aria-busy={loading}>
          <div className="library-camera-art" aria-hidden="true"><span /><span /><i><Camera size={34} strokeWidth={1.5} /></i></div>
          <h2>{loading ? 'Читаем галерею…' : 'Скриншотов пока нет'}</h2>
          {!loading && <p>Нажмите <kbd>F2</kbd> в игре. {filter ? 'Здесь появятся кадры выбранной сборки.' : 'Здесь появятся кадры из установленных сборок.'}</p>}
          {filter && !!screenshots.length && !loading && <button className="button quiet" type="button" onClick={() => setFilter('')}>Показать все сборки</button>}
        </div>
      )}

      {active && <Dialog title={confirmDelete ? 'Удалить скриншот?' : active.name}
        description={confirmDelete ? 'Файл «' + active.name + '» будет перемещён в корзину.' : (titles.get(active.packId) || active.packId) + ' · ' + dateText(active.createdAt, true)}
        onClose={close} wide={!confirmDelete}>
        {confirmDelete ? (
          <div className="library-dialog-actions">
            <motion.button type="button" className="button quiet" disabled={deleting} whileTap={{ scale: 0.97 }} onClick={() => setConfirmDelete(false)}>Отмена</motion.button>
            <motion.button type="button" className="button library-danger" disabled={deleting} whileTap={{ scale: 0.97 }} onClick={() => void remove(active)}>
              <Trash2 size={15} />{deleting ? 'Удаление…' : 'В корзину'}
            </motion.button>
          </div>
        ) : (
          <div className="library-shot-preview">
            <img src={active.url} alt={active.name} />
            <div className="library-dialog-actions">
              <motion.button type="button" className="button quiet library-delete-link" whileTap={{ scale: 0.97 }} onClick={() => setConfirmDelete(true)}>
                <Trash2 size={15} />Удалить
              </motion.button>
              <motion.button type="button" className="button quiet" whileTap={{ scale: 0.97 }}
                onClick={() => void api.openScreenshot(active.id).catch(error => notify(errorMessage(error)))}>
                <ExternalLink size={15} />Открыть файл
              </motion.button>
            </div>
          </div>
        )}
      </Dialog>}
    </section>
  )
}
