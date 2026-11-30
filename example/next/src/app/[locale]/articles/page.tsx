import Link from 'next/link'
import { Suspense } from 'react'
import { getArticles } from '@/lib/content'
import { notFound } from 'next/navigation'

export default function ArticlesPage({ params }: { params: Promise<{ locale: string }> }) {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading article listing…</p>
        </main>
      }
    >
      <ArticlesContent params={params} />
    </Suspense>
  )
}

async function ArticlesContent({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const data = await getArticles(locale)
  return (
    <main>
      <p className='muted'>Cached listing · {locale}</p>
      <h1>Articles</h1>
      {data.items.map((article) => (
        <article key={article.id}>
          <h2>
            <Link href={`/${locale}/articles/${article.slug}`}>{article.title}</Link>
          </h2>
          <p>{article.excerpt}</p>
          <small>Author: {article.author?.name ?? 'Unknown'}</small>
        </article>
      ))}
      <p className='muted'>Cache generated: {data.generatedAt}</p>
    </main>
  )
}
