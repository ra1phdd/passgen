import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles.scss'
import { App } from './App'

// Log commit SHA for debugging
console.log(`[Passgen] Build: ${__COMMIT_SHA__}`)

// Register service worker (can be disabled with VITE_DISABLE_SW=true)
if (__ENABLE_SW__) {
  navigator.serviceWorker?.register('/sw.js').catch(() => undefined)
  console.log('[Passgen] Service worker enabled')
} else {
  console.log('[Passgen] Service worker disabled (development mode)')
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
