type JobResult = 'success' | 'failure' | 'cancelled' | 'skipped'

type ReleaseOutcomeInput = {
  prepare: JobResult
  mode: string
  version: JobResult
  pack: JobResult
  stage: JobResult
  staged: string
}

export function releaseOutcome(
  input: ReleaseOutcomeInput,
): 'bootstrap-required' | 'no-release' | 'versioned' | 'staged' {
  if (input.prepare !== 'success')
    throw new Error(`Release preparation ended with ${input.prepare}.`)

  if (input.mode === 'bootstrap-required') {
    if ([input.version, input.pack, input.stage].some((result) => result !== 'skipped')) {
      throw new Error('The release workflow ran before the 0.0.0 package bootstrap was public.')
    }
    return 'bootstrap-required'
  }

  if (input.mode === 'none') {
    if ([input.version, input.pack, input.stage].some((result) => result !== 'skipped')) {
      throw new Error('The no-release mode ran a release job.')
    }
    return 'no-release'
  }

  if (input.mode === 'version') {
    if (
      input.version !== 'success' ||
      [input.pack, input.stage].some((result) => result !== 'skipped')
    ) {
      throw new Error('Changesets versioning did not complete cleanly.')
    }
    return 'versioned'
  }

  if (input.mode === 'publish') {
    if (input.version !== 'skipped' || input.pack !== 'success' || input.stage !== 'success') {
      throw new Error('The release was not packed and staged successfully.')
    }
    if (input.staged !== 'true') {
      throw new Error('npm staged publishing did not complete; inspect npm before retrying.')
    }
    return 'staged'
  }

  throw new Error(`Unknown Changesets release mode: ${input.mode || '(empty)'}.`)
}

if (import.meta.main) {
  const result = releaseOutcome({
    prepare: process.env.PREPARE_RESULT as JobResult,
    mode: process.env.RELEASE_MODE ?? '',
    version: process.env.VERSION_RESULT as JobResult,
    pack: process.env.PACK_RESULT as JobResult,
    stage: process.env.STAGE_RESULT as JobResult,
    staged: process.env.STAGED ?? '',
  })

  const messages = {
    'bootstrap-required': 'The 0.0.0 npm bootstrap is not public; Changesets were left untouched.',
    'no-release': 'No release required; no npm publication occurred.',
    versioned: 'Changesets Release PR was created or updated; no npm publication occurred.',
    staged:
      'The npm artifact was staged; maintainer approval is still required before publication.',
  }
  console.log(messages[result])
}
