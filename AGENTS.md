# manga-tracker-api

Local-first personal manga reading tracker — REST API in Bun + Hono 4 + Prisma 7 (SQLite via
the libSQL adapter). Consumed by a browser extension (MV3) and a same-origin static web
dashboard. Single instance by design: nothing in the cloud is required and there is no
background scraping. The one outward connection is opt-in sync to a MongoDB-compatible store
the user owns, off unless configured. Full directory map: [docs/LAYOUT.md](docs/LAYOUT.md).

## Non-obvious locations

- Only `src/config.ts` reads env vars; everything else receives values from it
  (`DATABASE_URL`, `PORT`, and the optional `MONGODB_URL` / `MONGODB_DB`).
- `src/db/library-projection.ts` — the only writer of `LibraryEntry`, `LibraryEntryDomain`,
  `LibraryMember` and `LibraryDirty`.
- `src/modules/sync/sync.target.ts` — the ONLY file allowed to import `mongodb`;
  `sync.mapper.ts` is pure and driver-free.
- `deploy/service-cli.ts` and `deploy/launcher.ts` — the only parts of `deploy/` that ship.
- `src/index.ts` serves the dashboard routes from an explicit list with no test behind it: a
  route missing there is a 404 in the packaged app.
- `PLAN.md` + `docs/GUIA-IMPLEMENTACION.md` — roadmap and module specs.

## Commands

- Dev: `bun run dev` · Test: `bun test` · Single test: `bun test <file>`
- Lint: `bun run lint` · Format: `bun run format` · Typecheck: `bun run typecheck`
- Prisma client: `bun run db:generate` · Migrations: `bun run db:migrate`
- Package: `bun run package -- --out <dir> [--dashboard <dist>]`
- Scale benchmark: `bun run bench:library [series] [readings]` (default 10 000 / 1 000 000, on a
  throwaway database; prints every read the dashboard makes, timed)
- Deploy: `bun run deploy` (add `--dry-run` to see the steps without touching production)
- Azure: `bun run deploy:provision` (create the vault) · `bun run env:push` / `bun run env:pull`
- Inspect config: `bun run env:show` (every profile + drift on disk; read-only, no network)

Bun must be ≥ 1.4 (`mongodb` 7 / `bson@7` throws on import under 1.3).

> `typescript@7` is the native compiler (tsgo) — no `tsserver.js`; VS Code IntelliSense uses the
> "TypeScript (Native Preview)" ext via `js/ts.*` settings (see `.vscode/`), not `typescript.tsdk`.

## Area rules — read before touching these paths

Claude Code loads them automatically; other agents read the file first.

| Touching                                                                   | Read                                  |
| -------------------------------------------------------------------------- | ------------------------------------- |
| `deploy/**`, `scripts/package.ts`, `runtime/**`, CI workflows              | `.claude/rules/deploy-service.md`     |
| `deploy/**`, `src/config.ts`, sync scripts                                 | `.claude/rules/deploy-secrets.md`     |
| `src/modules/sync/**`, `test-setup.ts`, `prisma/schema.prisma`             | `.claude/rules/sync.md`               |
| `src/db/**`, `src/modules/library/**`, `prisma/**`                         | `.claude/rules/library-projection.md` |
| duplicates module, `similarity*`, `duplicate-candidates*`, `manga-groups*` | `.claude/rules/duplicates.md`         |
| site-rules, extension-config, adapters, events, `normalize*`               | `.claude/rules/extension-contract.md` |
| `src/index.ts`, `*.routes.ts`, guard/cors/port, health, embedding          | `.claude/rules/http-surface.md`       |
| link-resolver module, `link-check*`, `site-moves*`                         | `.claude/rules/link-resolver.md`      |

## Rules

- Every route is defined with `createRoute` (zod-openapi) so it appears in `/openapi.json`
  and the `/docs` Swagger UI; Zod schemas are the source of truth for request/response types.
  A JSON request body is declared `required: true`.
- Handlers in `*.routes.ts` only validate and map responses; business logic lives in the
  module's `*.service.ts`.
- Never edit `src/generated/**`; never commit `.env*` or `*.db` files.
- `.gitattributes` pins the working tree to LF on every platform. Biome's formatter enforces
  LF, so a CRLF checkout on Windows (`core.autocrlf=true`) fails `bun run lint` on every file
  in the repo — it reports 67 errors that are not lint errors at all. Never relax the rule to
  `crlf`: that would fail the same way on macOS and in CI.
- Sync must never break a local write: failures are logged and surfaced through
  `GET /api/sync/status`, never propagated into a request handler.
- A new environment variable is declared in `deploy/lib/env.ts` (`ENV_MANIFEST`) as `secret`,
  `profile` or `machine`, and read in `src/config.ts` (details: `deploy-secrets.md`).
- Nothing in `src/` may import from `deploy/`; the reverse is allowed **only for pure constants
  and parsers in `src/lib/`** that describe a value both sides handle — today `parsePort`,
  `candidatePorts` and `DEFAULT_PORT` (`src/lib/port.ts`) and `DEFAULT_EXTENSION_IDS`
  (`src/lib/cors.ts`). The manifest declares a default that `src/config.ts` also falls back
  to, and a second copy of that value drifts exactly once: the day the extension goes silent for
  no visible reason. Anything with a side effect stays on its own side of the line.

