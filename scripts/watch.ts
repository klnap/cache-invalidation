import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildDevelopmentDistribution } from './build.js'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'src')
const sleep = (milliseconds: number) => new Promise((done) => setTimeout(done, milliseconds))

async function fingerprint(directory: string): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true })
  const values: string[] = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) values.push(await fingerprint(path))
    else if (entry.isFile()) {
      const info = await stat(path)
      values.push(`${path}:${info.size}:${info.mtimeMs}`)
    }
  }
  return values.sort().join('\n')
}

let stopped = false
let requested = false
let building = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopped = true
    console.log(`\n[cache-invalidation] stopping watcher (${signal})`)
  })
}

let previous = await fingerprint(source)
console.log('[cache-invalidation] watching src for TypeScript changes')
while (!stopped) {
  await sleep(400)
  const current = await fingerprint(source)
  if (current === previous) continue
  previous = current
  requested = true
  if (building) continue
  building = true
  while (requested && !stopped) {
    requested = false
    await sleep(120)
    try {
      await buildDevelopmentDistribution()
      console.log('[cache-invalidation] development build updated')
    } catch (error) {
      console.error('[cache-invalidation] build failed; keeping the last usable dist')
      console.error(error instanceof Error ? error.message : error)
    }
  }
  building = false
}
