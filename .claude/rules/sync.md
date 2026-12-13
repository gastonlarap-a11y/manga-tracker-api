---
paths:
  - "src/modules/sync/**"
  - "test-setup.ts"
  - "prisma/schema.prisma"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Sync: convergence with the shared MongoDB store

- Convergence rules, and why they are not negotiable:
  - `ReadingEvent` is a set union by uuid. **Nothing is ever removed for being absent on one
    side** — the target has no delete method at all. Inferring deletion from absence is what let
    a stale machine wipe a peer's history.
  - `Manga` and `SiteAdapter` merge last-write-wins on `updatedAt`, which every writer sets by
    hand. Never switch those fields to `@updatedAt`: it overwrites the value on write, so
    applying a peer's document would restamp it and the two machines would trade it forever.
  - Deletion is `Manga.deletedAt`, a value that converges like any other field. Queries that
    show mangas must filter it.
  - `Manga.mergedIntoSlug` converges last-write-wins like every other field, and is stored as a
    **slug** for the same reason documents are: a local uuid means nothing to a peer. A pointer
    to a slug that has not arrived yet is kept as written and resolves on the next pass — never
    cleared, or the two machines would strip each other's merge forever.
  - `DuplicateDismissal` is keyed by the ordered slug pair and merges last-write-wins on
    `updatedAt`, like `Manga`. Taking a dismissal back is `revokedAt`, a value that converges —
    **never a deleted row**: nothing is ever removed for being absent on one side, so a deleted
    row would come straight back from the replica. A document from before `revokedAt` reads as
    a dismissal last written when it was created, so any later word on the pair beats it.
  - Documents are keyed by natural keys (`normalizedSlug`, `domain`), not by the local uuid, so
    two machines that discover the same title separately merge instead of colliding on the
    unique slug index.
  - **`Manga.status` travels as written, never as this build understands it** (`asStatus` in
    `sync.mapper.ts`; only a value that cannot be a status at all degrades to `reading`). The
    DTOs read it through `statusFromDb`. Releases up to 0.1.23 coerced an unknown status to
    `reading` on pull, and their next write to that manga — a cover fetched by the proxy is
    enough — pushed the coercion back to every machine: that is what `on_hold` meets on a
    machine that has not updated, and why every machine has to update before it is used.
    `upsertMangas` replaces the whole document, so a **new document field** is lost the same
    way to any release older than it; the phone (`manga-tracker-mobile`) never writes manga
    documents and reads an unknown status as reading.
- **Some state is this machine's and never travels**: `ExtensionSettings`, `SiteMove`,
  `LinkResolverSettings` (the agents installed are this machine's), and
  `Manga.resumeUrl`/`resumeUrlAt`. None is in `sync.mapper.ts`, and the pull only writes the
  mapper's fields, so a peer's document leaves them alone. Setting only `resumeUrl` does not
  stamp `updatedAt`: it would push the manga for nothing and win a last-write-wins race it has
  no part in.
- Known limitation: last-write-wins compares wall clocks across machines. Safe for one person on
  NTP-synced Macs who is not editing the same manga in two places at once.
- `test-setup.ts` deletes `MONGODB_URL` before anything imports `config.ts`. The suite must be
  hermetic by construction, not because a developer's `.env` happens to lack the credential —
  a `POST /sync/now` from a test run is a real write into the shared store, and events there
  can never be removed.
