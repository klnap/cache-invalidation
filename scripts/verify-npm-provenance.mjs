import { readFileSync } from 'node:fs'

const SLSA_PROVENANCE_V1 = 'https://slsa.dev/provenance/v1'
const IN_TOTO_STATEMENT_V1 = 'https://in-toto.io/Statement/v1'

const fail = (message) => {
  throw new Error(`npm provenance verification failed: ${message}`)
}

const readSlsaStatement = (attestation) => {
  const encoded = attestation?.bundle?.dsseEnvelope?.payload
  if (typeof encoded !== 'string' || encoded.length === 0) {
    fail('npm-verified SLSA bundle has no DSSE payload')
  }
  try {
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  } catch {
    fail('npm-verified SLSA bundle contains an invalid DSSE payload')
  }
}

/**
 * Checks the source identity claims inside bundles already verified by `npm audit signatures`.
 * Signature and registry-integrity verification are deliberately delegated to npm; this function
 * binds that verified statement to this package, repository, release workflow, and source commit.
 */
export const verifyNpmProvenanceIdentity = (
  report,
  { name, version, sourceSha, repository, workflowPath, expectedIntegrity },
) => {
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) fail('expected a full source commit SHA')
  const integrityMatch = /^sha512-([A-Za-z0-9+/]+={0,2})$/u.exec(expectedIntegrity ?? '')
  if (!integrityMatch) fail('registry package metadata has no SHA-512 integrity')
  const expectedSha512 = Buffer.from(integrityMatch[1], 'base64').toString('hex')
  if (expectedSha512.length !== 128) fail('registry SHA-512 integrity is malformed')
  if (Buffer.from(expectedSha512, 'hex').toString('base64') !== integrityMatch[1]) {
    fail('registry SHA-512 integrity is not canonical base64')
  }

  const records = Array.isArray(report?.verified) ? report.verified : []
  const packageRecords = records.filter((item) => item?.name === name && item?.version === version)
  if (packageRecords.length !== 1) {
    fail(`expected one npm-verified record for ${name}@${version}`)
  }
  const record = packageRecords[0]
  if (record.registry !== 'https://registry.npmjs.org/') {
    fail('package was not verified from the public npm registry')
  }

  const attestations = Array.isArray(record.attestationBundles) ? record.attestationBundles : []
  const slsa = attestations.filter((item) => item?.predicateType === SLSA_PROVENANCE_V1)
  if (slsa.length !== 1) fail('expected one npm-verified SLSA provenance bundle')

  const statement = readSlsaStatement(slsa[0])
  if (statement?._type !== IN_TOTO_STATEMENT_V1) {
    fail('signed payload is not an in-toto Statement v1')
  }
  if (statement?.predicateType !== SLSA_PROVENANCE_V1) {
    fail('signed statement predicate type does not match SLSA provenance v1')
  }
  const subjectName = `pkg:npm/${name.replaceAll('@', '%40')}@${version}`
  const subject = Array.isArray(statement?.subject)
    ? statement.subject.find((item) => item?.name === subjectName)
    : undefined
  if (!subject || subject.digest?.sha512 !== expectedSha512) {
    fail('SLSA subject does not match the registry package name, version, and integrity')
  }

  const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow
  if (
    workflow?.repository !== repository ||
    workflow?.ref !== 'refs/heads/main' ||
    workflow?.path !== workflowPath
  ) {
    fail('SLSA workflow identity does not match the protected release source')
  }

  const expectedDependencyUri = `git+${repository}@refs/heads/main`
  const sourceDependency = statement.predicate?.buildDefinition?.resolvedDependencies?.find(
    (dependency) => dependency?.uri === expectedDependencyUri,
  )
  if (sourceDependency?.digest?.gitCommit !== sourceSha) {
    fail('SLSA source dependency does not match the expected release commit')
  }

  return { name, version, sourceSha, repository, workflowPath, predicateType: SLSA_PROVENANCE_V1 }
}

if (import.meta.main) {
  const reportPath = process.env.NPM_SIGNATURE_REPORT
  if (!reportPath) fail('NPM_SIGNATURE_REPORT is required')
  const result = verifyNpmProvenanceIdentity(JSON.parse(readFileSync(reportPath, 'utf8')), {
    name: process.env.RELEASE_PACKAGE_NAME ?? '@klnap/cache-invalidation',
    version: process.env.RELEASE_VERSION,
    sourceSha: process.env.RELEASE_SOURCE_SHA,
    repository: process.env.RELEASE_REPOSITORY ?? 'https://github.com/klnap/cache-invalidation',
    workflowPath: process.env.RELEASE_WORKFLOW_PATH ?? '.github/workflows/release.yml',
    expectedIntegrity: process.env.RELEASE_EXPECTED_INTEGRITY,
  })
  console.log(
    `Verified npm provenance identity for ${result.name}@${result.version} from ${result.sourceSha}.`,
  )
}