## Architecture

- **A link that stopped working is fixed for every site, in layers, never by a site rule.**
  Sites move domains, restamp their URLs and close. `SiteMove` rewrites the host of every link
  read on a site that moved, when it is served (`src/lib/site-moves.ts`; suggested from the
  history, applied only once confirmed); `Manga.resumeUrl` is a link set by hand that wins
  until the next chapter read (`resumeUrlOf` in the projection); the history lists every site
  a series was read on (`sources`); and `modules/link-resolver` asks an AI agent installed on
  this machine (Claude Code, Codex — found by absolute path, the service's PATH being the
  system's) where the chapter is now: on request, one at a time, web tools only, in an empty
  temporary directory, and its answer is checked by fetching the page before it is offered.
  It stores nothing but the person's choice of agent, model and effort
  (`LinkResolverSettings`). All of it is local and never synced (see `sync.md`).

- Reading progress is stored as append-only events; current state is derived by projection —
  event rows are never UPDATEd or DELETEd. The only report that does not append: a chapter
  already present in the manga's history (re-reads/reloads) returns its existing event.
- **A card is a GROUP of mangas, not a row.** One series read on two sites under two different
  titles produces two `Manga` rows; merging them sets `mergedIntoSlug` on the absorbed one,
  which turns it into an _alias_: it stops projecting a card of its own and its events are read
  as part of the canonical's history. **No `ReadingEvent` is ever moved** — that is what makes
  merging compatible with the append-only rule, and what makes unmerge a lossless undo.
  - Anything that reads or writes a card goes through the group: `resolveMangaGroups`
    (`src/lib/manga-groups.ts`, pure) is the single implementation, shared by library, events
    and duplicates. It tolerates a pointer to a slug this machine has not synced yet (treated as
    canonical) and a cycle (both treated as canonical) — a request can never hang on it.
  - Chapters are deduplicated across the group with `chapterKey` (`src/lib/normalize.ts`), the
    same identity the ingestion uses, so a chapter read on both sites is listed once and
    `readCount` counts chapters, not rows.
  - Merge chains are flattened on write: `A→B→C` is never persisted.
- The library is read from a projection kept current by SQLite triggers — never computed per
  request, never written outside `library-projection.ts`. **A Prisma migration that rebuilds
  `Manga`, `ReadingEvent` or `DuplicateDismissal` drops their triggers and must recreate them.**
- One module = one vertical slice under `src/modules/<name>/` (routes + service + tests
  together).
- Dependency direction: `src/index.ts` → `src/modules/*` → `src/db` / `src/config` / `src/lib`;
  `db`, `config` and `lib` never import from `modules` (`lib` holds pure functions only).
  Modules never import each other's services/routes; the one sanctioned cross-module edge is
  the in-process event bus (`events/events.bus.ts`), imported to publish SSE change
  notifications.
- The MongoDB store is a **shared store several machines converge on**, never a read path: SQLite
  answers every request, and a sync only runs on the scheduler's triggers. Never make a request
  handler read from it — that would make the library depend on connectivity. Nothing is ever
  removed for being absent on one side, and `updatedAt` is never `@updatedAt` (see `sync.md`).

## Engineering standards

- Every feature ships with its tests. Run `bun run lint` + `bun run typecheck` + `bun test`
  before declaring work done; report real results.
- The suite must pass on macOS, Windows and Linux (CI) — `bun run deploy` gates on it on every
  machine. A test never inherits the host: anything reading `process.platform` or
  `process.getuid` takes it as a parameter (see `PlatformAdapter.os` and `ReloadOptions.uid`)
  so the test pins it, exactly like `Runner` pins the commands.
- Handle errors explicitly at boundaries: route handlers translate failures into HTTP
  responses; services never swallow exceptions. An expected failure mapped to a documented
  result — an upstream cover that cannot be fetched is `null`, which the route serves as a 404
  — is handling, and the `catch` says so in a comment.
- No speculative abstractions: introduce a pattern only for a problem this repo has, and say
  which and why.

<!-- dev-harness:agreement:start -->
<!-- Written by `harness repo adopt` from dev-harness/standards/agreement.md. Edit it there, then adopt again. -->

## Working agreement

- **Language**: talk to the person in Spanish; code, identifiers, comments, commit messages and
  config files are in English.
- **Authorship**: commits, pull requests and issues carry only the person's identity — no
  co-author trailer, no "generated with" footer, no AI attribution anywhere.
- **Publishing**: commit, push, open or merge a pull request only when the person orders it; then
  on a branch, with Conventional Commits (`feat|fix|refactor|test|chore(scope): message`).
- **No cost**: nothing that costs money — a paid API key, credits, a plan, paid CI minutes —
  unless the person said so first.
- **Verify before you say**: run this repository's own checks and report what they really
  printed; name what stayed unverified.
- **Look it up, or ask**: for a third-party API read its official documentation instead of
  trusting memory; when a request can be read two ways, ask.

<!-- dev-harness:agreement:end -->
