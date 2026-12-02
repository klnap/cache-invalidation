import { realpathSync, statSync } from 'node:fs'
import path from 'node:path'

export function resolveReleaseTarball(rootDirectory, relativePath) {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    path.isAbsolute(relativePath)
  ) {
    throw new TypeError('Release tarball path must be a non-empty relative path.')
  }

  const root = realpathSync(rootDirectory)
  const candidate = path.resolve(root, relativePath)
  const resolvedRelativePath = path.relative(root, candidate)
  if (
    resolvedRelativePath.length === 0 ||
    resolvedRelativePath === '..' ||
    resolvedRelativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(resolvedRelativePath)
  ) {
    throw new Error('Release tarball path escapes the downloaded artifact directory.')
  }

  const realCandidate = realpathSync(candidate)
  const realRelativePath = path.relative(root, realCandidate)
  if (
    realRelativePath.length === 0 ||
    realRelativePath === '..' ||
    realRelativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(realRelativePath)
  ) {
    throw new Error('Release tarball resolves outside the downloaded artifact directory.')
  }

  if (!statSync(realCandidate).isFile()) {
    throw new TypeError('Release tarball must resolve to a regular file.')
  }

  return realCandidate
}
