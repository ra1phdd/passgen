import React from 'react'
import { ChevronDown, X } from 'lucide-react'
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap'
import { backupNeedsRecoveryKey, MAX_BACKUP_SIZE } from '../transfer/vaultBackup'
import { TransferEntrySelection, type TransferEntry } from './TransferEntrySelection'
import '../styles/transfer.scss'

export type { TransferEntry } from './TransferEntrySelection'

type TransferFormat = 'txt' | 'csv' | 'json'
type TransferMode = 'export' | 'import'
type ImportResult = { added: number; skipped: number; conflicts: number; duplicates: number }
type PreparedImport = {
  entries: readonly TransferEntry[]
  commit: (options: { master: string; selectedIds: ReadonlySet<string> }, signal: AbortSignal) => Promise<ImportResult>
}
type BackupSelection = { file: File; needsKey: boolean; token: object }

interface VaultTransferDialogProps {
  onClose: () => void
  entries: readonly TransferEntry[]
  exportPasswords: (options: { format: TransferFormat; archivePassword?: string; selectedIds: ReadonlySet<string> }, signal: AbortSignal) => Promise<void>
  exportBackup: (selectedIds: ReadonlySet<string>, signal: AbortSignal) => Promise<string>
  // Its signal is aborted on invalidation or successful commit, not when preparation resolves.
  prepareImport: (options: { file: File; recoveryKey?: string }, signal: AbortSignal) => Promise<PreparedImport>
}

