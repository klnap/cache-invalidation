import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { Suspense } from 'react'
import { getDiagnostic } from '@/diagnostics'

export default function DiagnosticsPage() {
  if (process.env.NODE_ENV !== 'development') notFound()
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
            <strong>Response:</strong> HTTP {diagnostic.response.status}
          </section>
          <h2>Handler result and sanitized logs</h2>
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
