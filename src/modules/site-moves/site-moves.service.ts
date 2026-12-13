import { prisma } from "../../db/client";
import { refreshProjection } from "../../db/library-projection";
import {
  type SiteMoveSuggestion,
  siteHost,
  suggestSiteMoves,
} from "../../lib/site-moves";
import { publishLibraryChanged } from "../events/events.bus";

/** A site as the library knows it: where it was read, and how recently. */
export interface ReadingSite {
  host: string;
  /** Cards with at least one chapter read there. */
  series: number;
  lastReadAt: Date;
  /** Where its links are served now; null while it has not moved. */
  movedTo: string | null;
}

export interface SiteMoveDecision {
  fromHost: string;
  /** Null: the person said this host did not move. */
  toHost: string | null;
  decidedAt: Date;
}

export interface SiteMovesOverview {
  sites: ReadingSite[];
  decisions: SiteMoveDecision[];
  suggestions: SiteMoveSuggestion[];
}

/**
 * Every site read on, the moves decided, and the ones that look like moves.
 *
 * One reading per card and host is enough to suggest a move — its first and
 * its last — so the history is read grouped, never row by row: a site's whole
 * life fits in two timestamps per series.
 */
export async function getSiteMoves(): Promise<SiteMovesOverview> {
  await refreshProjection();
  const [spans, members, decisions] = await Promise.all([
    prisma.readingEvent.groupBy({
      by: ["mangaId", "sourceDomain"],
      _min: { readAt: true },
      _max: { readAt: true },
    }),
    prisma.libraryMember.findMany(),
    prisma.siteMove.findMany({ orderBy: { fromHost: "asc" } }),
  ]);
  const cardOf = new Map(
    members.map((member) => [member.memberId, member.canonicalId]),
  );

  const readings = [];
  const sites = new Map<string, { series: Set<string>; lastReadAt: Date }>();
  for (const span of spans) {
    // A reading of a deleted manga has no card: it is not part of the library.
    const card = cardOf.get(span.mangaId);
    const first = span._min.readAt;
    const last = span._max.readAt;
    if (card === undefined || first === null || last === null) {
      continue;
    }
    const host = siteHost(span.sourceDomain);
    readings.push(
      { seriesId: card, host, readAt: first },
      { seriesId: card, host, readAt: last },
    );
    const site = sites.get(host) ?? { series: new Set(), lastReadAt: last };
    site.series.add(card);
    if (last > site.lastReadAt) {
      site.lastReadAt = last;
    }
    sites.set(host, site);
  }

  const movedTo = new Map(
    decisions.map((decision) => [decision.fromHost, decision.toHost]),
  );
  return {
    sites: [...sites]
      .map(([host, site]) => ({
        host,
        series: site.series.size,
        lastReadAt: site.lastReadAt,
        movedTo: movedTo.get(host) ?? null,
      }))
      .toSorted((a, b) => b.lastReadAt.getTime() - a.lastReadAt.getTime()),
    decisions,
    suggestions: suggestSiteMoves(
      readings,
      new Set(decisions.map((decision) => decision.fromHost)),
    ),
  };
}

/**
 * Records that `fromHost` moved to `toHost` — or, with null, that it did not —
 * replacing any earlier word on it. Every link read there is served on the new
 * host from the next read on.
 */
export async function decideSiteMove(
  fromHost: string,
  toHost: string | null,
): Promise<SiteMoveDecision> {
  const from = siteHost(fromHost);
  const to = toHost === null ? null : siteHost(toHost);
  const decision = await prisma.siteMove.upsert({
    where: { fromHost: from },
    create: { fromHost: from, toHost: to },
    update: { toHost: to, decidedAt: new Date() },
  });
  publishLibraryChanged();
  return decision;
}

/** Takes a decision back; false when there was none. */
export async function undoSiteMove(fromHost: string): Promise<boolean> {
  // Local and never synced, so a deleted row cannot come back from a peer:
  // deleting is the whole undo, no tombstone needed.
  const { count } = await prisma.siteMove.deleteMany({
    where: { fromHost: siteHost(fromHost) },
  });
  if (count > 0) {
    publishLibraryChanged();
  }
  return count > 0;
}
