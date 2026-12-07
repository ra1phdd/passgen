import { authAPI } from '../../../core/api/auth'
import { openVaultEnvelope } from '../../../core/crypto'
import { decodeBase64 } from '../../../crypto'
import { loadOpaque } from './useOpaque'

interface ConfirmVaultMasterParams {
  master: string
  username: string
  userID: string
  vaultKey: Uint8Array
  csrfToken: string
  isCurrent: () => boolean
}

// The result is a short-lived, single-use grant for the next vault import only.
export async function confirmVaultMaster({ master, username, userID, vaultKey, csrfToken, isCurrent }: ConfirmVaultMasterParams): Promise<string> {
  const invalid = () => new Error('Не удалось подтвердить текущий мастер-пароль.')
  const checkCurrent = () => {
    if (!isCurrent()) throw new Error('Сеанс хранилища изменился.')
  }
  checkCurrent()
  if (!master || !username || !userID || vaultKey.length !== 32 || !csrfToken.trim()) throw invalid()
  const opaque = await loadOpaque()
  checkCurrent()
  const started = opaque.loginStart(master)
  const localID = started.value?.id
  try {
    if (!started.ok || !localID || !started.value?.message) throw invalid()
    const start = await authAPI.vaultMasterStart(started.value.message, csrfToken)
    checkCurrent()
    if (!start || typeof start.transaction !== 'string' || !start.transaction || typeof start.message !== 'string' || !start.message) throw invalid()
    const finished = opaque.loginFinish(localID, start.message, username)
    if (!finished.ok || !finished.value?.message || !finished.value.exportKey) throw invalid()
    const result = await authAPI.vaultMasterFinish({ transaction: start.transaction, message: finished.value.message }, csrfToken)
    checkCurrent()
    if (result?.user_id !== userID || typeof result.envelope !== 'string' ||
        typeof result.grant !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.grant)) throw invalid()

    const exportKey = decodeBase64(finished.value.exportKey)
    try {
      const keys = await openVaultEnvelope(exportKey, result.envelope)
      try {
        checkCurrent()
        let mismatch = keys.vaultKey.length ^ vaultKey.length
        for (let i = 0; i < vaultKey.length; i++) mismatch |= vaultKey[i] ^ keys.vaultKey[i]
        if (mismatch !== 0) throw invalid()
      } finally {
        keys.vaultKey.fill(0)
        keys.passwordKey.fill(0)
      }
    } finally {
      exportKey.fill(0)
    }
    return result.grant
  } finally {
    if (localID) opaque.clear(localID)
  }
}
