import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { root } from './build-cleanup.mjs'

test('only successful desktop packaging removes intermediate files', t => {
  const base = mkdtempSync(join(tmpdir(), 'wiki-clean-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const file = (name, content = '') => {
    mkdirSync(dirname(join(base, name)), { recursive: true })
    writeFileSync(join(base, name), content)
  }
  mkdirSync(join(base, 'scripts'))
  for (const name of ['tauri.mjs', 'build-cleanup.mjs']) {
    cpSync(join(root, 'scripts', name), join(base, 'scripts', name))
  }
  file('node_modules/@tauri-apps/cli/tauri.js', 'process.exit(process.argv.includes("--fail") ? 1 : 0)')
  const target = 'src-tauri/target/'
  const caches = ['dist/index.html', 'tsconfig.app.tsbuildinfo', target + 'debug/deps/lib',
    target + 'aarch64-apple-darwin/release/build/tmp', target + 'release/incremental/temp']
  const kept = ['mcp-server/dist/index.js', target + 'release/bundle/app.sig',
    target + 'release/bundle/app.dmg', target + 'release/app', 'outside/data']
  for (const name of [...caches, ...kept]) file(name)
  symlinkSync(join(base, 'outside'), join(base, target, 'debug/build'), 'junction')
  const run = (...args) => spawnSync(process.execPath, ['scripts/tauri.mjs', ...args],
    { cwd: base, env: { ...process.env, GITHUB_ACTIONS: '' } }).status
  assert.equal(run('build', '--fail'), 1)
  for (const args of [['dev'], ['build', '--debug'], ['build', '--help'], ['build', '--no-bundle']]) {
    assert.equal(run(...args), 0)
  }
  for (const name of caches) assert.ok(existsSync(join(base, name)), name)
  assert.equal(run('build'), 0)
  for (const name of caches) assert.ok(!existsSync(join(base, name)), name)
  for (const name of kept) assert.ok(existsSync(join(base, name)), name)
  assert.equal(run('build'), 0)
})
