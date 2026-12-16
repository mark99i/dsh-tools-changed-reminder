// Test-only module-resolution shim. The plugin's only runtime dependency
// (@deepseek-ai/schemastery) is declared in package.json and installed into
// this project's node_modules by `pnpm install`; this hook lets `npm test`
// work from a bare checkout (mapping the specifier into the DSH installation)
// and run the suite against another DSH installation's copy:
//
//   npm test
//   DSH_MODULES=/path/to/other/dsh/node_modules npm test
//
// The harness itself never loads this file; it changes nothing at runtime.
import { registerHooks } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SPECIFIER = '@deepseek-ai/schemastery'
const OVERRIDE_MODULES = process.env.DSH_MODULES
const FALLBACK_MODULES = process.env.DSH_INSTALL_DIR
  ? path.join(process.env.DSH_INSTALL_DIR, 'node_modules')
  : '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules'

/** Read a package's ESM entry from its manifest, preferring the `import` condition. */
function packageEntry(pkgDir) {
  const manifest = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const dot = manifest.exports?.['.']
  const entry = typeof dot === 'string'
    ? dot
    : dot !== null && typeof dot === 'object'
      ? typeof dot.import === 'string'
        ? dot.import
        : typeof dot.default === 'string' ? dot.default : undefined
      : undefined
  return entry ?? (typeof manifest.main === 'string' ? manifest.main : 'index.js')
}

/** Resolve the specifier into one installation's node_modules, or undefined when absent. */
function fromModules(modulesDir, context, nextResolve) {
  const pkgDir = path.join(modulesDir, '@deepseek-ai', 'schemastery')
  if (!existsSync(pkgDir)) return undefined
  return nextResolve(pathToFileURL(path.join(pkgDir, packageEntry(pkgDir))).href, context)
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== SPECIFIER) return nextResolve(specifier, context)
    // An explicit DSH_MODULES wins over the local install, so the same tests
    // can run against another DSH version's packages.
    if (OVERRIDE_MODULES !== undefined && OVERRIDE_MODULES !== '') {
      const mapped = fromModules(OVERRIDE_MODULES, context, nextResolve)
      if (mapped !== undefined) return mapped
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      // Bare checkout without `pnpm install`: fall back to the DSH installation.
      const mapped = fromModules(FALLBACK_MODULES, context, nextResolve)
      if (mapped !== undefined) return mapped
      throw error
    }
  },
})
