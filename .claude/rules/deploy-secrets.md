---
paths:
  - "deploy/**"
  - "src/config.ts"
  - "scripts/sync-*.ts"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Deploy: configuration, secrets and keystore

- A new environment variable is declared in `deploy/lib/env.ts` (`ENV_MANIFEST`) as `secret`,
  `profile` or `machine`, and read in `src/config.ts`. Nothing else needs to change: push, pull
  and deploy all derive their behaviour from that classification.
  - The one exception is `MIGRATIONS_DIR`, which is deliberately **not** in the manifest: it is
    not a secret, has no dev/prod value and is not derived per machine. A checkout must leave it
    unset (the default next to the source is correct); only the packaged app sets it, because
    there the server is a single bundled file with no `src/` tree above it to walk up from. There is deliberately no
    per-environment file tree: Bun only auto-loads `.env`, `.env.<NODE_ENV>` and `.env.local` from
    the cwd, and `.gitignore` covers `.env*` but would not cover a nested `env/` directory.
- `MONGODB_URL` is stored in direct form (`mongodb://host:10260/?tls=true&…`), never
  `mongodb+srv://`. Bun on Windows does not read the system DNS servers — `dns.getServers()`
  returns `["127.0.0.1"]` — so every SRV lookup fails with `querySrv ECONNREFUSED` and sync never
  connects, while the OS resolver answers fine. The direct form skips the SRV lookup entirely;
  `tls=true` is spelled out because only `mongodb+srv` implies it.
- `deploy/` talks to the outside world only through the `Runner` in `deploy/lib/run.ts`, so
  command construction stays testable without an Azure subscription. Secrets go to `az` through
  a 0600 temp file, never `--value`, which `ps` would expose. The Keychain gets them on stdin:
  `security -i` with `add-generic-password -X <hex>` (the `Runner`'s `stdin` option), read back
  to confirm because interactive mode exits 0 over a failed command; never `-v`, which echoes
  the value. The plist likewise: `writePlistEnv` reads it out as JSON, sets the key in memory
  and writes it back through `plutil -convert xml1 -o <path> -` on stdin — `plutil -replace
  -string <value>` put the value (the password, on the fallback path) on argv. No secret
  reaches a command line anywhere in `deploy/` now; keep it that way.
- **`"keystore"` in the configuration is a pointer, not a value.** Every reader outside the
  launcher goes through `credentialIn` (`deploy/lib/sync-secret.ts`); read as the credential,
  `env:pull --prod` cached the word over the Keychain and `env:push` uploaded it to Key Vault.
  `env:pull --prod` also leaves a sentinel in place instead of writing the plaintext back.
- **The service starts `launch.js`, not `index.js`.** The launcher reads the sync credential out
  of the system keystore and puts it in the server's environment in memory, so the service's own
  configuration never holds it. It serves in the same process — `Bun.serve(indexModule.default)`
  — because Bun starts a server from an _entrypoint's_ default export and only an entrypoint's;
  a module reached through `import()` is just a module. One process, and the PID the service
  manager watches is the one serving.
  - **`MONGODB_URL` in the configuration is a three-valued thing**: empty (off), `keystore` (on,
    value in the keystore), or a real URL (older installs, and the fallback below). A sentinel
    rather than "empty means look in the keystore", because `clear-sync` blanks the
    configuration and **deliberately leaves the keystore alone** — so that rule would turn sync
    back on by itself at the next login, minutes after someone switched it off.
  - **Whether a service can read its own keystore at startup is not knowable in advance.** A
    Windows task running as S4U has no password behind it, and user-scope DPAPI derives its key
    from one. So the app tries the keystore, watches whether sync comes up, and calls
    `pin-config-secret` if it did not — back to plaintext in a file locked to the account, which
    is what every install did until now. A sync that does not run is worse.
  - `repair` re-registers the service definition, preserving the port and the sync settings.
    `restart` only reloads what is already registered, so without this a machine installed
    before the launcher existed would start `index.js` forever. `Prepare` calls it after an
    update; that is the whole migration.
  - `src/` knows nothing about any of this. `config.ts` goes on reading `Bun.env.MONGODB_URL`,
    and no platform code crosses into the server.
- **`set-sync` reads the connection string from stdin, and there is no flag that will take it.**
  Same rule as `az` above: an argument is readable by every process on the machine through `ps`
  for as long as the command runs, and what the desktop app forwards here is a cluster password.
  The flag was removed rather than deprecated — a channel that still works is a channel someone
  uses. `StdinReader` is a parameter for the same reason `Runner` is: a test that had to write
  to a real stdin would be exercising Bun.
