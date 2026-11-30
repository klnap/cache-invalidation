import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getArticle } from '@/lib/content'

export default function ArticlePage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>
}) {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading article…</p>
        </main>
      }
    >
      <ArticleContent params={params} />
    </Suspense>
  )
}

async function ArticleContent({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const article = await getArticle(locale, slug)
  if (!article) notFound()
  return (
    <main>
      <p className='muted'>Cached detail · {locale}</p>
      <h1>{article.title}</h1>
      <p>{article.excerpt}</p>
      <p>By {article.author?.name ?? 'Unknown author'}</p>
      <p>
        Categories: {article.categories?.map((category) => category.title).join(', ') || 'None'}
      </p>
      <section>
        {article.body?.root ? (
          <p>
            Rich text content is stored in Payload. Edit title, excerpt, relationships, or slug to
            observe invalidation.
          </p>
        ) : null}
      </section>
      <p className='muted'>Cache generated: {article.generatedAt}</p>
      <a href={`/${locale}/articles`}>← All articles</a>
    </main>
  )
}
