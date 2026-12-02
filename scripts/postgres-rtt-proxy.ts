import { createServer, connect, type Server, type Socket } from 'node:net'

export type TcpLatencyProxyOptions = {
  listenHost?: string
  listenPort: number
  targetHost: string
  targetPort: number
  rttMs: number
}

const parsePort = (value: string | undefined, name: string, allowEphemeral = false): number => {
  const parsed = Number(value)
  const minimum = allowEphemeral ? 0 : 1
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > 65_535) {
    throw new TypeError(`${name} must be a TCP port from ${minimum} to 65535`)
  }
  return parsed
}

const pipeWithDelay = (source: Socket, destination: Socket, delayMs: number): void => {
  source.on('data', (chunk: Buffer) => {
    source.pause()
    const timer = setTimeout(() => {
      if (destination.destroyed) {
        source.destroy()
        return
      }
      destination.write(chunk, () => source.resume())
    }, delayMs)
    timer.unref()
  })
  source.on('end', () => destination.end())
  source.on('error', () => destination.destroy())
  source.on('close', () => {
    if (!destination.destroyed) destination.destroy()
  })
}

/**
 * Task-owned TCP proxy. The delay is applied once to each socket read chunk in
 * both directions (rttMs / 2 each way), with backpressure preserved. TCP read
 * chunks are not packets, so this is a controlled application-stream delay,
 * not a network emulator or geographically remote RTT guarantee.
 */
export const startTcpLatencyProxy = async (options: TcpLatencyProxyOptions): Promise<Server> => {
  if (!Number.isFinite(options.rttMs) || options.rttMs < 0 || options.rttMs > 100) {
    throw new RangeError('rttMs must be between 0 and 100')
  }
  const delayMs = options.rttMs / 2
  const server = createServer((client) => {
    const upstream = connect({ host: options.targetHost, port: options.targetPort })
    client.setNoDelay(true)
    upstream.setNoDelay(true)
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    pipeWithDelay(client, upstream, delayMs)
    pipeWithDelay(upstream, client, delayMs)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.listenPort, options.listenHost ?? '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  return server
}

const option = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`)
  return index < 0 ? undefined : process.argv[index + 1]
}

if (process.argv[1]?.endsWith('postgres-rtt-proxy.ts')) {
  const targetHost = option('target-host')
  if (!targetHost) throw new TypeError('--target-host is required')
  const server = await startTcpLatencyProxy({
    listenHost: option('listen-host') ?? '127.0.0.1',
    listenPort: parsePort(option('listen-port') ?? '0', '--listen-port', true),
    targetHost,
    targetPort: parsePort(option('target-port'), '--target-port'),
    rttMs: Number(option('rtt-ms') ?? 0),
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('TCP proxy did not bind a TCP port')
  process.stdout.write(
    `${JSON.stringify({ host: '127.0.0.1', port: address.port, rttMs: Number(option('rtt-ms') ?? 0) })}\n`,
  )
  const shutdown = () => server.close(() => process.exit(0))
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}
