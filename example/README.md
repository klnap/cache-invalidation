# Cache Invalidation Playground

Two local applications exercise the real Payload producer and Next.js consumer from this repository. Payload changes are sent as signed CloudEvents to the Next.js route handler; the consumer uses its native Cache Components cache with library-defined tags and paths.

## Prerequisites

- Bun 1.4 or newer and a supported Node.js version from the package manifest.
- Docker Compose for PostgreSQL. Docker runs only the database; both applications and the package watcher run on the host.

## Start

From the package root:

```sh
bun install
bun install --cwd example
bun run dev
```

The command creates ignored local environment files and random development secrets if needed, starts PostgreSQL, waits for readiness, builds the package before starting its watcher, and launches both Next.js applications.

- Payload Admin: `http://localhost:3100/admin`
- Next.js consumer: `http://localhost:3200/en`
- Invalidation diagnostics: `http://localhost:3200/diagnostics`
- Payload REST API: `http://localhost:3100/api`

Ports are configured in ignored `example/.env`: `CACHE_PAYLOAD_PORT`, `CACHE_NEXT_PORT`, and `CACHE_DB_PORT` (defaults `3100`, `3200`, and `55431`). If an application port is busy, the command reports the setting to change. Docker Compose binds PostgreSQL only to `127.0.0.1`.

## Local package and watch mode

The example apps form a nested Bun workspace and use a local `link:` dependency on `@klnap/cache-invalidation`. Keeping that workspace under `example/` leaves the package itself as the Changesets release root. Both apps import its public exports. `bun run dev:package` runs the serialized TypeScript watcher. Successful builds update `dist` files atomically; failed builds leave the last usable files in place. The package currently ships no standalone stylesheet pipeline.

## Environment and fixtures

`payload/.env.example`, `next/.env.example`, and `example/.env.example` document local settings. The generated `.env.local` files contain a local database URL, webhook signing key, Payload secret, and editor password; they are ignored and never printed. No production service or API credential is used.

After opening Payload Admin, run this explicit, idempotent fixture command if the sample content is absent:

```sh
bun run --cwd example/payload seed
```

It creates an editor (`editor@example.local`), two categories, an author, two published articles, and the homepage/site settings only when absent. It uses the local password in `example/payload/.env.local`, and updates the seed editor's password to that value on each explicit seed run. It never deletes content or runs automatically at startup.

## Scenarios

1. Visit an article page and note its cache generation time.
2. Edit and publish the article in Payload. The signed delivery appears in Next server output and `/diagnostics`; refresh the article and listing to see updated content and a new generation time.
3. Change a slug and inspect invalidation for both the previous and current route paths.
4. Unpublish or delete an article and verify its detail route returns not found while the listing updates.
5. Change a category, author, media item, localized field, or homepage global to inspect relationship, locale, and global rules.

The diagnostics page is available only in development. It shows the last handler response and sanitized log metadata; it does not clone or retain the incoming event body. Diagnostics are stored only in process memory and never expose the webhook secret. Development caching is useful for iteration, but production cache behavior should be checked with the focused preview command:

```sh
bun run preview:production
```

This builds both apps into separate `.next-production` directories and starts them at `http://localhost:3110` and `http://localhost:3210`. Override the preview ports with `PREVIEW_PAYLOAD_PORT` and `PREVIEW_NEXT_PORT`. The diagnostics route is intentionally unavailable in production. Press Ctrl-C to stop both servers.

## Database and shutdown

PostgreSQL 17.6 runs in the dedicated `cache-invalidation-local` Compose project, with database `cache_invalidation_dev`, development-only credentials, health checks, and named volume `cache-invalidation-local_cache-invalidation-postgres`. Restarting the apps or stopping the database preserves its data.

- Stop the applications and package watcher with Ctrl-C; the database remains running.
- Stop PostgreSQL without deleting data: `bun run db:down`.
- Start PostgreSQL separately: `bun run db:up`.

The Payload app uses Payload 3.94.1 with the PostgreSQL adapter, native Admin UI, local uploads, English/Polish localization, and the package's supported draft/public-state producer hooks. The Next app uses Next.js 16.4.6 Cache Components and its native `revalidateTag` / `revalidatePath` operations. Next.js development caching and production caching have different runtime characteristics, so use the production preview for cache behavior that must match a production server.
