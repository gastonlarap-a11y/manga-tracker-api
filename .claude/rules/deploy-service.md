---
paths:
  - "deploy/**"
  - "scripts/package.ts"
  - "runtime/**"
  - ".github/workflows/**"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Deploy: service, packaging and runtime

- **`mongodb` 7 and Bun 1.4 move together.** The 7.x line ships `bson@7`, which calls `node:v8`
  `isBuildingSnapshot` at import time; Bun implements it from 1.4.0 (oven-sh/bun#32502), and on
  1.3.x the import itself throws. So the CI's `bun-version`, the desktop's `sources.json` and a
  developer's local Bun must all be ≥ 1.4 — and a driver bump still re-runs the connectivity
  check (`bun run sync:inspect` against the real cluster), which tests cannot stand in for.
- The Windows scheduled task is `LogonType=S4U` **plus an `icacls` grant afterwards**, and both
  halves matter. `InteractiveToken` runs it in the user's session, where the `cmd.exe` wrapper
  opens a visible console window — closing it kills the backend (`LastTaskResult 0xC000013A` +
  a trailing `^C` in err.log). S4U runs in session 0, with no console at all. But S4U needs
  elevation to register, and the task is then owned by `Administrators` with the user on
  read-only, locking that user out of the `/Run` and `/End` in `reloadService`. The grant must go
  through `icacls` on the task's file in `System32\Tasks`: `schtasks /Create /XML` **silently
  ignores** the `<SecurityDescriptor>` element the schema defines (verified — the registered task
  came back with an inherited `D:AI(...)` DACL). Consequence: `bun run setup:windows` needs an
  elevated terminal once; nothing else does.
- Reloading launchd is bootout → **wait until the job is gone** → bootstrap. `bootout` returns
  before the teardown finishes, and bootstrapping into a domain that still holds the dying job
  fails with `Bootstrap failed: 5: Input/output error` and leaves production down.
- **Nothing a bundle imports may pull in `deploy/lib/env.ts`**, the operator manifest (Key
  Vault secret name, dev database). The `.env` format lives in `deploy/lib/env-file.ts` for the
  shipped modules; the smoke test greps the package for what the manifest holds.
- **The shipped native driver installs from `runtime/`** (`package.json` + `bun.lock`,
  committed, `--frozen-lockfile`), and `scripts/package.ts` refuses a runtime lock that has
  drifted from `bun.lock`. Bumping `@prisma/adapter-libsql` means the same exact version in
  `runtime/package.json`, then `bun install --lockfile-only` there.
- **The service CLI's sync commands need an installed service** (`requireInstalled`). Writing
  the first key used to create the configuration, which `status` reads as installed.
- **The shippable package must carry the dashboard build.** `src/index.ts` serves `/` from
  `./public`, so a package without it answers 404 on the very page the desktop app's window
  loads — while `/health` and `/api/*` keep passing, which is exactly how it went unnoticed.
  `scripts/package.ts --dashboard <dist>` puts it there and the smoke test now asserts `/`
  returns the dashboard and that its assets resolve.
- `deploy/service-cli.ts` and `deploy/launcher.ts` are the two parts of `deploy/` that ship.
  Their outside world is a parameter — the service CLI's adapter rather than
  `process.platform`, the launcher's `LaunchDeps` (keystore, environment, import, serve) — so
  the suite exercises both platforms from either, and no test can overwrite the LaunchAgent
  or the environment of whoever runs it.
