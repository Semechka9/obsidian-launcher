import { useEffect, useRef, useState, type FormEvent } from 'react'
import { motion } from 'framer-motion'
import { AlertCircle, Camera, Check, CheckCircle2, LoaderCircle, RotateCcw, Upload } from 'lucide-react'
import { api, errorMessage, isDesktop } from '../client'
import type { Account } from '../types'
import { Avatar, Dialog } from './ui'
import './settings.css'

interface Props {
  account: Account
  onAccount: (value: Account) => void
  onClose: () => void
}

const nickname = /^[A-Za-z0-9_]{3,16}$/
const tap = { scale: 0.97 }
type MediaAction = 'choose-avatar' | 'reset-avatar' | 'choose-skin' | 'reset-skin' | 'skin-model'

export function ProfileDialog({ account, onAccount, onClose }: Props) {
  const [name, setName] = useState(account.name)
  const [previewName, setPreviewName] = useState(account.name)
  const [pending, setPending] = useState<'offline' | MediaAction | null>(null)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [failedSkin, setFailedSkin] = useState('')
  const [badName, setBadName] = useState(false)
  const active = useRef(true)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => {
    if (!nickname.test(name)) return
    const timer = window.setTimeout(() => setPreviewName(name), 320)
    return () => window.clearTimeout(timer)
  }, [name])

  function finish(value: Account) {
    if (!active.current) return
    onAccount(value)
    onClose()
  }

  async function profileError(cause: unknown) {
    if (!active.current) return
    setError(errorMessage(cause))
    // Local state may already be saved when applying it to an instance fails.
    // Refresh the shared account so both this dialog and the sidebar stay current.
    try {
      const { account: next } = await api.bootstrap()
      if (!active.current) return
      onAccount(next)
      if (next.uuid !== account.uuid || next.name !== account.name) {
        setName(next.name)
        setPreviewName(next.name)
      }
    } catch { /* Keep the original, actionable error if a refresh also fails. */ }
  }

  async function saveOffline(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    if (!nickname.test(name)) {
      setBadName(true)
      setError('Используйте от 3 до 16 латинских букв, цифр или знаков подчёркивания.')
      nameInput.current?.focus()
      return
    }
    setPending('offline')
    setError('')
    setFeedback('')
    try { finish(await api.setOffline(name)) }
    catch (cause) { await profileError(cause) }
    finally { if (active.current) setPending(null) }
  }

  function close() {
    if (!pending) onClose()
  }

  const mediaEditable = isDesktop && name === account.name

  async function changeMedia(action: MediaAction, model?: 'classic' | 'slim') {
    if (pending || !mediaEditable) return
    setPending(action)
    setError('')
    setFeedback('')
    try {
      let next: Account
      switch (action) {
        case 'choose-avatar': next = await api.chooseAvatar(); break
        case 'reset-avatar': next = await api.resetAvatar(); break
        case 'choose-skin': next = await api.chooseSkin(); break
        case 'reset-skin': next = await api.resetSkin(); break
        case 'skin-model':
          if (!model) return
          next = await api.setSkinModel(model)
          break
      }
      if (!active.current) return
      onAccount(next)
      const skinChanged = next.skinUrl !== account.skinUrl || next.skinModel !== account.skinModel ||
        next.customSkin !== account.customSkin || next.skinUpdatedAt !== account.skinUpdatedAt
      if (action === 'choose-avatar' && next.avatarUrl !== account.avatarUrl) setFeedback('Аватар обновлён.')
      else if (action === 'reset-avatar' && next.avatarUrl !== account.avatarUrl) setFeedback('Аватар сброшен.')
      else if (skinChanged) {
        setFeedback(action === 'reset-skin'
          ? 'Скин сброшен.'
          : 'Скин обновлён. Он будет применён при следующем запуске игры.')
      }
    } catch (cause) { await profileError(cause) }
    finally { if (active.current) setPending(null) }
  }

  const preview: Account = account.name !== previewName
    ? {
      ...account, name: previewName,
      avatarUrl: 'https://mc-heads.net/avatar/' + previewName + '/64',
      skinUrl: 'https://mc-heads.net/skin/' + previewName,
      skinModel: undefined,
      customAvatar: false,
      customSkin: false
    }
    : account

  return <Dialog title="Профиль игрока" onClose={close}>
    <div className="profile-form">
      <div className="profile-preview">
        <div className="profile-avatar" aria-busy={pending === 'choose-avatar' || pending === 'reset-avatar'}><Avatar key={preview.name} account={preview} size={58} />
          <motion.button className="profile-avatar-upload" type="button" aria-label="Загрузить аватар" title="Загрузить аватар: PNG, JPEG или WebP, до 5 МБ"
            whileTap={tap} disabled={!!pending || !mediaEditable} onClick={() => void changeMedia('choose-avatar')}>
            {pending === 'choose-avatar'
              ? <motion.span className="profile-media-spinner" animate={{ rotate: 360 }} transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}><LoaderCircle size={15} /></motion.span>
              : <Camera size={15} />}
          </motion.button>
        </div>
        <div><strong>{preview.name}</strong><span className="profile-state"><i aria-hidden="true" />
          Офлайн-профиль</span>
          <button className="settings-link profile-avatar-reset" type="button" disabled={!!pending || !mediaEditable || !account.customAvatar}
            onClick={() => void changeMedia('reset-avatar')}>Сбросить аватар</button>
        </div>
      </div>
      <section className="profile-skin settings-group" aria-labelledby="profile-skin-title" aria-busy={!!pending && ['choose-skin', 'reset-skin', 'skin-model'].includes(pending)}>
        <h3 id="profile-skin-title">Скин</h3>
        <div className="profile-skin-body">
          <div className="profile-skin-preview">
            {preview.skinUrl && failedSkin !== preview.skinUrl
              ? <img key={preview.skinUrl} src={preview.skinUrl} alt="Текстура скина Minecraft" onError={() => setFailedSkin(preview.skinUrl || '')} />
              : <span>Нет превью</span>}
          </div>
          <div className="settings-group">
            <div className="settings-actions">
              <motion.button className="button quiet" type="button" whileTap={tap} disabled={!!pending || !mediaEditable}
                onClick={() => void changeMedia('choose-skin')}><Upload size={15} />{pending === 'choose-skin' ? 'Загрузка…' : 'Загрузить скин (.png)'}</motion.button>
              <motion.button className="button quiet" type="button" whileTap={tap} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('reset-skin')}><RotateCcw size={14} />Сбросить</motion.button>
            </div>
            <div role="group" aria-label="Модель скина" aria-describedby="profile-skin-help" className="settings-segment profile-skin-model">
              <button type="button" aria-pressed={(preview.skinModel || 'classic') === 'classic'} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('skin-model', 'classic')}>Классическая</button>
              <button type="button" aria-pressed={preview.skinModel === 'slim'} disabled={!!pending || !mediaEditable || !account.customSkin}
                onClick={() => void changeMedia('skin-model', 'slim')}>Тонкая</button>
            </div>
            <p className="settings-hint" id="profile-skin-help">PNG 64×32 или 64×64, до 1 МБ. Модель определяется автоматически; её можно изменить.</p>
          </div>
        </div>
        <p className="settings-hint">Скин увидят игроки с CustomSkinLoader; на обычных серверах отображается стандартный скин</p>
        {!isDesktop ? <p className="settings-hint">Загрузка аватара и скина доступна в настольном лаунчере.</p>
          : !mediaEditable && <p className="settings-hint">Сначала сохраните новый никнейм.</p>}
      </section>
      <form className="settings-group" noValidate onSubmit={saveOffline}>
        <label htmlFor="profile-name">Никнейм</label>
        <input id="profile-name" ref={nameInput} className="settings-control" type="text" autoComplete="off" spellCheck={false}
          value={name} aria-invalid={badName} aria-describedby="profile-name-help" maxLength={16} disabled={!!pending}
          onChange={event => { setName(event.target.value); setBadName(false); setError(''); setFeedback('') }} />
        <p className="settings-hint" id="profile-name-help">От 3 до 16 символов. Если свой аватар не выбран, голова скина загружается по нику.</p>
        <motion.button className="button primary profile-submit" type="submit" whileTap={tap} disabled={!!pending}>
          <Check size={16} />{pending === 'offline' ? 'Сохранение…' : 'Сохранить профиль'}
        </motion.button>
      </form>
      {error && <div className="settings-feedback error" role="alert"><AlertCircle size={16} />{error}</div>}
      {feedback && !error && <div className="settings-feedback" role="status"><CheckCircle2 size={16} />{feedback}</div>}
    </div>
  </Dialog>
}
