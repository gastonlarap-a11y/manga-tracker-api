---
paths:
  - "src/index.ts"
  - "src/lib/local-guard*.ts"
  - "src/lib/cors*.ts"
  - "src/lib/port*.ts"
  - "src/modules/health/**"
  - "src/modules/embedding/**"
  - "src/modules/**/*.routes.ts"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# HTTP surface: guard, ports, health, embedding

- **`frame-ancestors` is enforced per platform, only once measured** (`src/modules/embedding/`,
  `MEASURED_PLATFORMS`). Unmeasured, a dashboard page carries the allowlist of the desktop app's
  origins plus a `'none'` control, both Report-Only to `/api/csp-report` and logged as
  `[csp] …`. A platform joins the set only after a real app window there has produced a control
  report and no allowlist report — guessed wrong, it blanks the dashboard inside the app.
  macOS joined on 2026-10-01 (WKWebView, v0.1.15); Windows has not reported yet. Enforced, the
  allowlist keeps reporting as `policy=enforced`, the only trace a blank window would leave.
- **A JSON request body is declared `required: true`.** Optional, zod-openapi skips validation
  for any other Content-Type and hands the handler `{}` — a 500 for what is a bad request.
  `POST /api/events` takes an optional `readAt` for a report delivered late (the extension's
  outbox); absent is now, and one in the future is refused. Sync pushes events by id, not by
  time, so a late `readAt` still reaches the shared store.
- **CORS is not the guard; `src/lib/local-guard.ts` is.** CORS decides what a page may _read_, and
  a simple cross-origin request is sent without asking: `POST /api/sync/restore?force=true` has
  no body, so any open page could fire it at 127.0.0.1. `hono/csrf` refuses an unsafe,
  form-typed request (no Content-Type counts as one) unless Origin is on the CORS allowlist or
  Sec-Fetch-Site is same-origin, and a Host check refuses any hostname but loopback, which is
  the only thing that stops DNS rebinding. Consequence for hand-run requests: a `curl -X POST`
  without a JSON body needs `-H 'Origin: http://127.0.0.1:<port>'`. `onError` keeps the status
  of an `HTTPException`; folding the guard's 403 into a 500 would report a refusal as a crash.
- The port and the allowed extension ids are configuration, never literals. `PORT` is chosen by
  whoever installs (the CORS allowlist follows it, and `deploy/` reads it from the manifest);
  `EXTENSION_IDS` holds several ids at once because the Web Store assigns one on publication and
  the unpacked build has to keep working until every machine has updated. Port `0` is rejected on
  purpose: it would make the OS pick, and nothing that has to reach this server afterwards — the
  extension, the desktop app, the health probe — could learn which port it got.
- `GET /health` answers `{status, service}`. The `service` string is a contract, not decoration:
  a client that discovers the backend by probing loopback ports uses it to tell this process from
  anything else answering 200 on the same machine.
