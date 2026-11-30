import { getDiagnostic } from '@/diagnostics'
import { connection } from 'next/server'

export async function GET() {
  await connection()
  return Response.json(
    getDiagnostic() ?? { message: 'No invalidation request received in this Next.js process yet.' },
  )
}
