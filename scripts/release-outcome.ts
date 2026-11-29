type JobResult = 'success' | 'failure' | 'cancelled' | 'skipped'

type ReleaseOutcomeInput = {
  prepare: JobResult
  mode: string
  version: JobResult
  pack: JobResult
  publish: JobResult
  metadata: JobResult
  published: string
}

export function releaseOutcome(
  input: ReleaseOutcomeInput,
): 'bootstrap-required' | 'no-release' | 'versioned' | 'published' {
  if (input.prepare !== 'success')
    throw new Error(`Release preparation ended with ${input.prepare}.`)

  if (input.mode === 'bootstrap-required') {
    if (
      [input.version, input.pack, input.publish, input.metadata].some(
        (result) => result !== 'skipped',
      )
    ) {
      throw new Error('The release workflow ran before the 0.0.0 package bootstrap was public.')
    }
    return 'bootstrap-required'
  }

  if (input.mode === 'none') {
    if (
      [input.version, input.pack, input.publish, input.metadata].some(
        (result) => result !== 'skipped',
      )
    ) {
      throw new Error('The no-release mode ran a release job.')
    }
    return 'no-release'
  }

  if (input.mode === 'version') {
    if (
      input.version !== 'success' ||
      [input.pack, input.publish, input.metadata].some((result) => result !== 'skipped')
    ) {
      throw new Error('Changesets versioning did not complete cleanly.')
    }
    return 'versioned'
  }

  if (input.mode === 'publish') {
    if (
      input.version !== 'skipped' ||
      input.pack !== 'success' ||
      input.publish !== 'success' ||
      input.metadata !== 'success'
    ) {
      throw new Error('The release was not packed, published, and finalized successfully.')
    }
    if (input.published !== 'true') {
      throw new Error('npm publication did not complete; inspect npm before retrying.')
    }
    return 'published'
  }

  throw new Error(`Unknown Changesets release mode: ${input.mode || '(empty)'}.`)
}

if (import.meta.main) {
  const result = releaseOutcome({
    prepare: process.env.PREPARE_RESULT as JobResult,
    mode: process.env.RELEASE_MODE ?? '',
    version: process.env.VERSION_RESULT as JobResult,
    pack: process.env.PACK_RESULT as JobResult,
    publish: process.env.PUBLISH_RESULT as JobResult,
    metadata: process.env.METADATA_RESULT as JobResult,
    published: process.env.PUBLISHED ?? '',
  })

  const messages = {
    'bootstrap-required': 'The 0.0.0 npm bootstrap is not public; Changesets were left untouched.',
    'no-release': 'No release required; no npm publication occurred.',
    versioned: 'Changesets Release PR was created or updated; no npm publication occurred.',
    published: 'npm publication and GitHub release metadata completed successfully.',
  }
  console.log(messages[result])
}
