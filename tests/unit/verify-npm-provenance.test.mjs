import { describe, expect, it } from 'bun:test'
import { verifyNpmProvenanceIdentity } from '../../scripts/verify-npm-provenance.mjs'

const name = '@klnap/cache-invalidation'
const version = '0.3.0'
const sourceSha = 'a'.repeat(40)
const repository = 'https://github.com/klnap/cache-invalidation'
const workflowPath = '.github/workflows/release.yml'
const sha512 = 'ab'.repeat(64)
const expectedIntegrity = `sha512-${Buffer.from(sha512, 'hex').toString('base64')}`

const report = () => {
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [
      {
        name: `pkg:npm/%40klnap/cache-invalidation@${version}`,
        digest: { sha512 },
      },
    ],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: { repository, ref: 'refs/heads/main', path: workflowPath },
        },
        resolvedDependencies: [
          {
            uri: `git+${repository}@refs/heads/main`,
            digest: { gitCommit: sourceSha },
          },
        ],
      },
    },
  }
  return {
    verified: [
      {
        name,
        version,
        registry: 'https://registry.npmjs.org/',
        attestationBundles: [
          {
            predicateType: 'https://slsa.dev/provenance/v1',
            bundle: {
              dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') },
            },
          },
        ],
      },
    ],
  }
}

const input = () => ({ name, version, sourceSha, repository, workflowPath, expectedIntegrity })

describe('verifyNpmProvenanceIdentity', () => {
  it('accepts npm-verified provenance for the exact package, workflow, and commit', () => {
    expect(verifyNpmProvenanceIdentity(report(), input())).toEqual({
      name,
      version,
      sourceSha,
      repository,
      workflowPath,
      predicateType: 'https://slsa.dev/provenance/v1',
    })
  })

  it('rejects a provenance bundle from another repository', () => {
    const data = report()
    const statement = JSON.parse(
      Buffer.from(data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload, 'base64'),
    )
    statement.predicate.buildDefinition.externalParameters.workflow.repository =
      'https://github.com/other/project'
    data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload = Buffer.from(
      JSON.stringify(statement),
    ).toString('base64')
    expect(() => verifyNpmProvenanceIdentity(data, input())).toThrow(/workflow identity/)
  })

  it('rejects a provenance bundle for a different source commit', () => {
    const data = report()
    const statement = JSON.parse(
      Buffer.from(data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload, 'base64'),
    )
    statement.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = 'b'.repeat(40)
    data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload = Buffer.from(
      JSON.stringify(statement),
    ).toString('base64')
    expect(() => verifyNpmProvenanceIdentity(data, input())).toThrow(/source dependency/)
  })

  it('rejects a bundle whose subject does not match registry integrity', () => {
    const data = report()
    const statement = JSON.parse(
      Buffer.from(data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload, 'base64'),
    )
    statement.subject[0].digest.sha512 = 'cd'.repeat(64)
    data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload = Buffer.from(
      JSON.stringify(statement),
    ).toString('base64')
    expect(() => verifyNpmProvenanceIdentity(data, input())).toThrow(/registry package name/)
  })

  it('rejects a signed statement whose predicate disagrees with npm bundle metadata', () => {
    const data = report()
    const statement = JSON.parse(
      Buffer.from(data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload, 'base64'),
    )
    statement.predicateType = 'https://example.test/other-predicate/v1'
    data.verified[0].attestationBundles[0].bundle.dsseEnvelope.payload = Buffer.from(
      JSON.stringify(statement),
    ).toString('base64')
    expect(() => verifyNpmProvenanceIdentity(data, input())).toThrow(/predicate type/)
  })
})
