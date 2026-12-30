import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { clean } from './build-cleanup.mjs'

const args = process.argv.slice(2)
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js')
const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)

// The GitHub runner is ephemeral and tauri-action still needs to upload its files.
if (!process.env.GITHUB_ACTIONS && args[0] === 'build' &&
    !args.some(arg => ['--debug', '-d', '--help', '-h', '--version', '-V', '--no-bundle'].includes(arg))) {
  clean()
}
