import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import './styles.css'

export const metadata: Metadata = {
  title: 'Cache Invalidation Playground',
  description: 'Local Payload to Next.js cache invalidation example.',
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang='en'>
      <body>
        <header>
          <a href='/en'>Cache Journal</a>
          <nav>
            <a href='/en/articles'>Articles</a>
            <a href='/en/categories'>Categories</a>
            <a href='/diagnostics'>Diagnostics</a>
            <a href='http://localhost:3100/admin' target='_blank' rel='noreferrer'>
              Payload Admin ↗
            </a>
          </nav>
        </header>
        {children}
      </body>
    </html>
  )
}
