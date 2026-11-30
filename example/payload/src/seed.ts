import { getPayload } from 'payload'
import config from './payload.config'

const payload = await getPayload({ config })
const userEmail = process.env.PLAYGROUND_USER_EMAIL ?? 'editor@example.local'
const userPassword = process.env.PLAYGROUND_USER_PASSWORD
const user = await payload.find({
  collection: 'users',
  where: { email: { equals: userEmail } },
  limit: 1,
})
if (!user.docs[0]) {
  if (!userPassword || userPassword === 'replace-by-bun-run-dev')
    throw new Error(
      'Set PLAYGROUND_USER_PASSWORD in example/payload/.env.local before seeding the editor account.',
    )
  await payload.create({
    collection: 'users',
    data: { email: userEmail, password: userPassword, name: 'Playground Editor' },
  })
} else if (userPassword && userPassword !== 'replace-by-bun-run-dev') {
  await payload.update({
    collection: 'users',
    id: user.docs[0].id,
    data: { password: userPassword },
  })
}

for (const [slug, title] of [
  ['engineering', 'Engineering'],
  ['field-notes', 'Field Notes'],
] as const) {
  const found = await payload.find({
    collection: 'categories',
    where: { slug: { equals: slug } },
    limit: 1,
  })
  if (!found.docs[0])
    await payload.create({ collection: 'categories', locale: 'en', data: { slug, title } })
}
const authorResult = await payload.find({
  collection: 'authors',
  where: { slug: { equals: 'mira-novak' } },
  limit: 1,
})
const author =
  authorResult.docs[0] ??
  (await payload.create({
    collection: 'authors',
    locale: 'en',
    data: { slug: 'mira-novak', name: 'Mira Novak', bio: 'Writer and editor.' },
  }))
for (const [slug, title, categorySlug] of [
  ['cache-basics', 'A practical guide to cache invalidation', 'engineering'],
  ['field-journal', 'Notes from the field', 'field-notes'],
] as const) {
  const found = await payload.find({
    collection: 'articles',
    where: { slug: { equals: slug } },
    locale: 'en',
    limit: 1,
  })
  if (!found.docs[0]) {
    const category = await payload.find({
      collection: 'categories',
      where: { slug: { equals: categorySlug } },
      limit: 1,
    })
    await payload.create({
      collection: 'articles',
      locale: 'en',
      draft: false,
      data: {
        slug,
        title,
        excerpt: 'Synthetic content for the local playground.',
        author: author.id,
        categories: category.docs.map((item) => item.id),
        _status: 'published',
      },
    })
  }
}
const homepage = await payload.findGlobal({ slug: 'homepage', locale: 'en' })
if (!homepage.title)
  await payload.updateGlobal({
    slug: 'homepage',
    locale: 'en',
    data: {
      title: 'Stories worth sharing',
      intro: 'A small local content set for exercising cache invalidation.',
    },
  })
const settings = await payload.findGlobal({ slug: 'site-settings', locale: 'en' })
if (!settings.siteName)
  await payload.updateGlobal({
    slug: 'site-settings',
    locale: 'en',
    data: { siteName: 'Local Cache Journal', description: 'A synthetic development site.' },
  })
console.log('Seeded the cache-invalidation playground without replacing existing content.')
// The plugin schedules best-effort delivery one second after a Local API write.
// Give local webhook requests time to finish, then close this short-lived CLI process.
await new Promise((resolve) => setTimeout(resolve, 3_000))
const closeDatabase = payload.db.destroy?.().catch(() => undefined)
if (closeDatabase)
  await Promise.race([closeDatabase, new Promise((resolve) => setTimeout(resolve, 500))])
process.exit(0)
