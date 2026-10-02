// API client configuration
const API_BASE = '/api';

interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
}

class APIError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'APIError';
  }
}

async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const { skipAuth, ...fetchOptions } = options;

  const headers = new Headers(fetchOptions.headers);
  headers.set('Content-Type', 'application/json');

  if (!skipAuth) {
    const csrf = getCookie('csrf');
    if (csrf) {
      headers.set('X-Csrf-Token', csrf);
    }
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...fetchOptions,
    headers,
    credentials: 'same-origin',
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new APIError(response.status, error.error || 'Request failed');
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json();
}

function getCookie(name: string): string | null {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
  return null;
}

// Auth API
export interface User {
  id: string;
  username: string;
  role: string;
  status: string;
  totp_enabled: boolean;
}

export const authAPI = {
  async setupStatus(): Promise<{ setup_required: boolean }> {
    return request('/setup/status', { skipAuth: true });
  },

  async registerStart(token: string, username: string, message: string, setup: boolean) {
    return request<{ transaction: string; message: string }>('/auth/register/start', {
      method: 'POST',
      body: JSON.stringify({ token, username, message, setup }),
      skipAuth: true,
    });
  },

  async registerFinish(transaction: string, token: string, record: string, envelope: string, setup: boolean) {
    return request<{ user: User; csrf_token: string }>('/auth/register/finish', {
      method: 'POST',
      body: JSON.stringify({ transaction, token, record, envelope, setup }),
      skipAuth: true,
    });
  },

  async loginStart(username: string, message: string) {
    return request<{ transaction: string; message: string }>('/auth/login/start', {
      method: 'POST',
      body: JSON.stringify({ username, message }),
      skipAuth: true,
    });
  },

  async loginFinish(transaction: string, message: string) {
    return request<{ user?: User; csrf_token?: string; requires_totp?: boolean; challenge?: string; envelope?: string }>('/auth/login/finish', {
      method: 'POST',
      body: JSON.stringify({ transaction, message }),
      skipAuth: true,
    });
  },

  async totpVerify(challenge: string, code: string) {
    return request<{ user: User; csrf_token: string; envelope: string }>('/auth/totp/verify', {
      method: 'POST',
      body: JSON.stringify({ challenge, code }),
    });
  },

  async logout() {
    return request<void>('/auth/logout', { method: 'POST' });
  },

  async me() {
    return request<{ user: User }>('/me');
  },

  async totpSetup() {
    return request<{ secret: string; uri: string; qr_data: string; backup_codes: string[] }>('/auth/totp/setup', {
      method: 'POST',
    });
  },

  async totpConfirm(code: string) {
    return request<{ enabled: boolean }>('/auth/totp/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
  },
};

// Vault API
export interface VaultItem {
  id: string;
  nonce: string;
  ciphertext: string;
  version: number;
}

export const vaultAPI = {
  async list() {
    return request<{ items: VaultItem[]; envelope: string }>('/vault/items');
  },

  async put(item: VaultItem) {
    return request<void>(`/vault/items/${item.id}`, {
      method: 'PUT',
      body: JSON.stringify(item),
    });
  },

  async delete(id: string) {
    return request<void>(`/vault/items/${id}`, { method: 'DELETE' });
  },
};

// Admin API
export const adminAPI = {
  async listUsers() {
    return request<{ users: User[] }>('/admin/users');
  },

  async createInvitation() {
    return request<{ token: string; expires_at: string }>('/admin/invitations', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  async setBlocked(userId: string, blocked: boolean) {
    return request<void>(`/admin/users/${userId}/block?value=${blocked}`, {
      method: 'POST',
    });
  },

  async deleteUser(userId: string) {
    return request<void>(`/admin/users/${userId}`, { method: 'DELETE' });
  },
};
