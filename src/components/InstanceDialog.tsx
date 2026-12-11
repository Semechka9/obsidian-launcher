import { useState } from 'react'
import { AlertCircle, Check, ImagePlus, Plus, Trash2, Upload, X } from 'lucide-react'
import { motion } from 'framer-motion'
import { api, errorMessage, isDesktop } from '../client'
import type { Pack, RuntimeChoice } from '../types'
import { RuntimePicker } from './RuntimePicker'
import { Dialog } from './ui'

export function InstanceDialog({ pack, onSaved, onRemoved, onClose, onPublish }: {
  pack?: Pack; onSaved: (pack: Pack) => void; onRemoved: (id: string) => void; onClose: () => void
  onPublish?: (saved: Pack) => void
}) {
  const [name, setName] = useState(pack?.name ?? '')
  const [choice, setChoice] = useState<RuntimeChoice | null>(pack ?? null)
  const [cover, setCover] = useState<string | null>()
  const [preview, setPreview] = useState<{ url: string; loaded: boolean }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const artwork = cover === undefined ? pack?.bannerUrl : cover
  const previewFailed = !!preview && preview.url === artwork && !preview.loaded
  const coverReady = !cover || (preview?.url === cover && preview.loaded)

  async function pickCover() {
    setError('')
    setPending(true)
    try {
      const image = await api.chooseCover()
      if (image) setCover(image)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setPending(false) }
  }
  async function save(publish = false) {
    if (!choice || !name.trim() || pending || confirmDelete || !coverReady) return
    setPending(true)
    setError('')
    try {
      const draft = { name: name.trim(), mcVersion: choice.mcVersion, loader: choice.loader, loaderVersion: choice.loaderVersion,
        ...(cover !== undefined && { cover }) }
      const unchanged = pack && draft.name === pack.name && choice.mcVersion === pack.mcVersion && choice.loader === pack.loader &&
        choice.loaderVersion === pack.loaderVersion && cover === undefined
      const saved = pack ? unchanged ? pack : await api.editInstance(pack.id, draft) : await api.createInstance(draft)
      if (publish && onPublish) onPublish(saved)
      else onSaved(saved)
    } catch (cause) { setError(errorMessage(cause)); setPending(false) }
  }
  async function remove() {
    if (!pack || pending) return
    setPending(true)
    setError('')
    try {
      await api.deleteInstance(pack.id)
      onRemoved(pack.id)
    } catch (cause) { setError(errorMessage(cause)); setPending(false) }
  }
  const feedback = error && <div role="alert" className="settings-feedback error"><AlertCircle size={15} />{error}</div>
  return <Dialog title={confirmDelete ? 'Удалить сборку?' : pack ? 'Редактировать сборку' : 'Создать сборку'} onClose={() => { if (!pending) onClose() }}>
    {confirmDelete && pack && <div className="instance-confirm">
      <p className="detail-description">В корзину будет перемещена вся папка «{pack.name}», включая моды, миры и скриншоты.</p>
      {feedback}
      <div className="instance-actions">
        <button type="button" className="button quiet" autoFocus disabled={pending} onClick={() => { setConfirmDelete(false); setError('') }}>Отмена</button>
        <button type="button" className="button instance-danger" disabled={pending} onClick={() => void remove()}><Trash2 size={15} />В корзину</button>
      </div>
    </div>}
    <form className="instance-form" onSubmit={event => { event.preventDefault(); void save() }} hidden={confirmDelete}>
      <fieldset disabled={pending}>
        <div className="settings-group"><label htmlFor="instance-name">Название сборки</label>
          <input id="instance-name" data-initial-focus className="settings-control" maxLength={80} required autoComplete="off"
            placeholder="Моя сборка" value={name} onChange={event => setName(event.target.value)} /></div>
        <RuntimePicker initial={pack} onChange={setChoice} />
        <div className="instance-cover">
          <span className="instance-cover-art">{artwork && !previewFailed ?
            <motion.img key={artwork} src={artwork} alt="Обложка сборки" initial={{ opacity: 0 }}
              animate={{ opacity: preview?.url === artwork && preview.loaded ? 1 : 0 }} transition={{ duration: .16 }}
              onLoad={() => setPreview({ url: artwork, loaded: true })} onError={() => setPreview({ url: artwork, loaded: false })} /> : <ImagePlus size={23} />}</span>
          <div><span className="settings-label">Обложка <small>необязательно</small></span>
            <button type="button" className="settings-link" title="PNG, JPEG или WebP" disabled={!isDesktop} onClick={() => void pickCover()}>{artwork ? 'Заменить изображение' : 'Выбрать изображение'}</button></div>
          {artwork && <button className="icon-button" type="button" aria-label="Убрать обложку" onClick={() => setCover(null)}><X size={15} /></button>}
        </div>
        {previewFailed && <p className="settings-feedback error" role="alert"><AlertCircle size={15} />Не удалось открыть обложку. Выберите другое изображение или уберите обложку.</p>}
        {pack && onPublish && <motion.button type="button" className="button quiet" whileTap={{ scale: .98 }}
          disabled={!isDesktop || pending || !name.trim() || !choice || !coverReady} onClick={() => void save(true)}>
          <Upload size={15} />Опубликовать в лаунчере
        </motion.button>}
      </fieldset>
      {feedback}
      {!isDesktop && <p className="settings-hint">Для сохранения сборки откройте настольный Obsidian Launcher.</p>}
      <div className="instance-actions">
        {pack && <button className="text-action instance-remove" type="button" disabled={pending} onClick={() => { setConfirmDelete(true); setError('') }}><Trash2 size={15} />Удалить</button>}
        <button className="button quiet" type="button" disabled={pending} onClick={onClose}>Отмена</button>
        <motion.button className="button primary" type="submit" whileTap={{ scale: .97 }} disabled={!isDesktop || pending || !name.trim() || !choice || !coverReady}>
          {pack ? <Check size={15} /> : <Plus size={15} />}{pack ? 'Сохранить' : 'Создать сборку'}
        </motion.button>
      </div>
    </form>
  </Dialog>
}
