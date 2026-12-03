# Security policy

## Supported versions

Only the latest published version receives security fixes.

The package is pre-1.0. Review the [changelog](CHANGELOG.md) before upgrading.

## Reporting vulnerabilities

Report security vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/klnap/cache-invalidation/security/advisories/new).

Do not disclose an unpatched vulnerability through a public issue.

When possible, include:

- Affected package version.
- Relevant runtime and dependency versions.
- Affected entrypoint or integration.
- Minimal reproduction steps.
- Observed behavior and security impact.

Remove real credentials, signing secrets, production event data, and unrelated personal information from reports.

## Scope

Relevant security concerns include:

- Signature verification and authentication bypass.
- Event envelope or schema validation bypass.
- Public snapshot access-control violations.
- Exposure of signing secrets or protected data.
- Request and operation limit bypass.
- Unsafe cache template rendering.
- Framework dependency boundary violations.
- Release artifact and supply-chain integrity.

See [Security and trust](README.md#security-and-trust) and [Reliability boundaries](README.md#reliability-boundaries) for the package's security model and application responsibilities.
