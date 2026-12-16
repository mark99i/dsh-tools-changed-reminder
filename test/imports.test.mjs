/**
 * Packaging contract tests: the runtime modules may import only declared bare
 * dependencies, dependency versions are ranges (not pins), and the manifest
 * pins no DSH version. These catch the two packaging failures that only show
 * up on a clean profile: `ERR_MODULE_NOT_FOUND` for an undeclared import and
 * `incompatible-version` for a narrow `engines.dsh`.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Project root (one level above the test directory). */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Runtime modules shipped in the bundle (relative to the package root). */
const RUNTIME_MODULES = ['index.js']

/** Exact SemVer pin, e.g. 3.19.0 (prerelease suffixes count as pins too). */
const EXACT_PIN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

test('every bare import in the runtime modules is a declared dependency', async () => {
  const declared = new Set(Object.keys(manifest.dependencies ?? {}))
  const hostProvided = (specifier) => specifier.startsWith('@deepseek-ai/dsh-')
  const bare = (specifier) =>
    !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:') && !hostProvided(specifier)
  const missing = []
  for (const file of RUNTIME_MODULES) {
    const source = await readFile(path.join(root, file), 'utf8')
    const specifiers = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)]
      .map(match => match[1])
      .filter(bare)
    for (const specifier of specifiers) {
      if (!declared.has(specifier)) missing.push(`${file} imports "${specifier}" but package.json dependencies omit it`)
    }
  }
  assert.deepEqual(missing, [], `undeclared runtime dependencies:\n${missing.join('\n')}`)
})

test('declared dependency versions are caret ranges, never exact pins', () => {
  const deps = Object.entries(manifest.dependencies ?? {})
  assert.ok(deps.length > 0, 'the plugin declares its runtime dependency')
  for (const [name, spec] of deps) {
    assert.equal(EXACT_PIN.test(spec), false, `${name} is pinned to the exact version ${spec}; use a range such as ^${spec}`)
    assert.match(spec, /^[\^~]/, `${name} "${spec}" should be a range (caret), so it installs on other DSH versions`)
  }
})

test('no DSH version is required or pinned', () => {
  assert.equal(manifest.engines?.dsh, '*', 'engines.dsh must be "*" so plugin_manager never reports incompatible-version')
  assert.equal(manifest.peerDependencies, undefined, 'do not carry a DSH peer dependency')
})

test('the bundle patch named in the manifest exists and inserts one Host row', async () => {
  const patchPath = manifest.dsh?.bundle?.patch
  assert.equal(typeof patchPath, 'string')
  const patch = await readFile(path.join(root, patchPath), 'utf8')
  assert.equal(patch.match(/- id:/g)?.length, 1, 'one Host row')
  assert.match(patch, /name: 'dsh-tools-changed-reminder'/)
  assert.ok((await stat(path.join(root, patchPath))).isFile())
})

test('display resources named by the manifest exports exist', async () => {
  const meta = JSON.parse(await readFile(path.join(root, 'locale', 'en.json'), 'utf8'))
  assert.equal(typeof meta.meta?.title, 'string')
  assert.equal(typeof meta.meta?.description, 'string')
  assert.ok((await stat(path.join(root, 'icon.svg'))).isFile())
  const detail = meta.meta?.detail
  assert.equal(typeof detail, 'string')
  assert.ok((await stat(path.join(root, detail))).isFile())
})
