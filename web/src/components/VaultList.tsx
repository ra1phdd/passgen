import React from 'react'
import { KeyRound } from 'lucide-react'

interface Item {
  id: string
  domain: string
  account: string
  rules: {
    length: number
    digits: boolean
    symbols: boolean
  }
}

interface VaultListProps {
  items: Item[]
  selectedId: string | null
  onSelectItem: (item: Item) => void
}

export function VaultList({ items, selectedId, onSelectItem }: VaultListProps) {
  return (
    <div className="item-list">
      {items.map((item) => (
        <button
          key={item.id}
          className={`item-row${selectedId === item.id ? ' selected' : ''}`}
          onClick={() => onSelectItem(item)}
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
