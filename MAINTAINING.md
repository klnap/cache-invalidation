# Maintaining this package

This package follows the local `npm-package-template` for CI and repository settings, with package-specific release automation for npm Staged Publishing. The Changesets Release workflow stages the exact verified tarball and never approves or directly publishes it. `release-metadata.yml` creates a package-qualified Git tag and GitHub Release only after a maintainer confirms that the version is publicly available on npm.

## New package bootstrap

The package manifest starts at `0.0.0`. The first normal Changesets feature release is `0.1.0`.

1. Confirm npm account access and package ownership interactively with `npm login --auth-type=web` and `npm whoami`. A registry 404 does not establish that the name can be claimed.
2. From the merged `main` commit, run `bun install --frozen-lockfile`, `bun run check`, `bun run build`, and `npm pack --dry-run`. Build and inspect the actual tarball; verify its name, version, contents, entry points, and integrity before staging.
3. Submit the artifact with the pinned CLI: `./node_modules/.bin/npm stage publish <verified-tarball> --access public --json`. Save the stage ID, tarball integrity, source commit SHA, and `latest` dist-tag from the result.
4. Inspect the stage with `npm stage view <stage-id>`. Approval is a separate maintainer action requiring npm two-factor authentication. Never automate `npm stage approve` or use `npm publish`.
5. After approval, confirm `npm view @klnap/cache-invalidation@0.0.0 version` returns `0.0.0`. Then configure the npm Trusted Publisher for owner `klnap`, repository `cache-invalidation`, workflow `release.yml`, and environment `npm`. Allow `npm stage publish`; leave direct `npm publish` disabled. Verify the relationship with `npm trust list @klnap/cache-invalidation`.
6. Dispatch `Release` on `main` after approval. The first minor Changeset remains pending until the registry exposes the `0.0.0` baseline. Review and merge the resulting Changesets Release PR; its workflow stages `0.1.0` and waits for maintainer approval.
7. After an approved version is public, dispatch `Finalize published release metadata` on `main` with the published version and source SHA recorded by the staging run. It verifies the registry version and `latest` dist-tag before creating `cache-invalidation-v<version>` and the corresponding GitHub Release. These tags do not collide with historical `v0.x` tags from `@klnap/revalidation`.

## Package identity and release boundaries

- npm package: `@klnap/cache-invalidation`.
- GitHub repository: `klnap/cache-invalidation`.
- Old `@klnap/revalidation` versions and `v0.x` Git tags remain historical and are never moved or recreated.
- The initial `0.0.0` stage is not a public release. Git tags and GitHub Releases are added only after npm confirms publication.
- The release environment uses OIDC. Do not add npm publishing tokens to GitHub secrets.
- A staged artifact is not published until a maintainer approves it with two-factor authentication.
