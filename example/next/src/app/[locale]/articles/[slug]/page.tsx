import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { getArticle } from '@/lib/content'

export const instant = false

export default async function ArticlePage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>
}) {
  await connection()
  const { locale, slug } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const article = await getArticle(locale, slug)
  if (!article) notFound()

  return (
    <main>
      <p className='muted'>Cached detail · {locale}</p>
      <h1>{article.title}</h1>
      <p>{article.excerpt}</p>
      {article.hero ? (
        <img className='article-hero' src={article.hero.url} alt={article.hero.alt} />
      ) : null}
      <p>By {article.author?.name ?? 'Unknown author'}</p>
      <p>
        Categories: {article.categories?.map((category) => category.title).join(', ') || 'None'}
      </p>
      <p className='muted'>Cache generated: {article.generatedAt}</p>
      <a href={`/${locale}/articles`}>← All articles</a>
    </main>
  )
}
