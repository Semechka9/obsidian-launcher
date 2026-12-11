import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { AlertCircle, ArrowRight, Blocks, Download, Globe2, HardDrive, Layers3, RefreshCw, Sparkles, Upload, UserRound, Users } from 'lucide-react'
import { api, errorMessage, loaderName } from '../client'
import type { CommunityEntry, CommunityPage, Pack, PublicationPreview } from '../types'
import { Artwork, Dialog, Version } from './ui'
import './community.css'

function Destination({ mode }: { mode: CommunityPage['mode'] }) {
  return <span className="community-destination">{mode === 'local' ? <HardDrive size={14} /> : <Globe2 size={14} />}
    {mode === 'local' ? 'Каталог на этом компьютере' : 'Общий каталог игроков'}</span>
}

function CommunityCard({ entry, busy, onInstall }: { entry: CommunityEntry; busy: boolean; onInstall: () => void }) {
  const { manifest } = entry
  const [expanded, setExpanded] = useState(false)
  const modCount = manifest.files.filter(file => file.type === 'mod').length
  const longDescription = manifest.description.length > 190
  return <motion.article className="pack-card community-card" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
    transition={{ duration: .2 }} whileHover={{ y: -2 }}>
    <div className="card-art"><Artwork pack={{ bannerUrl: manifest.cover || '' }} />
      <span className="card-loader"><Layers3 size={12} />{loaderName(manifest.loader)} {manifest.loaderVersion}</span></div>
    <div className="card-body">
      <h2>{manifest.name}</h2>
      <div className="community-byline"><UserRound size={13} />{manifest.author}</div>
      <p className="community-description">{longDescription && !expanded ? manifest.description.slice(0, 187).trimEnd() + '…' : manifest.description}</p>
      {longDescription && <button type="button" className="text-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Свернуть описание' : 'Полное описание'}</button>}
      <footer>
        <div className="card-meta"><Version value={manifest.mcVersion} /><span className="version"><Blocks size={13} />Моды · {modCount}</span></div>
        <motion.button type="button" className="button quiet" disabled={busy} onClick={onInstall} whileTap={{ scale: .97 }}>
          <Download size={15} />Установить сборку</motion.button>
      </footer>
    </div>
  </motion.article>
}

export function CommunityCatalog({ busy, onInstall, openLibrary }: {
  busy: boolean; onInstall: (entry: CommunityEntry) => void; openLibrary: () => void
}) {
  const [offsets, setOffsets] = useState([0])
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ request: string; page?: CommunityPage; error?: string } | null>(null)
  const offset = offsets[offsets.length - 1]
  const request = offset + '/' + revision
  const answer = result?.request === request ? result : null
  const page = answer?.page
  useEffect(() => {
    let live = true
    api.listCommunity(offset).then(page => { if (live) setResult({ request, page }) })
      .catch(error => { if (live) setResult({ request, error: errorMessage(error) }) })
    return () => { live = false }
  }, [offset, request])
  function refresh() { setOffsets([0]); setRevision(value => value + 1) }
  const entries = page?.entries || []
  return <section className="library-page" aria-label="Сборки игроков">
    <header className="page-intro library-heading">
      <div><h1>Сборки игроков</h1>{page && <Destination mode={page.mode} />}</div>
      <motion.button type="button" className="button quiet" onClick={refresh} disabled={!answer} whileTap={{ scale: .97 }}>
        <RefreshCw size={14} />Обновить каталог</motion.button>
    </header>
    {page?.warning && <p className="settings-feedback" role="status"><AlertCircle size={15} />{page.warning}</p>}
    {!answer ? <p className="library-loading" role="status">Загружаем публикации…</p> : answer.error ?
      <div className="library-empty panel" role="alert"><span className="library-empty-icon"><Users size={24} /></span>
        <h2>Не удалось открыть каталог</h2><p>{answer.error}</p>
        <button type="button" className="button quiet" onClick={() => setRevision(value => value + 1)}>Повторить</button></div> :
      entries.length ? <div className="community-grid">{entries.map(entry =>
        <CommunityCard key={entry.id} entry={entry} busy={busy} onInstall={() => onInstall(entry)} />)}</div> :
      <div className="library-empty panel"><span className="library-empty-icon"><Users size={26} /></span>
        <h2>Здесь пока нет публикаций</h2><p>Откройте свою сборку и выберите «Редактировать» → «Опубликовать в лаунчере».</p>
        <button type="button" className="button quiet" onClick={openLibrary}>Перейти в библиотеку<ArrowRight size={14} /></button></div>}
    {(offsets.length > 1 || page?.nextOffset != null) && <nav className="modrinth-pagination community-pagination" aria-label="Страницы сборок игроков">
      <button type="button" className="button quiet" disabled={offsets.length <= 1} onClick={() => setOffsets(offsets.slice(0, -1))}>Назад</button>
      <span>Страница {offsets.length}</span>
      <button type="button" className="button quiet" disabled={page?.nextOffset == null} onClick={() => {
        if (page?.nextOffset != null) setOffsets([...offsets, page.nextOffset])
      }}>Далее</button></nav>}
  </section>
}

