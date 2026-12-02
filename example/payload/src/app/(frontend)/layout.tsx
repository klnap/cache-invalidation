import type { ReactNode } from 'react'

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang='en'>
      <body
        style={{ fontFamily: 'system-ui', margin: '3rem auto', maxWidth: 760, padding: '0 1rem' }}
      >
        {children}
      </body>
    </html>
  )
}
