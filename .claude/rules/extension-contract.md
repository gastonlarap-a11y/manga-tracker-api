---
paths:
  - "src/lib/site-rules*.ts"
  - "src/lib/extension-config*.ts"
  - "src/lib/css-selector*.ts"
  - "src/lib/normalize*.ts"
  - "src/modules/site-rules/**"
  - "src/modules/extension/**"
  - "src/modules/adapters/**"
  - "src/modules/events/**"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Extension contract: what the backend teaches the browser extension

- **What the extension knows about a site is served from here, not compiled into it**
  (`src/lib/site-rules.ts` + `GET /api/site-rules`). The extension ships through the Chrome Web
  Store, so teaching it one new site used to cost a review — days of waiting for a regex. The
  server travels in the desktop app instead and lands on a machine the next time it updates.
  Curated in code rather than in a table on purpose: a table would need filling in by hand on
  every machine, would ride the Mongo sync as if it were reading history, and could not be
  tested. A rule earns its place only when the generic heuristic gets that site wrong, and
  every one is measured against real history first — one key per series, and never one key
  shared by two. A user's own calibration overrides the catalogue, and can be taken back
  (`DELETE /api/adapters/{domain}`) — as a **tombstone** (`SiteAdapter.deletedAt`, stamped
  `updatedAt`), never a deleted row: the shared store still holds the calibration, and the
  next pull would bring a deleted row straight back. Recalibrating clears it. A rule may also carry
  `aliases` (the domains a Spanish site rotates through; a URL on an alias is matched as if
  it were on `domain`, so the series key survives the move), `ignorePaths`, a per-site
  threshold and settle delay, and curated selectors. Every field after `chapterUrlRegex` is
  one extension 0.1.4 ignores, so adding them broke no installed browser.
- **The same reasoning covers every site at once** (`src/lib/extension-config.ts` +
  `GET /api/extension-config`): tuning for the extension's generic heuristic, the site themes
  it recognises (Madara, MangaThemesia — 44 of 105 Spanish sites measured), notices for its
  popup, and `minExtensionVersion`. Two rules hold it together. **Data, never code**: numbers,
  words, regexes and CSS selectors that the extension's compiled code interprets — Manifest
  V3 forbids running code an extension did not ship with, and the Web Store reviews for it.
  **Additions and overrides, never a copy of the defaults**: the vocabulary lives once,
  compiled into the extension and proven by its tests; a list here is added to it and a
  number replaces its default, so a bad edit here can teach the extension nothing useful but
  cannot stop a site that works. The catalogue's tests refuse a regex that does not compile
  and a selector a browser cannot parse (`src/lib/css-selector.ts`, test-only happy-dom).
- **The reading settings are this machine's** (`ExtensionSettings`, one row, edited from the
  dashboard's Extensión page and served inside the extension config): whether a chapter
  counts only once read, and for how long and how far down. An absent row is the defaults,
  and it is **never synced** — how long someone reads on this computer is not a fact about
  their library.
- **A title that is only the site naming itself is refused at ingestion** (`isSiteNameTitle`,
  applied as a `.refine` on `POST /events`). A Cloudflare interstitial answers the chapter's
  own URL with the hostname as its heading, and a detector cannot tell that from a manga name
  — which is how `lectorxd.com` became a card that two unrelated series were filed under.
  It lives here and not in the extension because a browser holds whichever version it last
  updated to: this has to hold for the ones already installed. Only the full hostname counts,
  never the bare brand, and nothing is lost — the challenge clears and the page reports again.
- Within one site, `ReadingEvent.seriesKey` (host + path of the series page, derived by the
  server from the extension's `seriesUrl`) outranks the title: a site that reformats its
  `<title>` cannot split a series it already tracks into a second manga. A publication stamp
  closing a path segment (`-YYYYMMDD-HHMMSSmmm`) is dropped from the key on every site, since
  some sites restamp the series slug with each chapter — measured on 241 series and 7 846
  readings: 38 keys changed, none shared. `manga-tracker-mobile` ports `seriesKeyFromUrl`
  (`mt_core/lib/src/slug.dart`): a change here is made there too.
