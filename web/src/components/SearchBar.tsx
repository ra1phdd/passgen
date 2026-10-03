import React from 'react'
import { Search } from 'lucide-react'

interface SearchBarProps {
  query: string
  onQueryChange: (value: string) => void
}

export function SearchBar({ query, onQueryChange }: SearchBarProps) {
  return (
    <div className="toolbar">
      <label className="search">
        <Search size={16} />
        <input
          aria-label="Поиск связки"
          placeholder="Поиск по домену или аккаунту"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </label>
    </div>
  )
}
