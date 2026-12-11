import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Box, Cog, FlaskConical, Package, Footprints, Volume2, BookOpen, X } from 'lucide-react'
import { motion } from 'framer-motion'
import type { Account, Pack, PackStatus } from '../types'

const asset = (name: string) => './art/' + name + '.png'
export function Avatar({ account, size = 38 }: { account: Account; size?: number }) {
  const [failed, setFailed] = useState('')
  const [loaded, setLoaded] = useState('')
  const remote = account.avatarUrl && failed !== account.avatarUrl
  return <span className="avatar" style={{ width: size, height: size }}>
    <img alt="" src={asset('player')} />
    {remote && <img alt="" className="skin-face" src={account.avatarUrl} style={{ opacity: loaded === account.avatarUrl ? 1 : 0, imageRendering: account.customAvatar ? 'auto' : 'pixelated' }}
      onLoad={() => setLoaded(account.avatarUrl || '')} onError={() => setFailed(account.avatarUrl || '')} />}
  </span>
}
export function ModIcon({ name, size = 42 }: { name: string; size?: number }) {
  const lower = name.toLowerCase()
  const graphic = lower.includes('sodium') ? 'sodium' : lower.includes('iris') ? 'iris' : lower.includes('fabric') ? 'fabric' : ''
  const Icon = lower.includes('create') ? Cog : lower.includes('lithium') ? FlaskConical : lower.includes('footsteps') ? Footprints :
    lower.includes('sound') ? Volume2 : lower.includes('enough') ? BookOpen : Package
  return <span className={'mod-picture ' + (graphic || 'mod-other')} style={{ width: size, height: size }}>
    {graphic ? <img src={asset(graphic)} alt="" /> : <Icon size={size * .51} strokeWidth={1.65} />}
  </span>
}
export const modRole = (name: string) => {
  const roles: Record<string, string> = {'Fabric API':'Библиотека модов', Sodium:'Производительность', Iris:'Поддержка шейдеров',
    Create:'Механизмы', 'Just Enough Items':'Рецепты предметов', Lithium:'Оптимизация', 'Presence Footsteps':'Звуки шагов',
    'Sound Physics Remastered':'Акустика мира', CustomSkinLoader:'Скины по нику'}
  return roles[name] || 'Мод сборки'
}
export const statusText: Record<PackStatus, string> = { installed: 'Установлено', update: 'Доступно обновление', available: 'К установке' }
export function Status({ value }: { value: PackStatus }) {
  return <span className={'pack-status ' + value}><i />{statusText[value]}</span>
}
export function Artwork({ pack, className }: { pack: Pick<Pack, 'bannerUrl'>; className?: string }) {
  const fallback = asset('amethyst-horizons')
  const [failed, setFailed] = useState<typeof pack>()
  const src = pack.bannerUrl && failed !== pack ? pack.bannerUrl : fallback
  return <img className={className} src={src} alt="" draggable={false} onError={() => { if (src !== fallback) setFailed(pack) }} />
}
export function Dialog({ title, description, onClose, children, wide = false }: {
  title: string; description?: string; onClose: () => void; children: ReactNode; wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  const heading = useId()
  const summary = useId()
  useEffect(() => { close.current = onClose }, [onClose])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const panel = ref.current
    const selector = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]'
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(selector) || []).filter(el => el.getClientRects().length)
    const frame = requestAnimationFrame(() => (panel?.querySelector<HTMLElement>('[data-initial-focus]') || focusables()[0] || panel)?.focus())
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return }
      if (event.key !== 'Tab') return
      const list = focusables()
      if (!list.length) { event.preventDefault(); panel?.focus(); return }
      const first = list[0], last = list[list.length - 1]
      if (event.shiftKey && (document.activeElement === first || !panel?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && (document.activeElement === last || !panel?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => { cancelAnimationFrame(frame); document.removeEventListener('keydown', onKey); if (previous?.isConnected) previous.focus() }
  }, [])
  return createPortal(<motion.div className="dialog-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
    onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <motion.div className={'dialog panel' + (wide ? ' wide' : '')} ref={ref} role="dialog" aria-modal="true" aria-labelledby={heading}
      aria-describedby={description ? summary : undefined} tabIndex={-1} initial={{ y: 12, scale: .985 }} animate={{ y: 0, scale: 1 }}
      exit={{ y: 8, scale: .985 }} transition={{ duration: .17 }}>
      <header className="dialog-header"><h2 id={heading}>{title}</h2>
        <motion.button type="button" className="icon-button" aria-label="Закрыть" whileTap={{ scale: .94 }} onClick={onClose}><X size={18} /></motion.button></header>
      {description && <p id={summary} className="dialog-description">{description}</p>}
      {children}
    </motion.div>
  </motion.div>, document.body)
}
export function Version({ value }: { value: string }) {
  return <span className="version"><Box size={13} strokeWidth={1.8} />{value}</span>
}
