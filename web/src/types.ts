export interface User {
  id: string
  username: string
  role: string
  status: string
  totp_enabled: boolean
}

export interface PasswordRules {
  length: number
  digits: boolean
  symbols: boolean
}

export interface VaultItem {
  id: string
  nonce: string
  ciphertext: string
  version: number
  domain: string
  account: string
  rules: PasswordRules
}

export interface Invitation {
  id: string
  created_by: string
  created_at: string
  expires_at: string
}

export interface Session {
  id: string
  user_id: string
  created_at: string
  last_seen_at: string
  expires_at: string
}

export interface TOTPSetup {
  qr_data: string
  uri: string
  secret: string
  backup_codes: string[]
}
