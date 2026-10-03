import React from 'react'
import { ArrowRight, Check, Copy, KeyRound, Trash2, X } from 'lucide-react'
import { Button } from './Button'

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

interface Rules {
  length: number
  digits: boolean
  symbols: boolean
}

interface DetailPanelProps {
  item: Item | null
  rules: Rules
  secret: string
  showAdvanced: boolean
  onToggleAdvanced: () => void
  onUpdateRules: (change: Partial<Rules>) => void
  onGenerate: () => void
  onCopySecret: () => void
  onCloseSecret: () => void
  onRemove: (item: Item) => void
  renderRuleEditor: (value: Rules, onChange: (change: Partial<Rules>) => void) => React.ReactNode
}

export function DetailPanel({
  item,
  rules,
  secret,
  showAdvanced,
  onToggleAdvanced,
  onUpdateRules,
  onGenerate,
  onCopySecret,
  onCloseSecret,
  onRemove,
  renderRuleEditor
}: DetailPanelProps) {
  if (!item) {
    return (
      <article className="detail-panel">
        <div className="detail-empty">
          <KeyRound size={27} />
          <p>
            Выберите связку,
            <br />
            чтобы сгенерировать пароль.
          </p>
        </div>
      </article>
    )
  }

  return (
    <article className="detail-panel">
      <div className="detail-head">
        <div>
          <h2>{item.domain}</h2>
          <p className="muted">{item.account}</p>
        </div>
        <Button
          variant="icon"
          danger
          title="Удалить связку"
          onClick={() => onRemove(item)}
        >
          <Trash2 size={16} />
        </Button>
      </div>

      <div className="rule-summary">
        <span>{rules.length} символов</span>
        <span>Буквы</span>
        {rules.digits && <span>Цифры</span>}
        {rules.symbols && <span>Спецсимволы</span>}
      </div>

      <button className="advanced-toggle" onClick={onToggleAdvanced}>
        <span>Правила домена</span>
        <span>{showAdvanced ? '−' : '+'}</span>
      </button>

      {showAdvanced && renderRuleEditor(rules, onUpdateRules)}

      {secret ? (
        <>
          <div className="secret-box">
            <code>{secret}</code>
            <Button variant="icon" title="Скопировать пароль" onClick={onCopySecret}>
              <Copy size={16} />
            </Button>
            <Button variant="icon" title="Скрыть пароль" onClick={onCloseSecret}>
              <X size={16} />
            </Button>
          </div>
          <div className="detail-foot">
            <span>
              <Check size={14} />
              Сгенерирован в этом браузере
            </span>
            <Button variant="text" onClick={onGenerate}>
              Сгенерировать снова
            </Button>
          </div>
        </>
      ) : (
        <button className="generate-button" onClick={onGenerate}>
          <span>
            <KeyRound size={16} />
            Сгенерировать пароль
          </span>
          <ArrowRight size={16} />
        </button>
      )}
    </article>
  )
}
