import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const rootPath = fileURLToPath(root)
const databaseURL = process.env.CACHE_INVALIDATION_POSTGRES_URL
if (!databaseURL) {
  throw new Error('Set CACHE_INVALIDATION_POSTGRES_URL to a disposable PostgreSQL database')
}
const baseURL = new URL(databaseURL)
if (!['postgres:', 'postgresql:'].includes(baseURL.protocol)) {
  throw new Error('CACHE_INVALIDATION_POSTGRES_URL must use PostgreSQL')
}
const requested = process.argv.find((argument) => argument.startsWith('--rtts='))?.slice(7)
const rtts = (requested ?? '0,2,5,10').split(',').map(Number)
if (rtts.some((rtt) => ![0, 2, 5, 10].includes(rtt))) {
  throw new Error('Supported RTT values are 0, 2, 5, and 10 ms')
}
const reportDirectory = await mkdtemp(join(tmpdir(), 'cache-invalidation-rtt-'))

const runTest = (url: string, rttMs: number): Promise<number> =>
  new Promise((resolve, reject) => {
    process.stdout.write(`\n--- controlled PostgreSQL stream delay: ${rttMs} ms ---\n`)
    const child = spawn(
      process.execPath,
      [
        'test',
        '--timeout=90000',
        '--reporter=junit',
        `--reporter-outfile=${join(reportDirectory, `rtt-${rttMs}.xml`)}`,
        '--test-name-pattern=profiles PostgreSQL mutation SQL separately from interleaved latency samples',
        'tests/integration/transaction-postgres.int.test.ts',
      ],
      {
        cwd: rootPath,
        stdio: 'inherit',
        env: { ...process.env, CACHE_INVALIDATION_POSTGRES_URL: url },
      },
    )
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  })

const runProxy = async (
  rttMs: number,
): Promise<{ child: ReturnType<typeof spawn>; port: number }> => {
  const child = spawn(
    process.execPath,
    [
      'run',
      'scripts/postgres-rtt-proxy.ts',
      '--listen-port',
      '0',
      '--target-host',
      baseURL.hostname,
      '--target-port',
      String(baseURL.port || 5432),
      '--rtt-ms',
      String(rttMs),
    ],
    { cwd: rootPath, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const lines = createInterface({ input: child.stdout! })
  const line = await new Promise<string>((resolve, reject) => {
    lines.once('line', resolve)
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`RTT proxy exited before readiness (${code})`)))
  })
  const ready = JSON.parse(line) as { port: number; rttMs: number }
  if (ready.rttMs !== rttMs || !Number.isInteger(ready.port)) {
    child.kill('SIGTERM')
    throw new Error('RTT proxy returned invalid readiness data')
  }
  return { child, port: ready.port }
}

try {
  for (const rttMs of rtts) {
    if (rttMs === 0) {
      const code = await runTest(databaseURL, rttMs)
      if (code !== 0) process.exitCode = code
      continue
    }
    const { child, port } = await runProxy(rttMs)
    try {
      const proxyURL = new URL(databaseURL)
      proxyURL.hostname = '127.0.0.1'
      proxyURL.port = String(port)
      const code = await runTest(proxyURL.toString(), rttMs)
      if (code !== 0) process.exitCode = code
    } finally {
      child.kill('SIGTERM')
      await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    }
    if (process.exitCode) break
  }
} finally {
  await rm(reportDirectory, { recursive: true, force: true })
}
