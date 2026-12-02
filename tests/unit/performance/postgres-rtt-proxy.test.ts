import { afterEach, describe, expect, it } from 'bun:test'
import { spawn } from 'node:child_process'
import { createServer, connect, type Server, type Socket } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { startTcpLatencyProxy } from '../../../scripts/postgres-rtt-proxy.js'

describe('controlled PostgreSQL TCP proxy', () => {
  let upstream: Server | undefined
  let proxy: Server | undefined
  let client: Socket | undefined
  let cli: ReturnType<typeof spawn> | undefined

  afterEach(async () => {
    client?.destroy()
    if (cli?.pid) {
      cli.kill('SIGTERM')
      await once(cli, 'exit')
    }
    await Promise.all(
      [proxy, upstream]
        .filter((server): server is Server => Boolean(server))
        .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    )
    proxy = undefined
    upstream = undefined
    client = undefined
    cli = undefined
  })

  it('forwards a local TCP exchange with the configured delay in both directions', async () => {
    upstream = createServer((socket) => socket.on('data', (data) => socket.write(data)))
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const upstreamAddress = upstream.address()
    if (!upstreamAddress || typeof upstreamAddress === 'string')
      throw new Error('Expected upstream TCP address')
    proxy = await startTcpLatencyProxy({
      listenPort: 0,
      targetHost: '127.0.0.1',
      targetPort: upstreamAddress.port,
      rttMs: 8,
    })
    const proxyAddress = proxy.address()
    if (!proxyAddress || typeof proxyAddress === 'string')
      throw new Error('Expected proxy TCP address')
    client = connect(proxyAddress.port, '127.0.0.1')
    await once(client, 'connect')
    const started = performance.now()
    const reply = new Promise<Buffer>((resolve) => client!.once('data', resolve))
    client.write('round-trip')
    expect((await reply).toString()).toBe('round-trip')
    expect(performance.now() - started).toBeGreaterThanOrEqual(6)
  })

  it('lets the benchmark CLI request an ephemeral listening port', async () => {
    upstream = createServer((socket) => socket.on('data', (data) => socket.write(data)))
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const upstreamAddress = upstream.address()
    if (!upstreamAddress || typeof upstreamAddress === 'string')
      throw new Error('Expected upstream TCP address')

    cli = spawn(
      process.execPath,
      [
        'run',
        'scripts/postgres-rtt-proxy.ts',
        '--listen-port',
        '0',
        '--target-host',
        '127.0.0.1',
        '--target-port',
        String(upstreamAddress.port),
        '--rtt-ms',
        '0',
      ],
      { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const lines = createInterface({ input: cli.stdout! })
    const ready = await new Promise<{ port: number; rttMs: number }>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('RTT proxy CLI readiness timed out')),
        5_000,
      )
      lines.once('line', (line) => {
        clearTimeout(timeout)
        resolve(JSON.parse(line) as { port: number; rttMs: number })
      })
      cli!.once('error', (error) => {
        clearTimeout(timeout)
        reject(error)
      })
      cli!.once('exit', (code) => {
        clearTimeout(timeout)
        reject(new Error(`RTT proxy CLI exited before readiness (${code})`))
      })
    })

    expect(ready.rttMs).toBe(0)
    expect(ready.port).toBeGreaterThan(0)
  })
})
