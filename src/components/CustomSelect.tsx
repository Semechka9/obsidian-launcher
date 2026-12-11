import { useEffect, useId, useLayoutEffect, useRef, useState, type AriaAttributes, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Check, ChevronDown } from 'lucide-react'
import './custom-select.css'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

interface CustomSelectProps extends Pick<AriaAttributes, 'aria-label' | 'aria-labelledby' | 'aria-describedby'> {
  id?: string
  value: string
  options: readonly SelectOption[]
  onChange: (value: string) => void
  disabled?: boolean
  className?: string
  placeholder?: string
}

/** A single-select combobox. Focus stays on the trigger, including inside modal dialogs. */
export function CustomSelect({ id, value, options, onChange, disabled = false, className = '', placeholder = 'Выберите…', ...aria }: CustomSelectProps) {
  const generatedId = useId()
  const triggerId = id || generatedId
  const listId = generatedId + '-listbox'
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const search = useRef({ text: '', at: 0 })
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' })
  const reducedMotion = useReducedMotion()
  const selected = options.find(option => option.value === value)
  const expanded = open && !disabled && options.length > 0

  useEffect(() => { if (disabled || !options.length) setOpen(false) }, [disabled, options.length])

  function show(last = false) {
    // Fieldset disabling is inherited by the button without a disabled prop.
    if (!trigger.current || trigger.current.matches(':disabled') || !options.length) return
    const selectedIndex = options.findIndex(option => option.value === value && !option.disabled)
    const first = options.findIndex(option => !option.disabled)
    const lastIndex = options.reduce((lastEnabled, option, index) => option.disabled ? lastEnabled : index, -1)
    setActive(selectedIndex >= 0 ? selectedIndex : last ? lastIndex : first)
    setOpen(true)
  }

  function choose(index: number) {
    const option = options[index]
    if (!option || option.disabled || trigger.current?.matches(':disabled')) return
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
    if (option.value !== value) onChange(option.value)
  }

  useLayoutEffect(() => {
    if (!expanded) return
    function place() {
      const button = trigger.current
      if (!button || button.matches(':disabled') || !button.getClientRects().length) { setOpen(false); return }
      const rect = button.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom - 16
      const above = rect.top - 16
      const upwards = below < Math.min(288, options.length * 36 + 12) && above > below
      const maxHeight = Math.max(44, Math.min(288, upwards ? above : below))
      const width = Math.min(Math.max(rect.width, 180), window.innerWidth - 16)
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), width, maxHeight,
        ...(upwards ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        transformOrigin: upwards ? 'bottom center' : 'top center',
      })
    }
    place()
    const observer = new ResizeObserver(place)
    if (trigger.current) observer.observe(trigger.current)
    window.addEventListener('resize', place)
    // Capture ancestor scroll events, but leave scrolling inside the menu alone.
    const scroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) place() }
    document.addEventListener('scroll', scroll, true)
    return () => { observer.disconnect(); window.removeEventListener('resize', place); document.removeEventListener('scroll', scroll, true) }
  }, [expanded, options.length])

  useEffect(() => {
    if (!expanded) return
    const outside = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Close this popup first; a surrounding dialog must stay open.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    const blur = () => setOpen(false)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('blur', blur)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape, true); window.removeEventListener('blur', blur) }
  }, [expanded])

  useEffect(() => {
    if (expanded && active >= 0) document.getElementById(listId + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [expanded, active, listId])

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Tab') { setOpen(false); return }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      if (!expanded) {
        show(event.key === 'ArrowUp' || event.key === 'End')
        if (event.key === 'Home') setActive(options.findIndex(option => !option.disabled))
        if (event.key === 'End') setActive(options.reduce((lastEnabled, option, index) => option.disabled ? lastEnabled : index, -1))
        return
      }
      const enabled = options.flatMap((option, index) => option.disabled ? [] : [index])
      const current = enabled.indexOf(active)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length
      setActive(enabled[next] ?? -1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (expanded) choose(active)
      else show()
    } else if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      const now = Date.now()
      const typed = (now - search.current.at < 700 ? search.current.text : '') + event.key.toLocaleLowerCase()
      search.current = { text: typed, at: now }
      const start = expanded ? active : options.findIndex(option => option.value === value)
      const match = Array.from({ length: options.length }, (_, offset) => (Math.max(start, -1) + offset + 1) % options.length)
        .find(index => !options[index].disabled && options[index].label.toLocaleLowerCase().startsWith(typed))
      if (match !== undefined) { setActive(match); setOpen(true) }
    }
  }

  return <span className="custom-select">
    <button {...aria} id={triggerId} type="button" ref={trigger} className={'custom-select-trigger ' + className}
      role="combobox" aria-haspopup="listbox" aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded && active >= 0 ? listId + '-' + active : undefined} disabled={disabled}
      onKeyDown={onKeyDown} onClick={() => expanded ? setOpen(false) : show()} onBlur={() => setOpen(false)}>
      <span className="custom-select-value">{selected?.label ?? placeholder}</span>
      <ChevronDown size={15} aria-hidden="true" className={'custom-select-chevron' + (expanded ? ' is-open' : '')} />
    </button>
    {createPortal(<AnimatePresence>
      {expanded && <motion.div ref={menu} id={listId} role="listbox" className="custom-select-menu" style={position}
        aria-label={aria['aria-label']} aria-labelledby={aria['aria-labelledby'] || (!aria['aria-label'] ? triggerId : undefined)}
        initial={{ opacity: 0, scale: reducedMotion ? 1 : .97, y: reducedMotion ? 0 : -5 }}
        animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: reducedMotion ? 1 : .97, y: reducedMotion ? 0 : -4 }}
        transition={{ duration: reducedMotion ? 0 : .14, ease: 'easeOut' }}
        onPointerDown={event => event.preventDefault()}>
        {options.map((option, index) => <div key={option.value} id={listId + '-' + index} role="option"
          aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
          className={'custom-select-option' + (option.value === value ? ' is-selected' : '') + (index === active ? ' is-active' : '')}
          onPointerMove={() => { if (!option.disabled) setActive(index) }} onClick={() => choose(index)}>
          <span>{option.label}</span>{option.value === value && <Check size={16} aria-hidden="true" />}
        </div>)}
      </motion.div>}
    </AnimatePresence>, document.body)}
  </span>
}
