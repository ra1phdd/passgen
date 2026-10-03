import React from 'react'
import { Switch } from './components'

interface PasswordRules {
  length: number
  digits: boolean
  symbols: boolean
}

interface RuleEditorProps {
  rules: PasswordRules
  onChange: (change: Partial<PasswordRules>) => void
}

export function RuleEditor({ rules, onChange }: RuleEditorProps) {
  return (
    <div className="create-rules">
      <label>
        Длина
        <input
          type="number"
          min="6"
          max="128"
          value={rules.length}
          onChange={(event) => onChange({ length: Number(event.target.value) })}
        />
      </label>
      <Switch
        checked={rules.digits}
        onChange={(digits) => onChange({ digits })}
        label="Цифры"
      />
      <Switch
        checked={rules.symbols}
        onChange={(symbols) => onChange({ symbols })}
        label="Спецсимволы"
      />
    </div>
  )
}
