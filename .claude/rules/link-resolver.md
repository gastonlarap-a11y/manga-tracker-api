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
- **Measured on 2026-12-13**: Claude Code answered in 52 s; Olympus (`gettocaboca.com`) answers
  403 to the agent's fetch, so for sites behind a bot wall the manual fix is the way.
- **A site move is decided by the person**, never applied from a suggestion
  (`suggestSiteMoves` only proposes); it rewrites the host where links are served, never an
  event. Moves and hand-set links are local, never synced (`sync.md`).
