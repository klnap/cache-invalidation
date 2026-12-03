import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getArticles, getHomepage } from '@/lib/content'

export default function Home({ params }: { params: Promise<{ locale: string }> }) {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading cached homepage…</p>
        </main>
      }
    >
      <HomeContent params={params} />
    </Suspense>
  )
}

async function HomeContent({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const [data, homepage] = await Promise.all([getArticles(locale), getHomepage(locale)])
  return (
    <main>
      <p className='muted'>
        Cached homepage · {locale} · {homepage.settings?.siteName}
      </p>
      <h1>{homepage.title || 'Stories worth sharing'}</h1>
      <p>
        {homepage.intro ||
          'Cached from Payload. Change a published article, category, or homepage global in the CMS to see invalidation.'}
      </p>
      <p>
        <Link href={`/${locale}/articles`}>Browse all articles →</Link>
      </p>
      <h2>Latest articles</h2>
      {data.items.map((article) => (
        <article key={article.id}>
          <h3>
            <Link href={`/${locale}/articles/${article.slug}`}>{article.title}</Link>
          </h3>
          <p>{article.excerpt}</p>
          <small>By {article.author?.name ?? 'Unknown author'}</small>
        </article>
      ))}
      <p
        className='muted'
        data-cache-computation='homepage-global'
        data-cache-generation={homepage.generationId}
      >
        Cache generated: {homepage.generatedAt} (listing {data.generatedAt})
      </p>
    </main>
  )
}
