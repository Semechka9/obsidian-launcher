import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowRight, Box, Check, ChevronLeft, ChevronRight, Diamond, Download, Layers3, ListFilter, Package, Pencil, Play, Plus, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { loaderName } from '../client'
import type { Pack, PackStatus } from '../types'
import { Artwork, Dialog, ModIcon, modRole, Status, Version } from './ui'
import { CustomSelect } from './CustomSelect'

type Props = {
  pack: Pack; packs: Pack[]; statuses: Record<string, PackStatus>; onSelect: (id: string) => void
  onLaunch: () => void; onInstall: (id: string) => void; onContent: () => void; onRefresh: () => void
  onCreate: () => void; onEdit: () => void
  busy: boolean; running: boolean; refreshing: boolean
  banner?: ReactNode
}
export function PacksPage({ pack, packs, statuses, onSelect, onLaunch, onInstall, onContent, onRefresh, onCreate, onEdit, busy, running, refreshing, banner }: Props) {
  const [details, setDetails] = useState(false)
  const [filter, setFilter] = useState('all')
  const [start, setStart] = useState(0)
  const [slots, setSlots] = useState(3)
  const gallery = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const status = (id: string) => statuses[id] || 'available'
  const update = status(pack.id) === 'update'
  const visible = packs.filter(item => filter === 'all' || status(item.id) === filter)
  const maxStart = Math.max(0, visible.length - slots)
  const offset = Math.min(start, maxStart)
  const current = Math.max(0, packs.findIndex(item => item.id === pack.id))
  function step(delta: number) { onSelect(packs[(current + delta + packs.length) % packs.length].id) }
  useLayoutEffect(() => {
    const node = gallery.current
    if (!node) return
    function measure() {
      const width = node!.clientWidth
      setSlots(width >= 1390 ? 4 : width >= 690 ? 3 : width >= 440 ? 2 : 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (filter !== 'all') return
    setStart(prev => current < prev ? current : current >= prev + slots ? Math.max(0, current - slots + 1) : prev)
  }, [current, slots, filter])
  return <div className="packs-page">
    <div className="page-intro library-intro"><h1>Библиотека сборок</h1>
      <div className="library-header-actions"><motion.button className="button quiet refresh" aria-label="Обновить каталог" onClick={onRefresh} disabled={refreshing} whileTap={{ scale: .97 }}>
        <motion.span animate={{ rotate: refreshing ? 360 : 0 }} transition={refreshing ? { repeat: Infinity, duration: 1, ease: 'linear' } : {duration: 0}}><RefreshCw size={14} /></motion.span>
        <span>Обновить каталог</span>
      </motion.button>
      <motion.button className="button primary" onClick={onCreate} disabled={busy || running || refreshing} whileTap={{ scale: .97 }}>
        <Plus size={15} />Создать сборку
      </motion.button></div>
    </div>
    <section className="hero" aria-label="Выбранная сборка" aria-roledescription="карусель">
      <AnimatePresence initial={false}>
        <motion.div key={pack.id} className="hero-art" initial={{ opacity: 0, scale: 1.018 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: .38 }}>
          <Artwork pack={pack} />
        </motion.div>
      </AnimatePresence>
      <div className="hero-shade" />
      <motion.div className="hero-copy" key={pack.id} initial={{ opacity: 0, x: -7 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: .25 }}>
        <span className="selected-pack"><Diamond size={12} fill="currentColor" strokeWidth={1.6} />Выбранная сборка</span>
        <h2 title={pack.name}>{pack.name}</h2>
        {pack.description && <p>{pack.description}</p>}
        <div className="hero-tags"><span className="loader-tag"><Layers3 size={13} />{loaderName(pack.loader)} {pack.mcVersion}</span>
          {pack.tags.slice(0,2).map(tag => <span key={tag}>{tag}</span>)}</div>
        <div className="hero-actions">
          <motion.button className="play" onClick={update ? () => onInstall(pack.id) : onLaunch} disabled={busy || running} whileHover={{ scale: 1.035 }} whileTap={{ scale: .965 }}
            animate={reduced || busy || running ? {} : { boxShadow: ['0 4px 22px #8b50fd40','0 4px 28px #a071ff70','0 4px 22px #8b50fd40'] }}
            transition={{ boxShadow: { duration: 3.6, repeat: Infinity } }}>
            {update ? <Download size={17} /> : <Play fill="currentColor" size={17} strokeWidth={1.4} />}{running ? 'В игре' : busy ? 'Подготовка' : update ? 'Обновить' : 'Играть'}
          </motion.button>
          {pack.custom ? <motion.button className="hero-more" disabled={busy || running || refreshing} whileTap={{ scale: .97 }} onClick={onEdit}>
            <Pencil size={14} />Редактировать</motion.button> :
            <motion.button className="hero-more" whileTap={{ scale: .97 }} onClick={() => setDetails(true)}>О сборке<ChevronRight size={15} /></motion.button>}
        </div>
      </motion.div>
      {packs.length > 1 && <div className="hero-nav">
        {packs.length <= 9 && <div className="hero-dots">{packs.map(item => <button key={item.id} className={item.id === pack.id ? 'active' : ''} aria-label={'Выбрать ' + item.name}
          aria-pressed={item.id === pack.id} title={item.name} onClick={() => onSelect(item.id)}><i /></button>)}</div>}
        <motion.button className="hero-arrow" aria-label="Предыдущая сборка" title="Предыдущая сборка" whileTap={{ scale: .9 }} onClick={() => step(-1)}><ChevronLeft size={17} /></motion.button>
        <motion.button className="hero-arrow" aria-label="Следующая сборка" title="Следующая сборка" whileTap={{ scale: .9 }} onClick={() => step(1)}><ChevronRight size={17} /></motion.button>
      </div>}
    </section>
    <section className="collection" aria-labelledby="collection-title">
      <div className="section-heading"><div className="section-label"><h2 id="collection-title">Коллекция</h2><span className="count">{packs.length}</span></div>
        <div className="section-actions">
          <label className="pack-filter"><ListFilter size={14} /><CustomSelect aria-label="Фильтр коллекции" value={filter}
            onChange={value => { setFilter(value); setStart(0) }} options={[
              { value: 'all', label: 'Все сборки' }, { value: 'installed', label: 'Установленные' },
              { value: 'update', label: 'Обновления' }, { value: 'available', label: 'К установке' },
            ]} /></label>
          {maxStart > 0 && <div className="collection-arrows"><button className="icon-button" disabled={!offset} aria-label="Назад по коллекции" onClick={() => setStart(offset-1)}><ChevronLeft size={16} /></button>
          <button className="icon-button" disabled={offset >= maxStart} aria-label="Вперёд по коллекции" onClick={() => setStart(offset+1)}><ChevronRight size={16} /></button></div>}
        </div>
      </div>
      <div className="pack-grid" ref={gallery} style={{ '--slots': slots } as CSSProperties}>
        {visible.slice(offset, offset + slots).map((item, index) => {
          const chosen = item.id === pack.id
          return <motion.article key={item.id} className={'pack-card' + (chosen ? ' chosen' : '')}
            initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .22, delay: reduced ? 0 : index * .055 }}
            whileHover={{ y: -2 }} whileTap={{ scale: .992 }}>
            <div className="card-art"><Artwork pack={item} /><span className="card-loader"><Layers3 size={11} />{loaderName(item.loader)}</span>
              {chosen && <span className="card-check"><Check size={12} strokeWidth={3} /></span>}</div>
            <div className="card-body"><h3><button type="button" className="pack-card-select" aria-label={'Выбрать сборку ' + item.name}
              aria-pressed={chosen} onClick={() => onSelect(item.id)}>{item.name}</button></h3>
              <div className="card-meta"><Version value={item.mcVersion} />{status(item.id) === 'update' ?
                <button type="button" className="card-update" title={'Обновить ' + item.name} disabled={busy || running}
                  onClick={() => { onSelect(item.id); onInstall(item.id) }}><Status value="update" /></button> : <Status value={status(item.id)} />}</div></div>
          </motion.article>
        })}
        {!visible.length && <div className="collection-empty"><SlidersHorizontal size={20} /><span>Сборок с таким статусом пока нет</span>
          <button className="text-action" onClick={() => setFilter('all')}>Показать все</button></div>}
      </div>
      {banner}
    </section>
    {pack.custom ? <button type="button" className="button quiet custom-mods-link" onClick={onContent}><Package size={16} />Контент сборки<ArrowRight size={14} /></button> :
    <section className="key-mods" aria-labelledby="mods-title">
      <div className="section-heading"><div className="section-label"><h2 id="mods-title">Ключевые моды</h2></div>
        <button className="text-action" onClick={onContent}>Все моды<ArrowRight size={14} /></button></div>
      {pack.mods.length ? <div className="key-grid">{pack.mods.slice(0, 3).map(name => <div className="key-mod" key={name}>
        <ModIcon name={name} size={40} /><span><strong>{name}</strong><small>{modRole(name)}</small></span>
      </div>)}</div> : <p className="muted">В каталоге для этой сборки не указаны ключевые моды.</p>}
    </section>}
    <AnimatePresence>{details && <Dialog title={pack.name} onClose={() => setDetails(false)}>
      <div className="details-art"><Artwork pack={pack} /></div>
      <div className="detail-facts"><span><Box size={15} />Minecraft {pack.mcVersion}</span><span><Layers3 size={15} />{loaderName(pack.loader)} {pack.loaderVersion}</span><Status value={status(pack.id)} /></div>
      <p className="detail-description">{pack.description}</p>
      {pack.tags.length>0 && <div className="detail-tags">{pack.tags.map(tag => <span key={tag}>{tag}</span>)}</div>}
      {pack.mods.length>0 && <><h3 className="detail-subtitle">Ключевые моды</h3><div className="detail-mods">{pack.mods.map(name => <span key={name}><ModIcon name={name} size={24}/>{name}</span>)}</div></>}
      <div className="detail-footer"><small>Версия сборки {pack.packVersion || pack.version}</small>
        <motion.button whileTap={{scale:.97}} className="button primary" disabled={busy || running} onClick={() => { setDetails(false); onInstall(pack.id) }}><Download size={16} />
        {status(pack.id) === 'installed' ? 'Проверить файлы' : status(pack.id) === 'update' ? 'Обновить' : 'Установить'}</motion.button></div>
    </Dialog>}</AnimatePresence>
  </div>
}
