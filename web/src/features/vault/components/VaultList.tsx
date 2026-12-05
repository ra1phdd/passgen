import React, { useRef } from 'react'
import { KeyRound } from 'lucide-react'
import type { VaultItem } from '../hooks/useVault'

interface VaultListProps {
  items: VaultItem[]
  selectedId: string | null
  onSelect: (item: VaultItem, revealDetails?: boolean) => boolean | void
}

export function VaultList({ items, selectedId, onSelect }: VaultListProps) {
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())

  const handleArrow = (event: React.KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    const next = items[(index + direction + items.length) % items.length]
    if (onSelect(next) !== false) rowRefs.current.get(next.id)?.focus()
  }

  return (
    <ul className="item-list" role="list" aria-label="Записи хранилища">
      {items.map((item, index) => (
        <li key={item.id}>
          <button
            ref={(element) => {
              if (element) rowRefs.current.set(item.id, element)
              else rowRefs.current.delete(item.id)
            }}
            type="button"
            className={`item-row${selectedId === item.id ? ' selected' : ''}`}
            aria-pressed={selectedId === item.id}
            onKeyDown={(event) => handleArrow(event, index)}
            onClick={(event) => onSelect(item, event.detail > 0)}
          >
            <span className="domain-icon" aria-hidden="true">{item.domain[0]?.toUpperCase()}</span>
            <span className="item-copy">
              <strong>{item.domain}</strong>
              <small>{item.account}</small>
            </span>
            <span className="item-length">{item.rules.length}</span>
            <KeyRound size={15} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  )
}
