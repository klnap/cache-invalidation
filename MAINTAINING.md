# Maintaining this package

This package follows the local `npm-package-template` for CI and repository settings, with package-specific release automation. Changesets is the versioning source of truth. After a release PR is merged, the Release workflow builds and verifies the exact tarball, publishes it directly to npm through GitHub OIDC Trusted Publishing with provenance, verifies registry metadata, and creates a package-qualified Git tag and GitHub Release. The initial `0.0.0` bootstrap was staged once; routine releases use direct OIDC publication.

## Published documentation

`package.json#files` is the package documentation allowlist. It includes `README.md`, `MIGRATING.md`, `CHANGELOG.md`, `SECURITY.md`, `example/README.md`, and the focused guides in `docs/` (`payload.md`, `next.md`, `performance.md`), along with `dist/` and `LICENSE`. Keep this list aligned with the public documentation tree. `maintainer/` contains internal decisions/specifications and must remain excluded from npm. Retired documentation paths should not be re-added to the allowlist.

## Routine releases

The package's initial staged bootstrap was `0.0.0`, followed by the first normal release, `0.1.0`. Subsequent releases follow semantic versioning through Changesets.

1. Add a Changeset for consumer-visible changes. Changesets is the only versioning and changelog mechanism. Do not edit package versions or the changelog manually.
2. After the change PR merges, review the Changesets Release PR and its computed versions/changelog. Merge it only after required checks pass.
3. The release workflow builds and verifies the exact package tarball, publishes it to npm through the configured GitHub OIDC Trusted Publisher, verifies registry integrity and provenance, then creates `cache-invalidation-v<version>` and the matching GitHub Release. These tags do not collide with historical `v0.x` tags from `@klnap/revalidation`.
4. Never run `npm publish` locally, automate npm stage approval, or add a publishing-token fallback. The one-time `0.0.0` bootstrap is complete; routine releases publish directly through OIDC.

## Package identity and release boundaries

- npm package: `@klnap/cache-invalidation`.
- GitHub repository: `klnap/cache-invalidation`.
- Old `@klnap/revalidation` versions and `v0.x` Git tags remain historical and are never moved or recreated.
- The initial `0.0.0` stage was a one-time bootstrap. Git tags and GitHub Releases are added only after npm confirms publication.
- The release environment uses OIDC and publishes directly. Do not add npm publishing tokens to GitHub secrets or require routine staged approval.
