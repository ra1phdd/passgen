import { useState, useEffect } from 'react'

export function useOpaque(basePath: string) {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const go = new (window as any).Go()
    WebAssembly.instantiateStreaming(fetch(basePath + '/opaque.wasm'), go.importObject)
      .then((result) => {
        go.run(result.instance)
        setReady(true)
      })
      .catch(() => setReady(false))
  }, [basePath])

  return ready ? (window as any).passgenOpaque : null
}
