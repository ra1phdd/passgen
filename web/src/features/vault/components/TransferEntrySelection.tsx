import React from 'react'

export type TransferEntry = { id: string; domain: string; account: string; saved?: boolean }
const PAGE_SIZE = 50

interface TransferEntrySelectionProps {
  entries: readonly TransferEntry[]
  selectedIds: ReadonlySet<string>
  disabled: boolean
  onChange: (selectedIds: ReadonlySet<string>) => void
}

export function TransferEntrySelection({ entries, selectedIds, disabled, onChange }: TransferEntrySelectionProps) {
  const [page, setPage] = React.useState(0)
  const pageCount = Math.max(1, Math.ceil(entries.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const offset = currentPage * PAGE_SIZE
  const listRef = React.useRef<HTMLUListElement>(null)
  const focusPage = React.useRef(false)

  React.useLayoutEffect(() => {
    if (!focusPage.current) return
    focusPage.current = false
    const list = listRef.current
    if (!list) return
    list.scrollTop = 0
    list.querySelector('input')?.focus()
  }, [currentPage])

  return (
    <fieldset className="vault-transfer-entries" tabIndex={-1} disabled={disabled}>
      <legend>Записи</legend>
      {entries.length === 0 ? <p className="muted">Нет доступных записей.</p> : <>
        <div className="vault-transfer-entry-actions">
          <button type="button" className="secondary" onClick={() => onChange(new Set(entries.map(({ id }) => id)))}>Выбрать все</button>
          <button type="button" className="secondary" onClick={() => onChange(new Set())}>Снять выбор</button>
          <span aria-live="polite">Выбрано: {selectedIds.size} из {entries.length}</span>
        </div>
        {pageCount > 1 && <div className="vault-transfer-entry-actions" role="group" aria-label="Страницы списка записей">
          <button type="button" className="secondary" disabled={currentPage === 0} onClick={() => { focusPage.current = true; setPage(currentPage - 1) }}>Назад</button>
          <button type="button" className="secondary" disabled={currentPage + 1 === pageCount} onClick={() => { focusPage.current = true; setPage(currentPage + 1) }}>Далее</button>
          <span aria-live="polite">Страница {currentPage + 1} из {pageCount}</span>
        </div>}
        <ul className="vault-transfer-entry-list" ref={listRef}>
          {entries.slice(offset, offset + PAGE_SIZE).map(({ id, domain, account, saved }) => (
            <li key={id}>
              <label>
                <input type="checkbox" checked={selectedIds.has(id)} onChange={(event) => {
                  const next = new Set(selectedIds)
                  if (event.target.checked) next.add(id)
                  else next.delete(id)
                  onChange(next)
                }} />
                <span className="vault-transfer-entry-name"><bdi>{domain}</bdi> · <bdi>{account}</bdi></span>
                {saved && <span className="muted">Сохранённый пароль</span>}
              </label>
            </li>
          ))}
        </ul>
      </>}
    </fieldset>
  )
}
