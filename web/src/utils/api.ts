export type ApiError = Error & { status?: number }

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler
}

export function clearUnauthorizedHandler() {
  unauthorizedHandler = null
}

export async function api(basePath: string, path: string, init: RequestInit = {}) {
  const fullPath = basePath + path
  const response = await fetch(fullPath, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) }
  })

  const data = response.status === 204 ? null : await response.json()

  if (!response.ok) {
    if (response.status === 401) {
      unauthorizedHandler?.()
    }
    const error = new Error(data?.error || 'Не удалось выполнить запрос') as ApiError
    error.status = response.status
    throw error
  }

  return data
}
