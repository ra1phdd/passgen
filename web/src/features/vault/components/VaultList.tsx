import React, { useEffect, useRef } from 'react'
import { KeyRound } from 'lucide-react'
import type { VaultItem } from '../hooks/useVault'

interface VaultListProps {
  items: VaultItem[]
  selectedId: string | null
  onSelect: (item: VaultItem) => void
}

export function VaultList({ items, selectedId, onSelect }: VaultListProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const selectedIndex = items.findIndex((item) => item.id === selectedId)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!items.length) return

      // Don't intercept arrows if user is typing in an input field
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
        return
      }

      // Arrow navigation
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const nextIndex = selectedIndex < items.length - 1 ? selectedIndex + 1 : 0
        onSelect(items[nextIndex])
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const prevIndex = selectedIndex > 0 ? selectedIndex - 1 : items.length - 1
        onSelect(items[prevIndex])
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [items, selectedIndex, onSelect])

  return (
    <div className="item-list" ref={listRef}>
      {items.map((item) => (
        <button
          key={item.id}
          className={`item-row${selectedId === item.id ? ' selected' : ''}`}
          onClick={() => onSelect(item)}
        >
          <span className="domain-icon">{item.domain[0]?.toUpperCase()}</span>
          <span className="item-copy">
            <strong>{item.domain}</strong>
            <small>{item.account}</small>
          </span>
          <span className="item-length">{item.rules.length}</span>
          <KeyRound size={15} />
        </button>
      ))}
    </div>
  )
}
