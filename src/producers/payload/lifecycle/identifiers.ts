/** Reads the public route slug needed to compare orderable media dependents. */
export const readCollectionIdentity = (doc: Record<string, unknown>): { routeSlug?: string } => {
  const slug = typeof doc.slug === 'string' && doc.slug.length > 0 ? doc.slug : undefined
  return slug ? { routeSlug: slug } : {}
}
