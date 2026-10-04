import React, { useState, useEffect } from 'react'
import { KeyRound, ArrowRight, Check, Trash2, Copy, X } from 'lucide-react'
import { type PasswordRules } from '../../../generator'
import { usePasswordGeneration } from '../hooks/usePasswordGeneration'
import type { VaultItem } from '../hooks/useVault'
import { useToastContext } from '../../../shared/context/ToastContext'
import { SpoilerParticles } from './SpoilerParticles'

interface DetailPanelProps {
  selected: VaultItem | null
  vaultKey: Uint8Array | null
  rules: PasswordRules
  onRulesChange: (rules: Partial<PasswordRules>) => void
  onSaveRules: () => void
  onDelete: () => void
  onGenerate: () => void
  rulesChanged: boolean
}

export function DetailPanel({
  selected,
  vaultKey,
  rules,
  onRulesChange,
  onSaveRules,
  onDelete,
  onGenerate,
  rulesChanged,
}: DetailPanelProps) {
  const toast = useToastContext()
  const [showAdvanced, setShowAdvanced] = useState(false)

  const handlePasswordGenerated = () => {
    toast.success('Пароль сгенерирован', {
      message: 'Нажмите на пароль, чтобы показать его',
      duration: 3000,
    })
  }

  const { secret, secretVisible, copied, copySecret, toggleSecretVisible, closeSecret, generate } =
    usePasswordGeneration(vaultKey, selected, rules, handlePasswordGenerated)

  // Handle Enter key to generate password
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept Enter if user is typing in an input field
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
        return
      }

      if (e.key === 'Enter' && selected && !secret) {
        e.preventDefault()
        generate()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selected, secret, generate])

  if (!selected) {
    return (
      <article className="detail-panel">
        <div className="detail-empty">
          <KeyRound size={27} />
          <p>Выберите запись</p>
        </div>
      </article>
    )
  }

  return (
    <article className="detail-panel">
      <div className="detail-head">
        <div>
          <h2>{selected.domain}</h2>
          <p className="muted">{selected.account}</p>
        </div>
        <button className="icon-button danger" title="Удалить" onClick={onDelete}>
          <Trash2 size={16} />
        </button>
      </div>

      <div className="rule-summary">
        <span>{rules.length} символов</span>
        <span>Буквы</span>
        {rules.digits && <span>Цифры</span>}
        {rules.symbols && <span>Спецсимволы</span>}
      </div>

      <button className="advanced-toggle" onClick={() => setShowAdvanced((v) => !v)}>
        <span>Правила</span>
        <span>{showAdvanced ? '−' : '+'}</span>
      </button>

      {showAdvanced && (
        <div className="create-rules">
          <label>
            Длина
            <input
              type="number"
              min="6"
              max="128"
              value={rules.length}
              onChange={(e) => onRulesChange({ length: Number(e.target.value) })}
            />
          </label>
          <label className="switch-label">
            Цифры
            <input
              type="checkbox"
              checked={rules.digits}
              onChange={(e) => onRulesChange({ digits: e.target.checked })}
            />
            <span className="switch" />
          </label>
          <label className="switch-label">
            Спецсимволы
            <input
              type="checkbox"
              checked={rules.symbols}
              onChange={(e) => onRulesChange({ symbols: e.target.checked })}
            />
            <span className="switch" />
          </label>
        </div>
      )}

      {secret ? (
        <>
          <div className="secret-box">
            <code className={secretVisible ? 'revealed' : ''} onClick={toggleSecretVisible}>
              {!secretVisible && <SpoilerParticles revealed={secretVisible} />}
              {secret}
            </code>
            <button className="icon-button" title="Скопировать" onClick={copySecret}>
              <Copy size={16} />
            </button>
            <button className="icon-button" title="Скрыть" onClick={closeSecret}>
              <X size={16} />
            </button>
            {copied && <div className="copy-toast">Скопировано</div>}
          </div>
          <div className="detail-foot">
            <span>
              <Check size={14} />
              Сгенерирован
            </span>
            {rulesChanged && (
              <button className="text-button save-rules-action" onClick={onSaveRules}>
                Сохранить изменения
              </button>
            )}
          </div>
        </>
      ) : (
        <button className="generate-button" onClick={generate}>
          <span>
            <KeyRound size={16} />
            Сгенерировать
          </span>
          <ArrowRight size={16} />
        </button>
      )}
    </article>
  )
}
