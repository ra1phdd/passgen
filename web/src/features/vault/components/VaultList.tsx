import React, { useRef, useState } from 'react'
import { Asterisk, Binary } from 'lucide-react'
import type { VaultItem } from '../hooks/useVault'

interface VaultListProps {
  items: VaultItem[]
  selectedId: string | null
  onSelect: (item: VaultItem, revealDetails?: boolean) => boolean | void
}

const rowsPerPage = 64

export function VaultList({ items, selectedId, onSelect }: VaultListProps) {
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  const [page, setPage] = useState(0)
  const lastPage = Math.max(0, Math.ceil(items.length / rowsPerPage) - 1)
  const currentPage = Math.min(page, lastPage)
  const visible = items.slice(currentPage * rowsPerPage, (currentPage + 1) * rowsPerPage)

  const handleArrow = (event: React.KeyboardEvent, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!direction) return
    event.preventDefault()
    const next = visible[(index + direction + visible.length) % visible.length]
    if (onSelect(next) !== false) rowRefs.current.get(next.id)?.focus()
  }

  return (
    <div>
      <ul className="item-list" role="list" aria-label="Записи хранилища">
        {visible.map((item, index) => (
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
                {'savedPassword' in item && <span className="saved-record-badge">Сохранённый · только чтение</span>}
              </span>
              {!('savedPassword' in item) && <span className="item-rules" role="img"
                aria-label={`Длина: ${item.rules.length}${item.rules.digits ? ', цифры' : ''}${item.rules.symbols ? ', спецсимволы' : ''}`}>
                <span className="item-length" title="Длина пароля">{item.rules.length}</span>
                {item.rules.digits && <span className="item-rule-digits" title="Цифры"><Binary size={15} aria-hidden="true" /></span>}
                {item.rules.symbols && <span className="item-rule-symbols" title="Спецсимволы"><Asterisk size={15} aria-hidden="true" /></span>}
              </span>}
            </button>
          </li>
        ))}
      </ul>
      {lastPage > 0 && (
        <nav className="vault-pagination" aria-label="Страницы записей">
          <button type="button" className="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Предыдущая страница</button>
          <span role="status">{currentPage + 1} / {lastPage + 1}</span>
          <button type="button" className="secondary" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Следующая страница</button>
        </nav>
      )}
    </div>
  )
}
