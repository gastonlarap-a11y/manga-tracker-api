# Repository layout

Full map, moved verbatim from AGENTS.md (most of it is derivable by reading the tree; the
non-obvious ownership rules stay in AGENTS.md).

- `src/index.ts` — entry point: builds the OpenAPIHono app, mounts modules, serves `/docs`
- `src/config.ts` — the only place that reads environment variables
- `src/db/client.ts` — PrismaClient wired to the libSQL adapter
- `src/db/library-projection.ts` — the library's read model (see Architecture): the only writer
  of `LibraryEntry`, `LibraryEntryDomain`, `LibraryMember` and `LibraryDirty`. In `db` and not
  in the library module because duplicates reads it too
- `src/modules/<feature>/` — one vertical slice: `*.routes.ts` + `*.service.ts` + `*.test.ts`
  (plus extra colocated units when needed, e.g. `events/events.bus.ts`)
- `src/modules/site-moves/` — the sites read on and the moves decided about them
  (`GET`/`PUT`/`DELETE /api/site-moves`), local to the machine; the rewrite itself is pure
  (`src/lib/site-moves.ts`) and applied by the library where links are served
- `src/modules/link-resolver/` — where a chapter is now, asked of an AI agent installed on the
  machine (`GET /api/link-resolver/agents`, `GET`/`PUT /api/link-resolver/settings` — the agent,
  model and effort —, `POST /api/mangas/{id}/resolve-link`); the page it
  proposes is checked by `src/lib/link-check.ts` before it is offered
- `src/modules/sync/` — optional two-way sync with a MongoDB store — MongoDB Atlas since
  2026-08-31, Azure DocumentDB before, wire-compatible either way (`sync.target.ts` is the ONLY
  file allowed to import `mongodb`; `sync.mapper.ts` is pure and driver-free)
- `runtime/` — the manifest and lockfile the shipped tree installs its native driver from
- `scripts/` — operator tools run by hand: `sync:inspect` (what the shared store holds),
  `sync:bootstrap` (thin alias of `env:pull --prod`) and `package.ts` (builds the shippable
  tree; the smoke test and the desktop app's release both call it, so the thing CI proves and
  the thing people download are built by the same code)
- `deploy/` — deployment and configuration tooling, outside `src/`. Mostly operator tools that
  never ship — except the two pieces bundled into the desktop app's payload, named below:
  `provision.ts` (Key Vault), `env-push.ts` / `env-pull.ts` (secrets), `deploy.ts` (the
  one-command publish), `service-cli.ts` (service control as a process — bundled as
  `service.js`, because the Go desktop app installs the backend by spawning it and reading one
  JSON object) and `launcher.ts` (bundled as `launch.js`, what the installed service actually
  starts: it reads the sync credential from the system keystore and serves `index.js` in the
  same process, so the credential never lands in a file) — the two pieces of `deploy/` that DO
  ship,
  `bootstrap-windows.ts` (first-time install on a new Windows machine —
  provisions, registers the scheduled task, and builds the sibling dashboard/extension repos;
  `bun run setup:windows`), `lib/` (a `Runner`-injected wrapper per external tool: `az`, plus one
  machine-specific module per OS — `macos.ts` wraps `plutil`/`security`/`launchctl`, `windows.ts`
  wraps `icacls`/`powershell`/`schtasks` — selected at runtime by `platform.ts`, which the four
  top-level scripts and `secrets.ts` depend on instead of importing either directly), and
  `azure.json` — committed, non-secret, names the resource group and vault
- `src/lib/` — pure shared utilities (normalization, chapter parsing, series keys, title
  similarity, merge-group resolution, CORS allowlist, port parsing, shared Zod schemas + error
  hook) with colocated tests
- `src/generated/prisma/` — generated Prisma client (never edit; gitignored)
- `prisma/schema.prisma` — data model; migrations live in `prisma/migrations/`
- `public/` — dashboard static build (gitignored), deployed from the sibling
  `manga-tracker-dashboard` repo (`bun run deploy` there); served by `src/index.ts` on
  `/` + `/manga/:id` + `/duplicates` + `/extension` + `/follow-up` — an explicit list with no
  test behind it: a dashboard route missing from it is a 404 in the packaged app
- `bunfig.toml` + `test-setup.ts` — bun test preload: throwaway per-run SQLite DB (migrations via `bun:sqlite`)
- `PLAN.md` + `docs/GUIA-IMPLEMENTACION.md` — roadmap and module specs (events, library, adapters, duplicates)
