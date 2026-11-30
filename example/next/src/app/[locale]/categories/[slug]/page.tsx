import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getCategory, getArticles } from '@/lib/content'

export default function CategoryPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>
}) {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading category…</p>
        </main>
      }
    >
      <CategoryContent params={params} />
    </Suspense>
  )
}

async function CategoryContent({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { locale, slug } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const category = await getCategory(locale, slug)
  if (!category) notFound()
  const listing = await getArticles(locale)
  const articles = listing.items.filter((item) =>
    item.categories?.some((candidate) => candidate.id === category.id),
  )
  return (
    <main>
      <p className='muted'>Cached category detail · {locale}</p>
      <h1>{category.title}</h1>
      <p>{category.description}</p>
      <h2>Articles</h2>
      {articles.map((article) => (
        <p key={article.id}>
          <a href={`/${locale}/articles/${article.slug}`}>{article.title}</a>
        </p>
      ))}
      <p className='muted'>Cache generated: {category.generatedAt}</p>
    </main>
  )
}
