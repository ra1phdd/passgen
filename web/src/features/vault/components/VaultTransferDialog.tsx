import React from 'react'
import { ChevronDown, X } from 'lucide-react'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'
import { MAX_BACKUP_SIZE } from '../transfer/vaultBackup'
import '../styles/transfer.scss'

type TransferFormat = 'txt' | 'csv' | 'json'
type ImportResult = { added: number; skipped: number; conflicts: number }

interface VaultTransferDialogProps {
  onClose: () => void
  exportPasswords: (options: { format: TransferFormat; archivePassword?: string }, signal: AbortSignal) => Promise<void>
  exportBackup: (signal: AbortSignal) => Promise<void>
  importBackup: (options: { file: File; master: string }, signal: AbortSignal) => Promise<ImportResult>
}

export function VaultTransferDialog({ onClose, exportPasswords, exportBackup, importBackup }: VaultTransferDialogProps) {
  const dialogRef = useFocusTrap<HTMLDivElement>()
  const formatLabelID = React.useId()
  const task = React.useRef<AbortController | null>(null)
  const [mode, setMode] = React.useState<'export' | 'backup' | 'import'>('export')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const [error, setError] = React.useState('')
  const [format, setFormat] = React.useState<TransferFormat>('csv')
  const [zip, setZip] = React.useState(false)
  const [plainConsent, setPlainConsent] = React.useState(false)
  const [zipPassword, setZipPassword] = React.useState('')
  const [zipRepeat, setZipRepeat] = React.useState('')
  const [file, setFile] = React.useState<File | null>(null)
  const [master, setMaster] = React.useState('')
  const exportReady = zip ? zipPassword.length >= 12 && zipPassword === zipRepeat : plainConsent
  const idleLabel = mode === 'export' ? 'Скачать пароли' : mode === 'backup' ? 'Скачать .passgen' : 'Восстановить записи'
  const progress = busy ? (mode === 'import' ? 'Восстанавливаем…' : 'Готовим файл…') : message
  const submitDisabled = busy || (mode === 'export' && !exportReady) || (mode === 'backup' && !!message) || (mode === 'import' && (!file || !master))

  React.useEffect(() => () => task.current?.abort(), [])
  React.useEffect(() => {
    if (!message || mode === 'import') return
    const timer = setTimeout(() => setMessage(''), 2_500)
    return () => clearTimeout(timer)
  }, [message, mode])

  function choose(mode: 'export' | 'backup' | 'import') {
    setMode(mode)
    setMessage('')
    setError('')
    setPlainConsent(false)
    setFile(null)
    setMaster('')
    setZipPassword('')
    setZipRepeat('')
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (task.current || (mode === 'export' && !exportReady) || (mode === 'import' && (!file || !master))) return
    const controller = new AbortController()
    task.current = controller
    const { signal } = controller
    setBusy(true)
    setMessage('')
    setError('')
    setZipPassword('')
    setZipRepeat('')
    setMaster('')
    try {
      let success = 'Готово!'
      if (mode === 'export') await exportPasswords({ format, archivePassword: zip ? zipPassword : undefined }, signal)
      else if (mode === 'backup') await exportBackup(signal)
      else if (file) {
        const { added, skipped, conflicts } = await importBackup({ file, master }, signal)
        success = `Добавлено: ${added}. Пропущено: ${skipped}. Конфликтов: ${conflicts}. Существующие записи не перезаписаны.`
      }
      if (!signal.aborted) {
        setPlainConsent(false)
        setMessage(success)
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'Операцию не удалось завершить.')
    } finally {
      if (task.current === controller) task.current = null
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <div className="overlay" role="presentation">
      <div className="modal vault-transfer" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="vault-transfer-title" tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape' && !task.current) onClose() }}>
        <div className="modal-heading">
          <h2 id="vault-transfer-title">Импорт и экспорт</h2>
          <button type="button" className="icon-button modal-close" aria-label="Закрыть импорт и экспорт" disabled={busy} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="admin-tabs" role="group" aria-label="Действие с хранилищем">
          <button type="button" className={mode === 'export' ? 'active' : undefined} aria-pressed={mode === 'export'} disabled={busy} onClick={() => choose('export')}>Пароли</button>
          <button type="button" className={mode === 'backup' ? 'active' : undefined} aria-pressed={mode === 'backup'} disabled={busy} onClick={() => choose('backup')}>Копия .passgen</button>
          <button type="button" className={mode === 'import' ? 'active' : undefined} aria-pressed={mode === 'import'} disabled={busy} onClick={() => choose('import')}>Импорт .passgen</button>
        </div>
        <form onSubmit={submit} aria-busy={busy}>
          {mode === 'export' ? <>
            <label><span id={formatLabelID}>Формат</span>
              <span className="vault-transfer-select">
                <select aria-labelledby={formatLabelID} value={format} disabled={busy} onChange={(event) => { setFormat(event.target.value as TransferFormat); setPlainConsent(false); setMessage('') }}>
                  <option value="csv">CSV</option><option value="txt">TXT</option><option value="json">JSON</option>
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </label>
            <label className="switch-label">Защитить паролем (AES ZIP)
              <input type="checkbox" name="encrypt-zip" disabled={busy} checked={zip} onChange={(event) => {
                setZip(event.target.checked); setPlainConsent(false); setZipPassword(''); setZipRepeat(''); setMessage('')
              }} /><span className="switch" />
            </label>
            {zip ? <div className="vault-transfer-passwords">
              <p className="muted">Выберите отдельный длинный и уникальный пароль (от 12 символов). Для открытия нужен архиватор с поддержкой AES ZIP.</p>
              <label>Пароль архива<input name="zip-password" type="password" autoComplete="new-password" maxLength={1024} disabled={busy} value={zipPassword} onChange={(event) => { setZipPassword(event.target.value); setMessage('') }} /></label>
              <label>Повторите пароль архива<input name="zip-repeat" type="password" autoComplete="new-password" maxLength={1024} disabled={busy} value={zipRepeat} onChange={(event) => { setZipRepeat(event.target.value); setMessage('') }} /></label>
            </div> : <>
              <p className="muted">Файл содержит все пароли в открытом виде. Любой, кто получит файл, сможет их прочитать.{format === 'csv' && ' Импортируйте CSV в менеджер паролей, не открывайте его в таблицах.'}</p>
              <label className="switch-label">Я понимаю риск открытого файла
                <input type="checkbox" name="allow-plaintext" disabled={busy} checked={plainConsent} onChange={(event) => { setPlainConsent(event.target.checked); setMessage('') }} /><span className="switch" />
              </label>
            </>}
          </> : mode === 'backup' ? <>
            <p className="muted">Зашифрованная копия записей и правил. Не содержит мастер-пароль, готовые пароли или ключ хранилища. Открывается только в исходном хранилище.</p>
          </> : <>
            <p className="muted">Выберите резервную копию исходного хранилища. Добавятся только отсутствующие записи; существующие записи не перезаписываются.</p>
            <label>Файл .passgen<input name="backup-file" type="file" accept=".passgen" disabled={busy} onChange={(event) => {
              const next = event.target.files?.[0] ?? null
              setMessage('')
              setError(next && next.size > MAX_BACKUP_SIZE ? 'Резервная копия слишком велика.' : '')
              setFile(next && next.size <= MAX_BACKUP_SIZE ? next : null)
            }} /></label>
            <label>Текущий мастер-пароль<input name="master" type="password" autoComplete="current-password" disabled={busy} value={master} onChange={(event) => { setMaster(event.target.value); setMessage('') }} /></label>
          </>}
          <button type="submit" className="primary vault-transfer-submit" data-complete={message ? '' : undefined} disabled={submitDisabled}>
            {progress || idleLabel}
          </button>
        </form>
        <span className="vault-transfer-status" role="status">{progress}</span>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
