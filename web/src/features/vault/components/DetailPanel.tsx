import React, { useState, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { KeyRound, ArrowRight, Check, Trash2, Copy, X } from 'lucide-react'
import { type PasswordRules } from '../../../generator'
import { isValidPasswordLength, PASSWORD_LENGTH_MIN, PASSWORD_LENGTH_MAX, usePasswordGeneration } from '../hooks/usePasswordGeneration'
import type { VaultItem } from '../hooks/useVault'
import { useToastContext } from '../../../shared/context/ToastContext'
import { SpoilerParticles } from './SpoilerParticles'

interface DetailPanelProps {
  selected: VaultItem | null
  vaultKey: Uint8Array | null
  rules: PasswordRules
  onRulesChange: (rules: Partial<PasswordRules>) => void
  onSaveRules: () => void
  savingRules?: boolean
  onDelete: () => void
  deleteDisabled?: boolean
  onGenerate: () => void
  rulesChanged: boolean
}

export function DetailPanel({
  selected,
  vaultKey,
  rules,
  onRulesChange,
  onSaveRules,
  savingRules = false,
  onDelete,
  deleteDisabled = false,
  onGenerate,
  rulesChanged,
}: DetailPanelProps) {
  const toast = useToastContext()
  const [showAdvanced, setShowAdvanced] = useState(false)
  const lengthHintId = useId()
  const validLength = isValidPasswordLength(rules.length)
  const revealRef = useRef<HTMLButtonElement>(null)
  const generateRef = useRef<HTMLButtonElement>(null)
  const focusAfterAction = useRef<{ itemId: string; target: 'reveal' | 'generate' } | null>(null)

  const handlePasswordGenerated = () => {
    toast.success('Пароль сгенерирован', {
      message: 'Нажмите на пароль, чтобы показать его',
      duration: 3000,
    })
  }

  const handleCopySecret = async () => {
    if (rulesChanged) return
    try {
      await copySecret()
    } catch {
      toast.error('Не удалось скопировать пароль', {
        message: 'Проверьте разрешение на доступ к буферу обмена.',
        duration: 4000,
      })
    }
  }

  const { secret, secretVisible, copied, error: generationError, generating, canGenerate, copySecret, toggleSecretVisible, closeSecret, generate } =
    usePasswordGeneration(vaultKey, selected, rules, handlePasswordGenerated)
  const legacyLength = !validLength && canGenerate
  const displayLength = validLength ? rules.length : legacyLength ? secret.length : 0

  useLayoutEffect(() => {
    const request = focusAfterAction.current
    if (!request) return
    if (request.itemId !== selected?.id) {
      focusAfterAction.current = null
      return
    }
    if (request.target === 'reveal' && !secret && generating) return
    focusAfterAction.current = null
    if (request.target === 'reveal' && secret) revealRef.current?.focus()
    if (request.target === 'generate') generateRef.current?.focus()
  }, [selected?.id, secret, generating, generationError])

  // Handle Enter key to generate password
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept Enter if user is typing in an input field
      const target = e.target as HTMLElement
      if (
        target.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"]')
      ) {
        return
      }

      if (e.key === 'Enter' && selected && !secret && !generating && canGenerate) {
        e.preventDefault()
        generate()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selected, secret, generate, generating, canGenerate])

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
        <button className="icon-button danger" title="Удалить" aria-label="Удалить запись" onClick={onDelete} disabled={deleteDisabled}>
          <Trash2 size={16} />
        </button>
      </div>

      <div className="rule-summary">
        {displayLength > 0 && <span>{displayLength} символов</span>}
        <span>Буквы</span>
        {rules.digits && <span>Цифры</span>}
        {rules.symbols && <span>Спецсимволы</span>}
      </div>
      {legacyLength && (
        <p className="rule-feedback">Сохранённые правила содержат дробную длину. Пароль не изменён.</p>
      )}

      <button
        className="advanced-toggle"
        type="button"
        aria-expanded={showAdvanced}
        aria-controls="detail-rules-editor"
        onClick={() => setShowAdvanced((v) => !v)}
      >
        <span>Правила</span>
        <span>{showAdvanced ? '−' : '+'}</span>
      </button>

      {showAdvanced && (
        <div className="create-rules" id="detail-rules-editor">
          <label>
            Длина
            <input
              type="number"
              min={PASSWORD_LENGTH_MIN}
              max={PASSWORD_LENGTH_MAX}
              step={1}
              value={Number.isFinite(rules.length) ? rules.length : ''}
              aria-invalid={!validLength || undefined}
              aria-describedby={lengthHintId}
              onChange={(e) => onRulesChange({ length: e.target.valueAsNumber })}
            />
          </label>
          <p id={lengthHintId} className={validLength ? 'rule-feedback' : 'rule-feedback error'}>
            Целое число от {PASSWORD_LENGTH_MIN} до {PASSWORD_LENGTH_MAX}.
          </p>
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
            <button
              ref={revealRef}
              type="button"
              className={`secret-reveal${secretVisible ? ' revealed' : ''}`}
              aria-label={secretVisible ? 'Скрыть пароль' : 'Показать пароль'}
              aria-expanded={secretVisible}
              onClick={toggleSecretVisible}
            >
              {!secretVisible && <SpoilerParticles revealed={secretVisible} />}
              {secret}
            </button>
            <button className="icon-button" title="Скопировать" aria-label="Скопировать пароль" onClick={handleCopySecret} disabled={rulesChanged}>
              <Copy size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              title="Закрыть результат"
              aria-label="Закрыть результат"
              onClick={() => {
                focusAfterAction.current = { itemId: selected.id, target: 'generate' }
                closeSecret()
              }}
            >
              <X size={16} />
            </button>
            {copied && <div className="copy-toast" role="status">Скопировано</div>}
          </div>
          {rulesChanged && (
            <p className="rule-feedback">Предпросмотр. Сохраните правила, чтобы скопировать пароль.</p>
          )}
        </>
      ) : (
        <>
          {generationError && <p className="error" role="alert">{generationError}</p>}
          <button
            ref={generateRef}
            type="button"
            className="generate-button"
            disabled={!canGenerate}
            aria-disabled={generating || undefined}
            onBlur={() => { focusAfterAction.current = null }}
            onClick={() => {
              if (generating || !canGenerate) return
              focusAfterAction.current = { itemId: selected.id, target: 'reveal' }
              void generate()
            }}
          >
            <span>
              <KeyRound size={16} />
              {generating ? 'Генерируем...' : 'Сгенерировать'}
            </span>
            <ArrowRight size={16} />
          </button>
        </>
      )}
      {(secret || rulesChanged) && (
        <div className="detail-foot">
          {secret && !rulesChanged && <span><Check size={14} />Сгенерирован</span>}
          {rulesChanged && (
            <button type="button" className="text-button save-rules-action" onClick={onSaveRules} disabled={savingRules || !validLength}>
              {savingRules ? 'Сохраняем...' : 'Сохранить изменения'}
            </button>
          )}
        </div>
      )}
    </article>
  )
}
