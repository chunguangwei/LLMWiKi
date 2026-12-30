import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { clean, root } from './build-cleanup.mjs'

const repo = 'chunguangwei/LLMWiKi'
const tag = 'v' + JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
function gh(...args) {
  return execFileSync('gh', [...args, '--repo', repo], { encoding: 'utf8', cwd: root }).trim()
}
const sha = execFileSync('git', ['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}'],
  { cwd: root, encoding: 'utf8' }).trim()
function checkHead() {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  if (head !== sha) throw Error('Release tag differs from HEAD. Skipping push or cleanup.')
}
if (process.argv.includes('--push')) {
  checkHead()
  execFileSync('git', ['push', 'origin', 'refs/tags/' + tag], { cwd: root, stdio: 'inherit' })
}
console.log('Waiting for Build & Release', tag, sha)
let run
for (let i = 0; i < 30; i++) {
  const runs = JSON.parse(gh('run', 'list', '--workflow', 'build.yml', '--branch', tag,
    '--event', 'push', '--commit', sha, '--limit', '1', '--json', 'databaseId,status,conclusion'))
  run = runs[0]
  if (run) break
  await sleep(5000)
}
if (!run) throw Error('Release workflow not found. Retry npm run release:watch.')
if (run.status !== 'completed') {
  execFileSync('gh', ['run', 'watch', String(run.databaseId), '--repo', repo,
    '--exit-status', '--interval', '30'], { stdio: 'inherit', cwd: root })
} else if (run.conclusion !== 'success') {
  throw Error('Release workflow did not succeed')
}
const release = JSON.parse(gh('release', 'view', tag, '--json', 'isDraft,isPrerelease,assets'))
if (release.isDraft || release.isPrerelease || !release.assets.some(a => a.name === 'latest.json' && a.size > 0)) {
  throw Error('Stable release or updater manifest missing')
}
checkHead()
console.log(tag, 'published. Cleaning local build caches.')
clean()