export function PublicationDialog({ pack, onPublished, onClose }: {
  pack: Pack; onPublished: () => void; onClose: () => void
}) {
  const [preview, setPreview] = useState<PublicationPreview | null>(null)
  const [description, setDescription] = useState(pack.description)
  const [omit, setOmit] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const reading = useRef<Promise<PublicationPreview> | null>(null)
  const submitting = useRef(false)
  useEffect(() => {
    let live = true
    reading.current ??= api.previewPublication(pack.id)
    reading.current.then(value => { if (live) setPreview(value) })
      .catch(cause => { if (live) setError(errorMessage(cause)) })
    return () => { live = false }
  }, [pack.id, attempt])
  function retry() { reading.current = null; setError(''); setAttempt(n => n + 1) }
  const canPublish = !!preview && !!description.trim() && (!preview.unrecognized.length || omit)
  async function publish() {
    if (!preview || !canPublish || submitting.current) return
    submitting.current = true
    setSending(true)
    setError('')
    try { await api.publishCommunity(preview.token, description.trim(), omit); onPublished() }
    catch (cause) { setError(errorMessage(cause)) }
    finally { submitting.current = false; setSending(false) }
  }
  return <Dialog title="Отправка сборки на проверку" onClose={() => { if (!submitting.current) onClose() }}>
    <form className="publication-form" onSubmit={e => { e.preventDefault(); void publish() }}>
      <div className="publication-pack"><div className="instance-cover-art"><Artwork pack={pack} /></div><div>
        <strong>{pack.name}</strong><span>{loaderName(pack.loader)} · Minecraft {pack.mcVersion}</span></div></div>
      {preview ? <>
        <div className="publication-meta"><span className="community-byline"><UserRound size={14} />{preview.author}</span><Destination mode={preview.mode} /></div>
        <p className="dialog-description">Администратор проверит сборку в Telegram. После одобрения она появится в каталоге.</p>
        <div className="settings-group"><label htmlFor="publication-description">Описание для игроков</label>
          <textarea data-initial-focus id="publication-description" className="settings-control" rows={3} maxLength={2000}
            required disabled={sending} value={description} onChange={e => setDescription(e.target.value)} /></div>
        <div className="publication-counts" aria-label="Состав публикации">
          <span><Blocks size={14} />Моды · {preview.counts.mod}</span>
          <span><Layers3 size={14} />Ресурспаки · {preview.counts.resourcepack}</span>
          <span><Sparkles size={14} />Шейдеры · {preview.counts.shader}</span></div>
        {!!preview.unrecognized.length && <div className="publication-exclusions">
          <details><summary>Файлы без подходящей версии Modrinth · {preview.unrecognized.length}</summary>
            <ul>{preview.unrecognized.map(file => <li key={file}>{file}</li>)}</ul></details>
          <label><input type="checkbox" checked={omit} disabled={sending} onChange={e => setOmit(e.target.checked)} />
            Опубликовать сборку без этих файлов</label></div>}
      </> : !error && <p className="library-loading" role="status">Проверяем состав сборки…</p>}
      {error && <div role="alert" className="settings-feedback error"><AlertCircle size={15} />{error}</div>}
      <div className="instance-actions"><button type="button" className="button quiet" disabled={sending} onClick={onClose}>Отмена</button>
        {!preview && error ? <button type="button" className="button primary" onClick={retry}>Повторить проверку</button> :
          <motion.button type="submit" className="button primary" disabled={!canPublish || sending} whileTap={{ scale: .97 }}>
            <Upload size={15} />{sending ? 'Отправляем…' : 'Отправить на проверку'}</motion.button>}</div>
    </form>
  </Dialog>
}
