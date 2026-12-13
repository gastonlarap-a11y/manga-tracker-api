---
paths:
  - "src/db/**"
  - "src/modules/library/**"
  - "prisma/**"
  - "scripts/bench*.ts"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Library projection and export

- **The library is read from a projection, never computed per request.** Every request used to
  load every manga — cover bytes included — and every event, and group them in memory: 2.2 s
  of loading alone at 10 000 series and a million readings, before any work. `LibraryEntry` is
  one row per card with its aggregates, indexed for every order the dashboard offers;
  `LibraryEntryDomain` makes the site filter an index lookup; `LibraryMember` resolves any id,
  an alias's too, to its card in one lookup.
  - **Kept current by triggers, not by the code that writes.** Ingestion, edits, merges,
    deletes and sync all write `Manga` and `ReadingEvent`; a trigger marks the row in
    `LibraryDirty` (and, for a merge pointer or a slug that moved, the rows on the other end),
    and a new write path cannot forget to. Every read that serves the library calls
    `refreshProjection()` first, which recomputes only the marked groups — serialized, and
    clearing only the marks it read, so one set meanwhile survives for the next. Never write
    the projection tables anywhere else.
  - The triggers live in the migration that creates the tables; Prisma does not model them, so
    `prisma migrate diff` never shows them. **Prisma alters a SQLite column by rebuilding the
    table, which drops its triggers**: a migration that rebuilds `Manga`, `ReadingEvent` or
    `DuplicateDismissal` must create them again. A test lists every trigger and fails when one
    is missing.
  - The projection agrees with computing the library from scratch: a test runs hundreds of
    random writes of every kind against both and compares them throughout.
  - Pages are keyset cursors over `(sort key, mangaId)`, never `OFFSET`, so a deep page costs
    what the first does. `GET /library` (the whole list) stays for the extension.
  - **An `in:` over a list that grows with the library goes through `inChunks`.** The libSQL
    driver refuses a query past its bound-parameter limit, which no library of a few hundred
    mangas reaches and one of ten thousand reaches on its first read.
  - `oldest` is `recent` reversed in both keys (`lastReadAt ASC, mangaId DESC`), so it walks
    the same indexes backwards instead of sorting; never-read cards (`lastReadAt` = epoch) come
    first in it, and `before` is what leaves them out — "read at least once, last before then",
    the mirror of `since`. `status=reading` means _none of the other statuses_, not an exact
    match, so a status this build does not know (see the convergence rules) is listed where
    `statusFromDb` shows it and the summary counts it.
  - Measured at 10 000 series / 1 000 000 readings (`bun run bench:library`): a page in
    0.4–2 ms at any depth, order or filter (`notIn` for reading costs what the exact match
    did); the summary in 6 ms, 6.5 ms with the follow-up count; a reading arriving and the
    next page in 17 ms; the first refresh after the migration, which builds everything once,
    in ~5 s.
- **The export (`GET /library/export?format=json|csv`) is streamed, never built in memory.** At
  the bench's scale the JSON is ~240 MB (2.5 s) and the CSV ~3 MB (90 ms). It walks the cards
  in title order through the same keyset paging, a batch of 100 at a time, and pulls the next
  batch only as fast as the client reads; a failure halfway errors the stream, so a client
  sees a broken transfer rather than a file that merely looks complete. Natural keys only (no
  local uuid), no cover bytes, deleted cards left out. It is not a snapshot: a reading
  recorded meanwhile may or may not be in it. CSV cells starting with `= + - @` or a control
  character get a leading `'` (`src/lib/csv.ts`): titles are whatever a page said.
