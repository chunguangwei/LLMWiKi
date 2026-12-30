import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../', import.meta.url))

// Never follow a redirected target directory, profile or cache.
function directory(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
}

export function clean(base = root) {
  function remove(path) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || stat.isSymbolicLink()) return
    rmSync(path, { recursive: stat.isDirectory(), maxRetries: 2 })
    console.log('Removed', path)
  }

  const tauri = join(base, 'src-tauri')
  const target = join(tauri, 'target')
  if (directory(tauri) && directory(target)) {
    const profiles = [target]
    for (const entry of readdirSync(target)) {
      const path = join(target, entry)
      if (/^[\w.]+-[\w.]+-[\w.-]+$/.test(entry) && directory(path)) profiles.push(path)
    }
    for (const parent of profiles) {
      for (const mode of ['debug', 'release']) {
        const profile = join(parent, mode)
        if (!directory(profile)) continue
        // Keep bundle/, standalone executables, symbols and runtime resources.
        for (const name of ['.fingerprint', 'build', 'deps', 'incremental']) {
          remove(join(profile, name))
        }
      }
    }
  }
  for (const name of ['dist', 'tsconfig.app.tsbuildinfo', 'tsconfig.node.tsbuildinfo']) {
    remove(join(base, name))
  }
}