export function VaultTransferDialog({ onClose, entries, exportPasswords, exportBackup, prepareImport }: VaultTransferDialogProps) {
  const dialogRef = useFocusTrap<HTMLDivElement>()
  const formatLabelID = React.useId()
  const task = React.useRef<AbortController | null>(null)
  // The preparation signal stays live through the preview so its owner can release data on abort.
  const previewTask = React.useRef<AbortController | null>(null)
  const fileSelection = React.useRef<object | null>(null)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const [mode, setMode] = React.useState<TransferMode>('export')
  const [busy, setBusy] = React.useState(false)
  const [opening, setOpening] = React.useState(false)
  const [message, setMessage] = React.useState('')
  const [error, setError] = React.useState('')
  const [format, setFormat] = React.useState<TransferFormat | 'passgen'>('passgen')
  const [zip, setZip] = React.useState(false)
  const [plainConsent, setPlainConsent] = React.useState(false)
  const [zipPassword, setZipPassword] = React.useState('')
  const [zipRepeat, setZipRepeat] = React.useState('')
  const [backup, setBackup] = React.useState<BackupSelection | null>(null)
  const [preview, setPreview] = React.useState<(PreparedImport & { backup: BackupSelection }) | null>(null)
  const [importIds, setImportIds] = React.useState<ReadonlySet<string>>(() => new Set())
  const [recoveryKey, setRecoveryKey] = React.useState('')
  const [issuedKey, setIssuedKey] = React.useState('')
  const [master, setMaster] = React.useState('')
  const [exportSelection, setExportSelection] = React.useState<ReadonlySet<string>>(() => new Set(entries.map(({ id }) => id)))
  const exportIds = React.useMemo(() => new Set(entries.filter(({ id }) => exportSelection.has(id)).map(({ id }) => id)), [entries, exportSelection])
  const isBackup = format === 'passgen'
  const exportReady = isBackup ? !issuedKey : zip ? zipPassword.length >= 12 && zipPassword === zipRepeat : plainConsent
  const idleLabel = mode === 'export' ? (isBackup ? 'Скачать .passgen' : 'Скачать пароли') : preview ? 'Восстановить записи' : 'Открыть архив'
  const progress = busy ? (mode === 'import' ? 'Восстанавливаем…' : 'Готовим файл…') : opening ? 'Открываем архив…' : ''
  const openReady = !!backup && (!backup.needsKey || /^[A-Za-z0-9_-]{43}$/.test(recoveryKey.trim()))
  const importReady = !!preview && !!master && importIds.size > 0
  const submitDisabled = busy || opening || (mode === 'export' ? exportIds.size === 0 || !exportReady : !(preview ? importReady : openReady))

  React.useLayoutEffect(() => () => {
    task.current?.abort()
    previewTask.current?.abort()
    fileSelection.current = null
  }, [])
  React.useLayoutEffect(() => {
    if (!preview) return
    const dialog = dialogRef.current
    const first = dialog?.querySelector<HTMLInputElement>('.vault-transfer-entry-list input')
    const group = dialog?.querySelector<HTMLFieldSetElement>('.vault-transfer-entries')
    const target = first ?? group
    target?.focus()
  }, [dialogRef, preview])
  React.useLayoutEffect(() => {
    if (mode !== 'import' || busy || opening || (!message && !error)) return
    const dialog = dialogRef.current
    if (preview) dialog?.querySelector<HTMLInputElement>('[name="master"]')?.focus()
    else {
      const next = dialog?.querySelector<HTMLElement>('[name="recovery-key"], button[type="submit"]:not(:disabled)')
      const target = next ?? fileInput.current
      target?.focus()
    }
  }, [busy, dialogRef, error, message, mode, opening, preview])
  React.useEffect(() => {
    if (!message || mode !== 'export' || isBackup) return
    const timer = setTimeout(() => setMessage(''), 2_500)
    return () => clearTimeout(timer)
  }, [message, mode, isBackup])

  function resetImport() {
    fileSelection.current = null
    previewTask.current?.abort()
    previewTask.current = null
    setBackup(null)
    setOpening(false)
    setPreview(null)
    setImportIds(new Set())
    setRecoveryKey('')
    setMaster('')
  }

  function close() {
    if (task.current) return
    resetImport()
    setIssuedKey('')
    setZipPassword('')
    setZipRepeat('')
    onClose()
  }

  function choose(next: TransferMode) {
    if (task.current || next === mode) return
    setMode(next)
    setMessage('')
    setError('')
    setPlainConsent(false)
    resetImport()
    setIssuedKey('')
    setZipPassword('')
    setZipRepeat('')
  }

  function chooseFormat(next: TransferFormat | 'passgen') {
    setFormat(next)
    setPlainConsent(false)
    setZip(false)
    setZipPassword('')
    setZipRepeat('')
    setIssuedKey('')
    setMessage('')
    setError('')
  }

  async function selectBackup(file: File | null) {
    if (task.current) return
    resetImport()
    setMessage('')
    setError('')
    if (!file) return
    if (file.size > MAX_BACKUP_SIZE) {
      setError('Резервная копия слишком велика.')
      return
    }
    const token = {}
    fileSelection.current = token
    try {
      const needsKey = await backupNeedsRecoveryKey(file)
      if (fileSelection.current === token) setBackup({ file, needsKey, token })
    } catch (failure) {
      if (fileSelection.current === token) setError(failure instanceof Error ? failure.message : 'Не удалось прочитать файл.')
    }
  }

  async function openBackup(selection: BackupSelection) {
    if (previewTask.current) return
    const controller = new AbortController()
    previewTask.current = controller
    setOpening(true)
    setError('')
    setMessage('')
    setRecoveryKey('')
    try {
      const handle = await prepareImport({ file: selection.file, recoveryKey: selection.needsKey ? recoveryKey.trim() : undefined }, controller.signal)
      if (!controller.signal.aborted) {
        setPreview({ ...handle, backup: selection })
        setImportIds(new Set(handle.entries.map(({ id }) => id)))
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      controller.abort()
      previewTask.current = null
      setOpening(false)
      setError(failure instanceof Error ? failure.message : 'Не удалось открыть архив.')
    } finally {
      if (previewTask.current === controller) setOpening(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (task.current || submitDisabled) return
    if (mode === 'import') {
      if (!backup || fileSelection.current !== backup.token) return
      if (!preview) return openBackup(backup)
      if (preview.backup !== backup || !previewTask.current || previewTask.current.signal.aborted) return
    }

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
      if (mode === 'export') {
        if (format === 'passgen') {
          const key = await exportBackup(exportIds, signal)
          if (!signal.aborted) setIssuedKey(key)
        } else await exportPasswords({ format, archivePassword: zip ? zipPassword : undefined, selectedIds: exportIds }, signal)
      } else if (preview) {
        const { added, skipped, conflicts, duplicates } = await preview.commit({ master, selectedIds: importIds }, signal)
        if (!signal.aborted) {
          resetImport()
          // A fresh import may use the same file and must trigger a new change event.
          if (fileInput.current) fileInput.current.value = ''
        }
        success = `Добавлено: ${added}. Пропущено: ${skipped}. Конфликтов: ${conflicts}. Дубликатов не добавлено: ${duplicates}. Существующие записи не перезаписаны.`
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
        onKeyDown={(event) => { if (event.key === 'Escape') close() }}>
        <div className="modal-heading">
          <h2 id="vault-transfer-title">Импорт и экспорт</h2>
          <button type="button" className="icon-button modal-close" aria-label="Закрыть импорт и экспорт" disabled={busy} onClick={close}><X size={16} /></button>
        </div>
        <div className="admin-tabs" role="group" aria-label="Действие с хранилищем">
          <button type="button" className={mode === 'export' ? 'active' : undefined} aria-pressed={mode === 'export'} disabled={busy} onClick={() => choose('export')}>Экспорт</button>
          <button type="button" className={mode === 'import' ? 'active' : undefined} aria-pressed={mode === 'import'} disabled={busy} onClick={() => choose('import')}>Импорт</button>
        </div>
        <form key={mode} onSubmit={submit} aria-busy={busy || opening}>
          {mode !== 'import' && <TransferEntrySelection entries={entries} selectedIds={exportIds} disabled={busy || !!issuedKey}
            onChange={(ids) => { setExportSelection(ids); setMessage(''); setError('') }} />}
          {mode === 'export' && (
            <label><span id={formatLabelID}>Формат</span>
              <span className="vault-transfer-select">
                <select aria-labelledby={formatLabelID} value={format} disabled={busy} onChange={(event) => chooseFormat(event.target.value as TransferFormat | 'passgen')}>
                  <option value="passgen">.passgen</option>
                  <option value="csv">CSV</option><option value="txt">TXT</option><option value="json">JSON</option>
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </label>
          )}
          {mode === 'export' && !isBackup ? <>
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
              <p className="muted">Файл содержит пароли выбранных записей в открытом виде. Любой, кто получит файл, сможет их прочитать.{format === 'csv' && ' Импортируйте CSV в менеджер паролей, не открывайте его в таблицах.'}</p>
              <label className="switch-label">Я понимаю риск открытого файла
                <input type="checkbox" name="allow-plaintext" disabled={busy} checked={plainConsent} onChange={(event) => { setPlainConsent(event.target.checked); setMessage('') }} /><span className="switch" />
              </label>
            </>}
          </> : mode === 'export' ? <>
            <p className="muted">Переносимая зашифрованная копия выбранных записей. Сохраните файл и отдельный ключ восстановления. Вместе они дают доступ к паролям в копии без входа и 2FA.</p>
            {issuedKey && <div className="vault-recovery-key">
              <strong>Ключ восстановления</strong>
              <code>{issuedKey}</code>
              <p className="muted">Сохраните ключ отдельно от файла. После закрытия окна Passgen не сможет показать его снова.</p>
            </div>}
          </> : <>
            <p className="muted">В исходном хранилище пароли продолжат генерироваться. В другом хранилище их можно будет показать и скопировать, но не перегенерировать. Существующие записи не перезаписываются.</p>
            <label>Файл .passgen<input ref={fileInput} name="backup-file" type="file" accept=".passgen" disabled={busy} onChange={(event) => void selectBackup(event.currentTarget.files?.[0] ?? null)} /></label>
            {backup?.needsKey && !preview && <label key="recovery-key">Ключ восстановления<input name="recovery-key" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={opening} value={recoveryKey} onChange={(event) => { setRecoveryKey(event.target.value); setMessage('') }} /></label>}
            {preview && <>
              <TransferEntrySelection entries={preview.entries} selectedIds={importIds} disabled={busy}
                onChange={(ids) => { setImportIds(ids); setMessage(''); setError('') }} />
              {preview.entries.length > 0 && <label key="master">Текущий мастер-пароль<input name="master" type="password" autoComplete="current-password" disabled={busy} value={master} onChange={(event) => { setMaster(event.target.value); setMessage('') }} /></label>}
            </>}
          </>}
          <button type="submit" className="primary vault-transfer-submit" data-complete={mode !== 'import' && message ? '' : undefined} disabled={submitDisabled}>
            {progress || (mode !== 'import' && message) || idleLabel}
          </button>
        </form>
        <span className={mode === 'import' && message ? 'vault-transfer-result' : 'vault-transfer-status'} role="status">{progress || message}</span>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
