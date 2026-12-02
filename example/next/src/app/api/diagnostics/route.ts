import { connection } from 'next/server'
import { getDiagnostic } from '@/diagnostics'

export async function GET() {
  if (process.env.NODE_ENV !== 'development') {
    return new Response(null, { status: 404 })
  }
  await connection()
  return Response.json(
    getDiagnostic() ?? { message: 'No invalidation request received in this Next.js process yet.' },
  )
}
