import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { buildDevelopmentDistribution } from './build.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const example = join(root, 'example')
const envFile = join(example, '.env')
const apps = ['payload', 'next'] as const
const modes = new Set(['dev', 'db-up', 'db-down', 'production-preview'])
const requestedMode = process.argv[2] ?? 'dev'
if (!modes.has(requestedMode)) throw new Error(`Unknown mode: ${requestedMode}`)

function parseEnv(source: string): Record<string, string> {
  return Object.fromEntries(
    source.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
      return match ? [[match[1]!, match[2]!.replace(/^['"]|['"]$/g, '')]] : []
    }),
  )
}

async function ensureEnv(): Promise<Record<string, string>> {
  try {
    await readFile(envFile, 'utf8')
  } catch {
    await copyFile(join(example, '.env.example'), envFile)
  }
  const values = parseEnv(await readFile(envFile, 'utf8'))
  for (const key of ['CACHE_PAYLOAD_PORT', 'CACHE_NEXT_PORT', 'CACHE_DB_PORT']) {
    if (!values[key])
      values[key] =
        key === 'CACHE_PAYLOAD_PORT' ? '3100' : key === 'CACHE_NEXT_PORT' ? '3200' : '55431'
  }
  await writeFile(
    envFile,
    `${Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n')}\n`,
  )
  let sharedSecret: string | undefined
  for (const app of apps) {
    try {
      const existing = parseEnv(await readFile(join(example, app, '.env.local'), 'utf8'))
      if (
        existing.CACHE_INVALIDATION_SECRET &&
        !existing.CACHE_INVALIDATION_SECRET.startsWith('replace-')
      )
        sharedSecret = existing.CACHE_INVALIDATION_SECRET
    } catch {}
  }
  sharedSecret ??= `whsec_${randomBytes(32).toString('base64')}`
  for (const app of apps) {
    const path = join(example, app, '.env.local')
    let contents: string
    try {
      contents = await readFile(path, 'utf8')
    } catch {
      contents = await readFile(join(example, app, '.env.example'), 'utf8')
    }
    const replacements =
      app === 'payload'
        ? {
            DATABASE_URL: `postgres://cache_dev:cache_dev_only@127.0.0.1:${values.CACHE_DB_PORT}/cache_invalidation_dev`,
            CACHE_INVALIDATION_URL: `http://localhost:${values.CACHE_NEXT_PORT}/api/invalidate`,
            CACHE_INVALIDATION_SECRET: sharedSecret,
            PAYLOAD_SECRET: randomBytes(32).toString('hex'),
            PLAYGROUND_USER_EMAIL: 'editor@example.local',
            PLAYGROUND_USER_PASSWORD: randomBytes(18).toString('base64url'),
            NEXT_PUBLIC_SERVER_URL: `http://localhost:${values.CACHE_PAYLOAD_PORT}`,
          }
        : {
            PAYLOAD_URL: `http://localhost:${values.CACHE_PAYLOAD_PORT}`,
            CACHE_INVALIDATION_SECRET: sharedSecret,
          }
    const current = parseEnv(contents)
    for (const [key, value] of Object.entries(replacements)) {
      if (
        (key === 'PAYLOAD_SECRET' || key === 'PLAYGROUND_USER_PASSWORD') &&
        current[key] &&
        !current[key]!.startsWith('replace-')
      )
        continue
      const line = new RegExp(`^${key}=.*$`, 'm')
      contents = line.test(contents)
        ? contents.replace(line, `${key}=${value}`)
        : `${contents.trimEnd()}\n${key}=${value}\n`
    }
    await writeFile(path, contents)
  }
  return parseEnv(await readFile(envFile, 'utf8'))
}

function run(command: string, args: string[], cwd = root): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed with status ${result.status}`)
}

function checkPort(port: number, label: string): Promise<void> {
  return new Promise((resolveCheck, reject) => {
    const server = createServer()
    server.once('error', () =>
      reject(
        new Error(
          `${label} port ${port} is already in use. Change ${label === 'Payload' ? 'CACHE_PAYLOAD_PORT' : 'CACHE_NEXT_PORT'} in example/.env and restart.`,
        ),
      ),
    )
    server.listen(port, '127.0.0.1', () =>
      server.close((error) => (error ? reject(error) : resolveCheck())),
    )
  })
}

function compose(action: 'up' | 'stop', dbPort: string): void {
  run('docker', [
    'compose',
    '--env-file',
    envFile,
    '-f',
    join(example, 'compose.yaml'),
    ...(action === 'up' ? ['up', '-d', '--wait'] : ['stop']),
  ])
  if (action === 'up')
    console.log(
      `[cache-invalidation] PostgreSQL ready at 127.0.0.1:${dbPort} (cache_invalidation_dev)`,
    )
}

const env = await ensureEnv()
if (requestedMode === 'db-up') {
  run('docker', ['version', '--format', '{{.Server.Version}}'])
  compose('up', env.CACHE_DB_PORT!)
  process.exit(0)
}
if (requestedMode === 'db-down') {
  compose('stop', env.CACHE_DB_PORT!)
  process.exit(0)
}
run('bun', ['--version'])
run('docker', ['version', '--format', '{{.Server.Version}}'])
if (requestedMode === 'production-preview') {
  run('bun', ['run', 'scripts/preview.ts'])
  process.exit(0)
}

await checkPort(Number(env.CACHE_PAYLOAD_PORT), 'Payload')
await checkPort(Number(env.CACHE_NEXT_PORT), 'Next.js')
compose('up', env.CACHE_DB_PORT!)
await buildDevelopmentDistribution()
console.log('[cache-invalidation] initial local package build ready')

type Child = ReturnType<typeof spawn> & { processGroup?: number }
const children: Child[] = []
let shuttingDown = false
const launch = (name: string, cwd: string, args: string[], port?: string) => {
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...(port ? { PORT: port } : {}) },
    detached: process.platform !== 'win32',
  }) as Child
  child.processGroup = child.pid
  child.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[cache-invalidation] ${name} exited (${code ?? 'signal'})`)
      void shutdown('SIGTERM', code ?? 1)
    }
  })
  children.push(child)
}
const shutdown = async (signal: NodeJS.Signals, code = 0) => {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of children) {
    if (child.pid) {
      try {
        if (child.processGroup) process.kill(-child.processGroup, signal)
        else child.kill(signal)
      } catch {}
    }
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

launch('package watcher', root, ['run', 'scripts/watch.ts'])
launch('Payload application', join(example, 'payload'), ['run', 'dev'], env.CACHE_PAYLOAD_PORT)
launch('Next.js consumer', join(example, 'next'), ['run', 'dev'], env.CACHE_NEXT_PORT)
console.log(`[cache-invalidation] Payload Admin: http://localhost:${env.CACHE_PAYLOAD_PORT}/admin`)
console.log(`[cache-invalidation] Next.js consumer: http://localhost:${env.CACHE_NEXT_PORT}/en`)
console.log(`[cache-invalidation] diagnostics: http://localhost:${env.CACHE_NEXT_PORT}/diagnostics`)

await new Promise<void>(() => {})
