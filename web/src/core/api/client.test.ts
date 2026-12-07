// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, clearUnauthorizedHandler, setUnauthorizedHandler } from './client'
import { vaultAPI } from './vault'

beforeEach(() => {
  vi.stubGlobal('AbortSignal', new Proxy(AbortSignal, {
    get: (target, key) => key === 'any' ? undefined : Reflect.get(target, key),
  }))
})

afterEach(() => {
  clearUnauthorizedHandler()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('bounds reading a successful response body', async () => {
  vi.useFakeTimers()
  const caller = new AbortController()
  const fetcher = vi.fn((_path: string, request: RequestInit) => Promise.resolve({
    ok: true,
    status: 200,
    json: () => waitForAbort(request.signal),
  }))
  vi.stubGlobal('fetch', fetcher)
  const outcome = api('/read', { signal: caller.signal }).catch((error: unknown) => error)
  const signal = fetcher.mock.calls[0]?.[1].signal
  await vi.advanceTimersByTimeAsync(24_999)
  expect(signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(signal?.aborted).toBe(true)
  expect(caller.signal.aborted).toBe(false)
  expect(await outcome).toMatchObject({
    code: 'request_timeout',
    message: 'Время ожидания ответа истекло. Попробуйте снова.',
  })
})

it('does not imply a write failed if its result cannot be observed', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', (_path: string, request: RequestInit) => waitForAbort(request.signal))
  const outcome = api('/write', { method: 'PUT' }).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(25_000)
  expect(await outcome).toHaveProperty('code', 'write_outcome_unknown')
})

it('lets a slow vault import finish after the ordinary request deadline', async () => {
  vi.useFakeTimers()
  const result = { added: 1, skipped: 0, conflicts: 0 }
  vi.stubGlobal('fetch', (_path: string, request: RequestInit) => Promise.race([
    new Promise<Response>((resolve) => setTimeout(() => resolve(Response.json(result)), 40_000)),
    waitForAbort(request.signal),
  ]))
  const outcome = vaultAPI.importItems([], { csrf: 'fixture-csrf', proof: 'fixture-grant', signal: new AbortController().signal })
  const settled = outcome.catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(40_000)
  expect(await settled).toEqual(result)
})

it('bounds vault imports without treating an unobserved write as a failure', async () => {
  vi.useFakeTimers()
  const caller = new AbortController()
  const fetcher = vi.fn((_path: string, request: RequestInit) => waitForAbort(request.signal))
  vi.stubGlobal('fetch', fetcher)
  const outcome = vaultAPI.importItems([], { csrf: 'fixture-csrf', proof: 'fixture-grant', signal: caller.signal })
    .catch((error: unknown) => error)
  const signal = fetcher.mock.calls[0][1].signal
  await vi.advanceTimersByTimeAsync(94_999)
  expect(signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(signal?.aborted).toBe(true)
  expect(await outcome).toHaveProperty('code', 'write_outcome_unknown')
  expect(caller.signal.aborted).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves caller cancellation', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const reason = new Error('cancelled by caller')
  vi.stubGlobal('fetch', (_path: string, request: RequestInit) => waitForAbort(request.signal))
  const outcome = api('/read', { signal: controller.signal }).catch((error: unknown) => error)
  controller.abort(reason)
  expect(await outcome).toBe(reason)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not send an already cancelled request', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const reason = new Error('cancelled before dispatch')
  controller.abort(reason)
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)

  await expect(api('/read', { signal: controller.signal })).rejects.toBe(reason)
  expect(fetcher).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['success', 'failure'] as const)('detaches caller cancellation after a settled %s', async (result) => {
  vi.useFakeTimers()
  const caller = new AbortController()
  const failure = new Error('fetch failed')
  const body = { items: [] }
  const fetcher = vi.fn(async (_path: string, _request: RequestInit) => {
    if (result === 'failure') throw failure
    return Response.json(body)
  })
  vi.stubGlobal('fetch', fetcher)

  const outcome = api('/read', { signal: caller.signal })
  if (result === 'failure') await expect(outcome).rejects.toBe(failure)
  else await expect(outcome).resolves.toEqual(body)

  const signal = fetcher.mock.calls[0][1].signal
  caller.abort()
  expect(signal?.aborted).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the HTTP status and the structured server error code', async () => {
  const unauthorized = vi.fn()
  setUnauthorizedHandler(unauthorized)
  vi.stubGlobal('fetch', async () => Response.json({ error: 'sign in required', code: 'session_expired' }, { status: 401 }))
  await expect(api('/read')).rejects.toMatchObject({ status: 401, code: 'session_expired' })
  expect(unauthorized).toHaveBeenCalledOnce()
})

function waitForAbort(signal?: AbortSignal | null): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason)
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}
