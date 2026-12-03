import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Suspense } from 'react'
import { getCategories } from '@/lib/content'

export default function CategoriesPage({ params }: { params: Promise<{ locale: string }> }) {
  return (
    <Suspense
      fallback={
        <main>
          <p>Loading categories…</p>
        </main>
      }
    >
      <CategoriesContent params={params} />
    </Suspense>
  )
}

async function CategoriesContent({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params
  if (locale !== 'en' && locale !== 'pl') notFound()
  const data = await getCategories(locale)
  return (
    <main>
      <p className='muted'>Cached category listing · {locale}</p>
      <h1>Categories</h1>
      {data.items.map((category) => (
        <article key={category.id}>
          <h2>
            <Link href={`/${locale}/categories/${category.slug}`}>{category.title}</Link>
          </h2>
          <p>{category.description}</p>
        </article>
      ))}
      <p
        className='muted'
        data-cache-computation='category-list'
        data-cache-generation={data.generationId}
      >
        Cache generated: {data.generatedAt}
      </p>
    </main>
  )
}
