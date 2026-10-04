import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'child_process'

// Get short commit SHA (can be overridden with VITE_COMMIT_SHA)
const getCommitSha = () => {
  if (process.env.VITE_COMMIT_SHA) {
    return process.env.VITE_COMMIT_SHA
  }
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE_PATH || '/',
  build: { outDir: 'dist', emptyOutDir: true },
  define: {
    __COMMIT_SHA__: JSON.stringify(getCommitSha()),
    __ENABLE_SW__: JSON.stringify(process.env.VITE_DISABLE_SW !== 'true'),
  },
})
