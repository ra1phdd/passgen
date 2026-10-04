// API client with CSRF and base path support

type ApiError = Error & { status?: number }

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler
}

export function clearUnauthorizedHandler() {
  unauthorizedHandler = null
}

function getCookieValue(name: string) {
  return document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))?.[1] || ''
}

// Get base path from meta tag injected during build
function getBasePath() {
  const meta = document.querySelector('meta[name="base-path"]')
  return meta?.getAttribute('content') || ''
}

const BASE_PATH = getBasePath()

export async function api(path: string, init: RequestInit = {}) {
  const fullPath = BASE_PATH + path
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json')

  const existingCsrf = headers.get('X-Csrf-Token')
  if (!existingCsrf || !existingCsrf.trim()) {
    const csrfToken = getCookieValue('csrf')
    if (csrfToken) headers.set('X-Csrf-Token', csrfToken)
  }

  const response = await fetch(fullPath, { ...init, credentials: 'include', headers })
  const data = response.status === 204 ? null : await response.json()

  if (!response.ok) {
    if (response.status === 401) unauthorizedHandler?.()
    const error = new Error(data?.error || 'Не удалось выполнить запрос') as ApiError
    error.status = response.status
    throw error
  }

  return data
}

export { getCookieValue, BASE_PATH }
