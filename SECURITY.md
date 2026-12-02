# Security policy

## Supported versions

Only the latest published version receives fixes.

## Reporting a vulnerability

Report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/klnap/cache-invalidation/security/advisories/new). Do not open a public issue. Expect an acknowledgement within a few days.

## Scope

The package includes framework-independent producers, dispatchers and generic HTTP consumers, plus optional Payload and Next.js adapters. Relevant reports include event or request validation bypass, signature or secret handling errors, authorization bypass, resource-limit bypass, framework-boundary violations, and release or supply-chain weaknesses. For the supported security contract and deployment responsibilities, see the [README security section](README.md#security-and-reliability). Releases are published through GitHub Actions with npm provenance.
