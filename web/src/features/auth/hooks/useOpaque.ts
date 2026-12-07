import { useEffect, useState } from 'react'
import { BASE_PATH } from '../../../core/api/client'

declare global {
  interface Window {
    passgenOpaque?: {
      registrationStart: (password: string) => { ok: boolean; value?: { id: string; message: string }; error?: string }
      registrationFinish: (id: string, serverMessage: string, context: string) => { ok: boolean; value?: { exportKey: string; record: string }; error?: string }
      loginStart: (password: string) => { ok: boolean; value?: { id: string; message: string }; error?: string }
      loginFinish: (id: string, serverMessage: string, context: string) => { ok: boolean; value?: { message: string; exportKey: string }; error?: string }
      clear: (id: string) => void
    }
  }
}

let loadingModule: Promise<NonNullable<Window['passgenOpaque']>> | undefined

export function loadOpaque() {
  if (window.passgenOpaque) return Promise.resolve(window.passgenOpaque)
  loadingModule ??= (async () => {
    const go = new (window as any).Go()
    const wasmURL = document.querySelector<HTMLMetaElement>('meta[name="opaque-wasm"]')?.content || `${BASE_PATH}/opaque.wasm`
    const { instance } = await WebAssembly.instantiateStreaming(fetch(wasmURL), go.importObject)
    // The Go runtime lives for the page lifetime; it registers the API when it starts.
    void go.run(instance).catch(() => undefined)
    if (!window.passgenOpaque) throw new Error('OPAQUE module did not initialize')
    return window.passgenOpaque
  })().catch((error: unknown) => {
    loadingModule = undefined
    throw error
  })
  return loadingModule
}

export function useOpaque() {
  const [opaque, setOpaque] = useState<Window['passgenOpaque'] | null>(null)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const retry = () => {
    setError(false)
    setAttempt((value) => value + 1)
  }

  useEffect(() => {
    let active = true
    void loadOpaque().then(
      (module) => { if (active) setOpaque(module) },
      () => { if (active) setError(true) },
    )
    return () => { active = false }
  }, [attempt])

  return { ready: Boolean(opaque), opaque, error, retry }
}
