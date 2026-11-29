import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { replaceDistribution } from '../../scripts/build.ts'

const temporaryRoots: string[] = []

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'cache-invalidation-build-test-'))
  temporaryRoots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

describe('replaceDistribution', () => {
  it('preserves the previous distribution when compilation fails', async () => {
    const root = await makeRoot()
    const previous = join(root, 'dist')
    await mkdir(previous)
    await writeFile(join(previous, 'index.js'), 'previous build')

    await expect(
      replaceDistribution(root, async (stagedOutput) => {
        await mkdir(stagedOutput)
        await writeFile(join(stagedOutput, 'index.js'), 'partial build')
        throw new Error('compile failed')
      }),
    ).rejects.toThrow('compile failed')

    expect(await readFile(join(previous, 'index.js'), 'utf8')).toBe('previous build')
  })

  it('replaces the complete distribution and removes files absent from the new build', async () => {
    const root = await makeRoot()
    const previous = join(root, 'dist')
    await mkdir(previous)
    await writeFile(join(previous, 'stale.js'), 'stale')

    await replaceDistribution(root, async (stagedOutput) => {
      await mkdir(stagedOutput)
      await writeFile(join(stagedOutput, 'index.js'), 'new build')
    })

    expect(await readFile(join(previous, 'index.js'), 'utf8')).toBe('new build')
    await expect(readFile(join(previous, 'stale.js'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
