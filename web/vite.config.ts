import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'

const assetKinds: Record<string, string> = {
  '.js': 'script', '.css': 'style', '.ttf': 'font', '.woff': 'font', '.woff2': 'font',
  '.svg': 'svg', '.wasm': 'wasm',
}

function readOpaquePair(root: string, publicDir: string): [string, Buffer][] {
  const source = dirname(root)
  if (process.env.PASSGEN_REQUIRE_WASM_SOURCE !== '1' && !existsSync(join(source, 'go.mod'))) {
    // Docker's frontend stage and isolated release fixtures supply a prebuilt pair.
    return ['wasm_exec.js', 'opaque.wasm'].map(name => [name, readFileSync(join(publicDir, name))])
  }

  const temp = mkdtempSync(join(tmpdir(), 'passgen-opaque-'))
  try {
    const wasm = join(temp, 'opaque.wasm')
    const go = { cwd: source, env: { ...process.env, GOOS: 'js', GOARCH: 'wasm', CGO_ENABLED: '0' } }
    const goroot = execFileSync('go', ['env', 'GOROOT'], { ...go, encoding: 'utf8' }).trim()
    execFileSync('go', ['build', '-trimpath', '-o', wasm, './cmd/opaque-wasm'], { ...go, stdio: 'inherit' })
    return [
      ['wasm_exec.js', readFileSync(join(goroot, 'lib/wasm/wasm_exec.js'))],
      ['opaque.wasm', readFileSync(wasm)],
    ]
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

// Get short commit SHA (can be overridden with VITE_COMMIT_SHA)
const getCommitSha = (override: string | undefined) => {
  if (override) return override
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'unknown'
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd())
  const base = env.VITE_BASE_PATH || '/'
  let resolvedBase: string
  let publicDir: string
  let opaquePair: { directory: string; files: [string, Buffer][] } | undefined
  return {
    plugins: [react(), {
      name: 'passgen-release-assets',
      configResolved(config) {
        resolvedBase = config.base
        if (config.command !== 'build' || !config.publicDir) return
        publicDir = config.publicDir

        const files = readOpaquePair(config.root, publicDir)
        const digest = createHash('sha256')
        for (const [, bytes] of files) digest.update(createHash('sha256').update(bytes).digest())
        opaquePair = { directory: `assets/opaque-${digest.digest('hex').slice(0, 24)}`, files }
      },
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          if (!opaquePair) return
          const releasePaths = Object.keys(bundle).filter(name => name.startsWith('assets/'))
          for (const [name, source] of opaquePair.files) {
            const fileName = `${opaquePair.directory}/${name}`
            this.emitFile({ type: 'asset', fileName, source })
            this.emitFile({ type: 'asset', fileName: name, source }) // Legacy pages still use these URLs.
            releasePaths.push(fileName)
          }
          const allowlist = JSON.stringify(releasePaths.sort().flatMap(name => {
            const kind = assetKinds[extname(name)]
            return kind ? [[`/${name}`, kind]] : []
          }))
          const html = bundle['index.html']
          const revision = createHash('sha256').update(allowlist)
          if (html?.type === 'asset') revision.update(html.source)
          for (const fileName of ['manifest.webmanifest', 'icon.svg']) {
            const source = readFileSync(join(publicDir, fileName))
            revision.update(createHash('sha256').update(source).digest())
            this.emitFile({ type: 'asset', fileName, source })
          }
          const worker = readFileSync(join(publicDir, 'sw.js'), 'utf8')
          const release = revision.update(worker).digest('hex').slice(0, 24)
          if (html?.type === 'asset') {
            html.source = Buffer.from(html.source).toString('utf8').replace('</head>',
              `  <meta name="passgen-release" content="${release}">\n  </head>`)
          }
          const source = worker
            .replace('/* release assets */ []', () => allowlist)
            .replace('/* release revision */ "dev"', () => JSON.stringify(release))
          this.emitFile({ type: 'asset', fileName: 'sw.js', source })
        }
      },
      transformIndexHtml(html) {
        const path = resolvedBase.replace(/\/$/, '')
        const content = path.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
        const page = html.replace('<meta name="base-path" content="" />', () => `<meta name="base-path" content="${content}" />`)
        if (!opaquePair) return page

        const directory = `${content}/${opaquePair.directory}`
        return page.replace(/<script src="[^"]*\/wasm_exec\.js"><\/script>/, () => (
          `<meta name="opaque-wasm" content="${directory}/opaque.wasm" />\n    <script src="${directory}/wasm_exec.js"></script>`
        ))
      },
    }],
    base,
    build: { outDir: 'dist', emptyOutDir: true, copyPublicDir: false },
    define: {
      __COMMIT_SHA__: JSON.stringify(getCommitSha(env.VITE_COMMIT_SHA)),
      __ENABLE_SW__: JSON.stringify(env.VITE_DISABLE_SW !== 'true'),
    },
  }
})
