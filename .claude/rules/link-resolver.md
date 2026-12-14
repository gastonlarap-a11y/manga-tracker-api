---
paths:
  - "src/modules/link-resolver/**"
  - "src/lib/link-check*.ts"
  - "src/lib/site-moves*.ts"
---

<!-- origin: 2026-12-13 — the AI link resolver and site moves (harness decision 0005)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Broken links: the AI resolver and site moves

- **The resolver runs only when the person asks**, one search at a time (409 otherwise), and
  stores nothing: it answers with a URL the dashboard offers, and only "Usar este enlace" saves
  it (as `resumeUrl`). Never call it from a scheduler, a sync or another request — each run
  spends the person's Claude Code or Codex plan quota.
- **The agent gets web tools and nothing else.** Claude Code: `--tools WebFetch,WebSearch`,
  both in `--allowedTools`, `--permission-mode dontAsk`, `--strict-mcp-config`; Codex:
  `--sandbox read-only`. It runs in an empty temporary directory, removed afterwards, so no
  `CLAUDE.md`, `AGENTS.md` or file is in reach. A page it reads can only make it answer a wrong
  URL — never widen these flags.
- **Nothing the agent says is taken on its word.** `checkAnswer` refuses the link that broke and
  a page that does not open, and reports whether the page names the series and the chapter;
  `fetchPage` follows redirects by hand and checks every hop with `isPublicHttpsUrl`, so an
  answer cannot reach loopback, an IP literal or a local name.
- **Agents are found by absolute path** (`candidatePaths`): the service's PATH is the system's,
  not the shell's. A new agent is a new entry in `AGENT_NAMES`, `agentCommand` and
  `parseAnswer`, with its flags read from its own `--help` and documentation, never guessed.
- **A search on another site never answers with the site that broke.** The prompt lists every
  host the series was read on and where they moved (`avoidHosts`), and the other sites the
  person reads on, to try first (`elsewhere`); `checkAnswer` refuses an answer, or a redirect,
  that lands on an avoided host. A search on the same site is the one that may answer there.
- **Measured on 2026-12-13** with Claude Code, for a chapter of Olympus: on the same site 52 s,
  "not found" (Olympus answers 403 to the agent); on another site 72 s to past 90 s, and 157 s
  through the route, which found it on another site under another title. The agent may take
  `AGENT_TIMEOUT_MS` (240 s) and the route lifts Bun's 120 s idle timeout for its request
  (`server.timeout`); running out of time is a 504, not a failure.
- **A restamped address is looked up first, without the agent** (`findRestampedLink`, same
  site only). Some sites change a stamp at the end of the series' slug with every chapter
  (`…-20261109-080421578` → `…-20261213-080418529`), which kills every older link while the
  site itself is up. The series that just got a chapter is on the site's home page, in a link
  or in the data a script renders it from (Olympus: no "comic-" prefix), so the API reads that
  page, rebuilds the address with the new stamp on the site's own domain (it redirects to the
  mirror of the day), and offers it only if the page itself names the series and the chapter —
  the address was built here, so it vouches for nothing. Free and instant; and the server's
  fetch reads Olympus, which answers the agent's 403. It reads the URL's shape only: no
  site-specific rule. Nothing found leaves the search to the agent, as before.
- **Model and effort are the person's, per agent** (`LinkResolverSettings`, `GET`/`PUT
  /api/link-resolver/settings`, set on the dashboard's `/extension`): null leaves the agent's
  own configuration, as before. The model is any name matching `MODEL_PATTERN` — never a fixed
  list, since models retire every few months, and never a value starting with "-", since it
  lands in an argv. The effort is `low`/`medium`/`high` only: both CLIs take those on every
  model, while the higher levels exist on some models only and Codex refuses one its model
  lacks. Claude Code gets `--model`/`--effort`; Codex `--model` and `-c
  model_reasoning_effort` (its `exec` has no flag of its own). A higher model or effort spends
  more of the plan's quota.
- **A site move is decided by the person**, never applied from a suggestion
  (`suggestSiteMoves` only proposes); it rewrites the host where links are served, never an
  event. Moves and hand-set links are local, never synced (`sync.md`).
