---
paths:
  - "src/modules/duplicates/**"
  - "src/lib/similarity*.ts"
  - "src/lib/duplicate-candidates*.ts"
  - "src/lib/manga-groups*.ts"
---

<!-- origin: 2026-12-02 — moved verbatim from AGENTS.md (each bullet records a failure already hit)
     review-by: 2027-06-01 — re-test with the rule removed; retire if not needed -->

# Duplicate detection

- Duplicate detection is `titleSimilarity` (`src/lib/similarity.ts`): fuzzy token pairing
  weighted by word length, with whole-string edit distance as a floor. Plain Levenshtein over
  slugs was not enough — two sites translating one Japanese title differently score 0.79 as
  whole strings and 0.96 by tokens. Leftover words that name a season or a spin-off raise
  `sequelSuspicion`, which blocks automatic merging (never the suggestion).
  - `AUTO_MERGE_SCORE` (0.92) is what the ingestion merges without asking; `SUGGEST_SCORE`
    (0.75) is what `/duplicates` lists. Both live in `lib` because the ingestion needs them and
    modules never import each other.
  - `DuplicateDismissal` is the mandatory counterpart of the lower suggestion threshold: without
    a way to reject a pair, a false positive returns on every load. And a dismissal can be taken
    back (`GET /duplicates/dismissals`, `POST /duplicates/undismiss`): a pair dismissed by mistake
    used to be hidden for good, with nothing on screen saying it was there.
  - **`/duplicates` never scores every pair.** That was quadratic — hours at 10 000 titles.
    `src/lib/duplicate-candidates.ts` files each title under keys such that two titles that
    could reach a suggestion always share one (word deletion neighbourhoods of depth ⌊L/5⌋,
    the joined slug, the words as a set, the cover), and only pairs sharing a key are scored.
    A key shared by too many titles is dropped as a common word. It equals brute force on small
    libraries and keeps every planted variant at 10 000 — both are tests.
  - Pairs are scored with `titleSimilarityAtLeast`, which answers exactly what
    `titleSimilarity` does when the score reaches the floor and gives up early when it cannot
    (banded edit distance). The ingestion's auto-merge search uses it too, at
    `AUTO_MERGE_SCORE`. A property test holds both answers equal.
  - The result is remembered against `LibraryRevision.titles`, which the triggers move on a
    title, a cover, a merge, a deletion or a dismissal — never on a reading. Scoring yields to
    the event loop between slices, so an ingestion arriving meanwhile is not held up by it.
    Measured at 10 000: ~1.3 s cold, 0.1 ms remembered.
  - There is deliberately **no external catalogue lookup** (MangaDex/AniList) for multi-language
    aliases: it would trade `no cloud dependencies` for a guess. Titles no local heuristic can
    relate are joined by hand from the dashboard (`POST /api/duplicates/merge` accepts any pair).
