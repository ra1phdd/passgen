// Re-export all crypto functions from the main crypto module
export {
  encryptVaultItem,
  decryptVaultItem,
  openVaultEnvelope,
  createVaultEnvelope,
  clearSensitiveData,
  type VaultItemPayload,
} from '../../crypto'
