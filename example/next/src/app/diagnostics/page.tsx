import { getDiagnostic } from '@/diagnostics'
import { connection } from 'next/server'
import { Suspense } from 'react'

export default function DiagnosticsPage() {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading diagnostics…</p>
        </main>
      }
    >
      <DiagnosticsContent />
    </Suspense>
  )
}

async function DiagnosticsContent() {
  await connection()
  const diagnostic = getDiagnostic()
  return (
    <main>
      <h1>Invalidation diagnostics</h1>
      <p>
        Development-only, in-memory view of the most recent signed Payload delivery. The signing
        secret is never shown.
      </p>
      {diagnostic ? (
        <>
          <section className='panel'>
            <strong>Last received:</strong> {diagnostic.receivedAt}
            <br />
            <strong>Event:</strong> {diagnostic.event.type} ·{' '}
            {diagnostic.event.operation ?? 'change'}
            <br />
            <strong>Response:</strong> HTTP {diagnostic.response.status}
          </section>
          <h2>Resource snapshots</h2>
          <pre>{JSON.stringify(diagnostic.event.resource, null, 2)}</pre>
          <h2>Resolved operations passed by the configured rule</h2>
          <pre>{JSON.stringify(diagnostic.resolved, null, 2)}</pre>
          <h2>Actual handler result and logs</h2>
          <pre>
            {JSON.stringify({ response: diagnostic.response.body, logs: diagnostic.logs }, null, 2)}
          </pre>
        </>
      ) : (
        <p className='panel'>
          No invalidation request received in this process yet. Edit or publish content in Payload,
          then refresh this page.
        </p>
      )}
    </main>
  )
}
