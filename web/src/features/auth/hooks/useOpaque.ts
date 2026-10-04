import { useEffect, useState } from 'react'
import { BASE_PATH } from '../../../core/api/client'

declare global {
  interface Window {
    passgenOpaque?: {
      registrationStart: (password: string) => { ok: boolean; value?: { id: string; message: string }; error?: string }
      registrationFinish: (id: string, serverMessage: string, context: string) => { ok: boolean; value?: { exportKey: string; record: string }; error?: string }
      loginStart: (password: string) => { ok: boolean; value?: { id: string; message: string }; error?: string }
      loginFinish: (id: string, serverMessage: string, context: string) => { ok: boolean; value?: { message: string; exportKey: string }; error?: string }
      clear: () => void
    }
  }
}

/**
 * Hook to load and access OPAQUE WASM module
 */
export function useOpaque() {
  const [ready, setReady] = useState(false)
  const [opaque, setOpaque] = useState<Window['passgenOpaque'] | null>(null)

  useEffect(() => {
    const go = new (window as any).Go()
    WebAssembly.instantiateStreaming(fetch(BASE_PATH + '/opaque.wasm'), go.importObject)
      .then(result => {
        go.run(result.instance)
        setReady(true)
        setOpaque(window.passgenOpaque || null)
      })
      .catch(() => {
        setReady(false)
        setOpaque(null)
      })
  }, [])

  return { ready, opaque }
}
