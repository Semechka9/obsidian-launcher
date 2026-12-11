import { motion } from 'framer-motion'
import { PanelsTopLeft, ChevronRight, ChevronsUpDown, LayoutGrid, Blocks, Images, Settings2, Minus, Square, X, HardDrive, Users, Cpu } from 'lucide-react'
import type { Account, Tab } from '../types'
import { api, isDesktop } from '../client'
import { Avatar } from './ui'

const entries = [
  { id: 'packs', name: 'Сборки', icon: LayoutGrid }, { id: 'community', name: 'Сборки игроков', icon: Users },
  { id: 'content', name: 'Контент', icon: Blocks },
  { id: 'clients', name: 'Клиенты', icon: Cpu },
  { id: 'screenshots', name: 'Скриншоты', icon: Images }, { id: 'settings', name: 'Настройки', icon: Settings2 }
] as const
export function Sidebar({ tab, changeTab, account, editProfile, version }: {
  tab: Tab; changeTab: (tab: Tab) => void; account: Account; editProfile: () => void; version: string
}) {
  return <aside className="sidebar select-none backdrop-blur-md">
    <div className="brand" aria-label="Obsidian Launcher">
      <img src="./art/obsidian.png" alt="" />
      <span className="wordmark"><strong>Obsidian</strong><span>LAUNCHER</span></span>
    </div>
    <nav aria-label="Главная навигация" className="main-nav">
      <span className="nav-group">Библиотека</span>
      {entries.map(({ id, name, icon: Icon }) =>
        <div key={id}>{id === 'settings' && <div className="nav-divider" />}
          <motion.button type="button" title={name} aria-current={tab === id ? 'page' : undefined}
            className={'nav-link' + (tab === id ? ' selected' : '')} whileTap={{ scale: .98 }} onClick={() => changeTab(id)}>
            {tab === id && <motion.span layoutId="nav-selection" className="nav-selection" transition={{ type: 'spring', stiffness: 480, damping: 41 }} />}
            <Icon size={19} strokeWidth={1.7} /><span>{name}</span>
          </motion.button>
        </div>)}
    </nav>
    <div className="sidebar-base">
      <div className="app-version"><HardDrive size={13} /><span>Версия лаунчера</span><b>{version}</b></div>
      <motion.button type="button" className="profile-button" title="Профиль игрока" onClick={editProfile} whileTap={{ scale: .98 }}>
        <Avatar account={account} size={38} /><span className="profile-label"><strong>{account.name}</strong>
        <small><i className="offline" />Офлайн-профиль</small></span><ChevronsUpDown size={15} className="profile-arrow" />
      </motion.button>
    </div>
  </aside>
}
export function Titlebar({ tab, activity, running }: { tab: Tab; activity: boolean; running: boolean }) {
  const current = entries.find(entry => entry.id === tab)?.name
  const actions = [{ id: 'minimize', label: 'Свернуть', icon: Minus }, { id: 'maximize', label: 'Развернуть или восстановить', icon: Square }, { id: 'close', label: 'Закрыть окно', icon: X }] as const
  return <header className="titlebar"><div className="crumb"><PanelsTopLeft size={15} /><span>Лаунчер</span><ChevronRight size={13} /><strong>{current}</strong></div>
    <div className="titlebar-right"><span className={'connection' + (activity ? ' working' : '')}><i />{running ? 'Игра запущена' : activity ? 'Выполняется операция' : isDesktop ? 'Лаунчер готов' : 'Веб-просмотр'}</span>
      {isDesktop && <div className="win-actions">{actions.map(({id, label, icon: Icon}) => <button className={'win-action ' + id} key={id} title={label} aria-label={label} onClick={() => void api.windowControl(id)}><Icon size={id === 'maximize' ? 12 : 16} strokeWidth={1.4} /></button>)}</div>}
    </div></header>
}
