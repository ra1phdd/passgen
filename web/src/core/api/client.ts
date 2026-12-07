// API client with CSRF and base path support

type ApiError = Error & { status?: number; code?: string }
const defaultRequestTimeoutMs = 25_000

let unauthorizedHandler: { notify: () => void; session: () => number } | null = null

export function setUnauthorizedHandler(notify: () => void, session = () => 0) {
  unauthorizedHandler = { notify, session }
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

export async function api(path: string, init: RequestInit = {}, { notifyUnauthorized = true, timeoutMs = defaultRequestTimeoutMs } = {}) {
  const unauthorized = notifyUnauthorized ? unauthorizedHandler : null
  const requestSession = unauthorized?.session()
  const fullPath = BASE_PATH + path
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json')

  const existingCsrf = headers.get('X-Csrf-Token')
  if (!existingCsrf || !existingCsrf.trim()) {
    const csrfToken = getCookieValue('csrf')
    if (csrfToken) headers.set('X-Csrf-Token', csrfToken)
  }

  const callerSignal = init.signal
  const controller = new AbortController()
  const { signal } = controller
  const abortFromCaller = () => controller.abort(callerSignal?.reason)
  let timedOut = false
  const timer = setTimeout(() => {
    if (signal.aborted) return
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const method = (init.method || 'GET').toUpperCase()
  try {
    if (callerSignal?.aborted) abortFromCaller()
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true })
    signal.throwIfAborted()
    const response = await fetch(fullPath, { ...init, credentials: 'include', headers, signal })
    if (response.ok) return response.status === 204 ? null : await response.json()

    const data = await response.json().catch(() => null)
    signal.throwIfAborted()
    // A reply authorized with an earlier cookie must not clear its replacement.
    if (response.status === 401 && unauthorized && unauthorizedHandler === unauthorized && unauthorized.session() === requestSession) {
      unauthorized.notify()
    }
    const error: ApiError = new Error(typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`)
    error.status = response.status
    if (typeof data?.code === 'string') error.code = data.code
    throw error
  } catch (error) {
    if (!timedOut) throw error
    const read = method === 'GET' || method === 'HEAD'
    const timeout: ApiError = new Error(read
      ? 'Время ожидания ответа истекло. Попробуйте снова.'
      : 'Сервер не подтвердил результат. Проверьте текущее состояние перед повтором.')
    timeout.code = read ? 'request_timeout' : 'write_outcome_unknown'
    throw timeout
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', abortFromCaller)
  }
}

export { getCookieValue, BASE_PATH }
