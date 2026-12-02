import { spawnSync } from 'node:child_process'
import { access, cp, lstat, mkdir, mkdtemp, readdir, rename, rm, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type Compile = (outputDirectory: string) => Promise<void>

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export const replaceDistribution = async (root: string, compile: Compile): Promise<void> => {
  const projectRoot = resolve(root)
  const outputDirectory = join(projectRoot, 'dist')
  const stagingRoot = await mkdtemp(join(projectRoot, '.cache-invalidation-build-'))
  const stagedOutput = join(stagingRoot, 'dist')
  const previousOutput = join(stagingRoot, 'previous-dist')
  let previousMoved = false
  let keepStaging = false

  try {
    await compile(stagedOutput)
    const stagedInfo = await lstat(stagedOutput)
    if (!stagedInfo.isDirectory() || stagedInfo.isSymbolicLink()) {
      throw new Error('TypeScript build did not produce a distribution directory')
    }

    if (await exists(outputDirectory)) {
      await rename(outputDirectory, previousOutput)
      previousMoved = true
    }

    try {
      await rename(stagedOutput, outputDirectory)
    } catch (installError) {
      if (previousMoved) {
        try {
          await rename(previousOutput, outputDirectory)
        } catch (restoreError) {
          keepStaging = true
          throw new AggregateError(
            [installError, restoreError],
            `Failed to install the new distribution; the previous build is preserved at ${previousOutput}`,
          )
        }
      }
      throw installError
    }
  } finally {
    if (!keepStaging) await rm(stagingRoot, { recursive: true, force: true })
  }
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const compilerPath = join(projectRoot, 'node_modules/typescript/bin/tsc')

const compileSource = async (outputDirectory: string): Promise<void> => {
  const result = spawnSync(
    process.execPath,
    [compilerPath, '-p', join(projectRoot, 'tsconfig.build.json'), '--outDir', outputDirectory],
    { cwd: projectRoot, stdio: 'inherit' },
  )

  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `TypeScript build failed${result.status === null ? '' : ` (exit ${result.status})`}`,
    )
  }
}

const walkFiles = async (root: string, directory = root): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await walkFiles(root, path)))
    else if (entry.isFile()) files.push(path.slice(root.length + 1))
  }
  return files
}

/** Install a successful development build without ever making dist unavailable. */
export const buildDevelopmentDistribution = async (): Promise<void> => {
  const stagingRoot = await mkdtemp(join(projectRoot, '.cache-invalidation-dev-build-'))
  const stagedOutput = join(stagingRoot, 'dist')
  const outputDirectory = join(projectRoot, 'dist')
  try {
    await compileSource(stagedOutput)
    const stagedFiles = await walkFiles(stagedOutput)
    for (const relativePath of stagedFiles) {
      const source = join(stagedOutput, relativePath)
      const destination = join(outputDirectory, relativePath)
      await mkdir(dirname(destination), { recursive: true })
      const temporary = `${destination}.${process.pid}.tmp`
      await cp(source, temporary)
      await rename(temporary, destination)
    }

    const currentFiles = new Set(stagedFiles)
    for (const oldFile of await walkFiles(outputDirectory)) {
      if (!currentFiles.has(oldFile)) await unlink(join(outputDirectory, oldFile))
    }
  } finally {
    await rm(stagingRoot, { recursive: true, force: true })
  }
}

export const buildDistribution = (): Promise<void> =>
  replaceDistribution(projectRoot, compileSource)

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildDistribution()
}
