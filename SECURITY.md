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

- Signature verification and authentication bypass, including fallback between authentication modes.
- Validation bypass through custom adapter or decoder output, and limit bypass through normalized events.
- Routing that delivers events to an unintended target, or that re-enables an excluded model.
- Event envelope or schema validation bypass.
- Public snapshot access-control violations.
- Exposure of signing secrets or protected data.
- Request and operation limit bypass.
- Unsafe cache template rendering.
- Framework dependency boundary violations.
- Release artifact and supply-chain integrity.
- Insecure guidance in the official documentation: an example that authenticates incorrectly, trusts unsigned input or leaks sensitive data is a defect of this project, not only of the reader's application. Report it the same way.

Your own webhook adapters are application code, so the correctness of their authentication is your responsibility. The library's validation of what they return, and the adapters printed in the documentation, are in scope; see the [trust boundary](README.md#trust-boundary).

See [Security and reliability](README.md#security-and-reliability) for the package's security model and application responsibilities.
