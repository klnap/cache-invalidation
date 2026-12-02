import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const example = join(root, 'example')
const payloadDir = join(example, 'payload')
const nextDir = join(example, 'next')
const run = (cwd: string, args: string[], overrides: Record<string, string> = {}) => {
  const result = spawnSync(process.execPath, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...overrides },
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed (${result.status})`)
}
const checkPort = (port: number) =>
  new Promise<void>((resolvePort, reject) => {
    const server = createServer()
    server.once('error', () =>
      reject(
        new Error(
          `Production preview port ${port} is already in use. Stop the process using it or set PREVIEW_PAYLOAD_PORT / PREVIEW_NEXT_PORT.`,
        ),
      ),
    )
    server.listen(port, '127.0.0.1', () =>
      server.close((error) => (error ? reject(error) : resolvePort())),
    )
  })

if (!process.env.DATABASE_URL) run(root, ['run', 'scripts/dev.ts', 'db-up'])
else console.log('[cache-invalidation] using the caller-provided DATABASE_URL')
const payloadPort = process.env.PREVIEW_PAYLOAD_PORT ?? '3110'
const nextPort = process.env.PREVIEW_NEXT_PORT ?? '3210'
const payloadDistDir = process.env.PREVIEW_PAYLOAD_DIST_DIR ?? '.next-production'
const nextDistDir = process.env.PREVIEW_NEXT_DIST_DIR ?? '.next-production'
await checkPort(Number(payloadPort))
await checkPort(Number(nextPort))
run(root, ['run', 'build'])
const payloadEnv = {
  PORT: payloadPort,
  NEXT_DIST_DIR: payloadDistDir,
  NEXT_PUBLIC_SERVER_URL: `http://127.0.0.1:${payloadPort}`,
  CACHE_INVALIDATION_URL: `http://127.0.0.1:${nextPort}/api/invalidate`,
  CACHE_INVALIDATION_ALLOW_INSECURE: 'true',
}
const nextEnv = {
  PORT: nextPort,
  NEXT_DIST_DIR: nextDistDir,
  PAYLOAD_URL: `http://127.0.0.1:${payloadPort}`,
}
console.log('[cache-invalidation] building the Payload producer (production mode)')
run(payloadDir, ['run', 'build'], payloadEnv)
console.log('[cache-invalidation] building the Next.js consumer (production mode)')
run(nextDir, ['run', 'build'], nextEnv)

const children: Array<ReturnType<typeof spawn>> = []
let stopping = false
const descendants = (rootPid: number): number[] => {
  if (process.platform === 'win32') return []
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number))
  const byParent = new Map<number, number[]>()
  for (const [pid, ppid] of rows)
    if (pid && ppid) byParent.set(ppid, [...(byParent.get(ppid) ?? []), pid])
  const collect = (pid: number): number[] =>
    (byParent.get(pid) ?? []).flatMap((child) => [...collect(child), child])
  return collect(rootPid)
}
const shutdown = async (signal: NodeJS.Signals, code = 0) => {
  if (stopping) return
  stopping = true
  console.log(`[cache-invalidation] stopping production preview (${signal})`)
  for (const child of children)
    if (child.pid) {
      for (const pid of descendants(child.pid)) {
        try {
          process.kill(pid, 'SIGTERM')
        } catch {}
      }
      try {
        process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM')
      } catch {}
    }
  await Promise.all(
    children.map((child) =>
      Promise.race([
        new Promise<void>((done) => child.once('exit', () => done())),
        new Promise<void>((done) => setTimeout(done, 1500)),
      ]),
    ),
  )
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void shutdown(signal)
  })
const start = (label: string, cwd: string, port: string, overrides: Record<string, string>) => {
  const next = join(root, 'node_modules/.bin/next')
  const child = spawn(next, ['start'], {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...overrides, PORT: port },
    detached: process.platform !== 'win32',
  })
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`[cache-invalidation] ${label} exited (${code ?? 'signal'})`)
      void shutdown('SIGTERM', code ?? 1)
    }
  })
  children.push(child)
}
start('Payload production app', payloadDir, payloadPort, payloadEnv)
start('Next production app', nextDir, nextPort, nextEnv)
console.log(`[cache-invalidation] production Payload Admin: http://localhost:${payloadPort}/admin`)
console.log(`[cache-invalidation] production Next consumer: http://localhost:${nextPort}/en`)
console.log(`[cache-invalidation] production diagnostics: http://localhost:${nextPort}/diagnostics`)
await new Promise<void>(() => {})
