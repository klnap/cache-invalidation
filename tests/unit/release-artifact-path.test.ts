import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'bun:test'
import { resolveReleaseTarball } from '../../scripts/release-artifact-path.mjs'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

function createRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'cache-invalidation-pack-'))
  roots.push(root)
  mkdirSync(path.join(root, 'package'))
  writeFileSync(path.join(root, 'package', 'release.tgz'), 'test archive')
  return root
}

it('resolves a regular tarball within the artifact directory', () => {
  const root = createRoot()
  expect(resolveReleaseTarball(root, 'package/release.tgz')).toBe(
    path.join(root, 'package', 'release.tgz'),
  )
})

it('rejects absolute paths and traversal outside the artifact directory', () => {
  const root = createRoot()
  expect(() => resolveReleaseTarball(root, path.resolve(root, 'package/release.tgz'))).toThrow(
    'non-empty relative path',
  )
  expect(() => resolveReleaseTarball(root, '../../outside.tgz')).toThrow(
    'escapes the downloaded artifact directory',
  )
})

it('rejects a symlink that resolves outside the artifact directory', () => {
  const root = createRoot()
  const outside = path.join(root, '..', `outside-${path.basename(root)}.tgz`)
  writeFileSync(outside, 'outside')
  roots.push(outside)
  symlinkSync(outside, path.join(root, 'package', 'linked.tgz'))
  expect(() => resolveReleaseTarball(root, 'package/linked.tgz')).toThrow(
    'resolves outside the downloaded artifact directory',
  )
})
