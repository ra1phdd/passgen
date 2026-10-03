import React from 'react'
import { ArrowRight } from 'lucide-react'
import { Button, Input, Modal } from './index'

interface Rules {
  length: number
  digits: boolean
  symbols: boolean
}

interface CreatePasswordModalProps {
  isOpen: boolean
  domain: string
  account: string
  rules: Rules
  showAdvanced: boolean
  onClose: () => void
  onDomainChange: (value: string) => void
  onAccountChange: (value: string) => void
  onToggleAdvanced: () => void
  onUpdateRules: (change: Partial<Rules>) => void
  onSubmit: (event: React.FormEvent) => void
  renderRuleEditor: (value: Rules, onChange: (change: Partial<Rules>) => void) => React.ReactNode
}

export function CreatePasswordModal({
  isOpen,
  domain,
  account,
  rules,
  showAdvanced,
  onClose,
  onDomainChange,
  onAccountChange,
  onToggleAdvanced,
  onUpdateRules,
  onSubmit,
  renderRuleEditor
}: CreatePasswordModalProps) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Новая связка"
      description="Пароль будет создан сразу после сохранения."
      className="create-modal"
    >
      <form onSubmit={onSubmit}>
        <Input
          label="Домен"
          autoFocus
          placeholder="example.com"
          value={domain}
          onChange={(event) => onDomainChange(event.target.value)}
        />
        <Input
          label="Идентификатор аккаунта"
          placeholder="username или подпись"
          value={account}
          onChange={(event) => onAccountChange(event.target.value)}
        />
        <button
          type="button"
          className="advanced-toggle"
          onClick={onToggleAdvanced}
        >
          <span>Дополнительно</span>
          <span>{showAdvanced ? '−' : '+'}</span>
        </button>
        {showAdvanced && renderRuleEditor(rules, onUpdateRules)}
        <Button variant="primary" type="submit">
          Создать пароль <ArrowRight size={16} />
        </Button>
      </form>
    </Modal>
  )
}
