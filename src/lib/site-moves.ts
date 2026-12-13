/**
 * Reading sites that moved to another host.
 *
 * Spanish reading sites rotate domains, and some carry every path across
 * unchanged — a link read on the old host works again once its host is
 * swapped. The person records the move once (`SiteMove`), and every link read
 * on the old host is served on the new one: no event is rewritten, so undoing
 * the move gives back exactly what was there.
 *
 * Pure functions only: the rows are loaded by whoever serves the links.
 */

/** One decision about a host: moved to `toHost`, or not a move (`null`). */
export interface SiteMoveRow {
  fromHost: string;
  toHost: string | null;
}

/** A host as a link names it, compared without case and without `www.`. */
export function siteHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

/** The host of a URL, or null when it is not one. */
export function hostOf(url: string): string | null {
  try {
    return siteHost(new URL(url).hostname);
  } catch {
    return null;
  }
}

/**
 * Where a host ended up after following every recorded move.
 *
 * Chains resolve (A moved to B, B to C: A is served on C). A cycle — two moves
 * that point at each other, a mistake undone by hand — stops where it would
 * repeat instead of looping forever.
 */
export function finalHost(
  host: string,
  moves: ReadonlyMap<string, string>,
): string {
  const seen = new Set<string>([host]);
  let current = host;
  for (;;) {
    const next = moves.get(current);
    if (next === undefined || seen.has(next)) {
      return current;
    }
    seen.add(next);
    current = next;
  }
}

/** Index of the moves that are moves, keyed by the host moved away from. */
export function movesByHost(
  rows: readonly SiteMoveRow[],
): ReadonlyMap<string, string> {
  const moves = new Map<string, string>();
  for (const row of rows) {
    if (row.toHost !== null) {
      moves.set(siteHost(row.fromHost), siteHost(row.toHost));
    }
  }
  return moves;
}

/**
 * The link as it reads today: on the host its site moved to, the path, query
 * and fragment untouched. Unchanged when its host did not move, or when it is
 * not a URL at all.
 */
export function movedUrl(
  url: string,
  moves: ReadonlyMap<string, string>,
): string {
  if (moves.size === 0) {
    return url;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = siteHost(parsed.hostname);
  const target = finalHost(host, moves);
  if (target === host) {
    return url;
  }
  parsed.hostname = target;
  return parsed.href;
}

/** One reading, as much of it as a move suggestion needs. */
export interface HostReading {
  /** The card it belongs to: readings of one series on two hosts. */
  seriesId: string;
  host: string;
  readAt: Date;
}

export interface SiteMoveSuggestion {
  fromHost: string;
  toHost: string;
  /** Series read on `fromHost` and later picked up on `toHost`. */
  series: number;
}

/**
 * Hosts that look like they moved, for the person to confirm.
 *
 * A host is suggested as moved to another when nothing was read on it after
 * the first reading on the other, and at least one series was read there
 * and then picked up on the other. Reading two sites side by side never
 * qualifies — the old one would still be read after the new one began — which
 * is what keeps this from proposing the sites someone simply uses both of.
 * Measured on a real history of nine hosts: it proposes the one site that did
 * move and none of the six pairs read in parallel.
 *
 * Only a suggestion: a site that closed and a site that moved look the same
 * from here, which is why nothing is applied without the person's word.
 */
export function suggestSiteMoves(
  readings: readonly HostReading[],
  decided: ReadonlySet<string>,
): SiteMoveSuggestion[] {
  const span = new Map<string, { first: number; last: number }>();
  const bySeries = new Map<
    string,
    Map<string, { first: number; last: number }>
  >();
  const widen = (
    map: Map<string, { first: number; last: number }>,
    host: string,
    at: number,
  ) => {
    const current = map.get(host);
    if (current === undefined) {
      map.set(host, { first: at, last: at });
      return;
    }
    current.first = Math.min(current.first, at);
    current.last = Math.max(current.last, at);
  };
  for (const reading of readings) {
    const host = siteHost(reading.host);
    const at = reading.readAt.getTime();
    widen(span, host, at);
    let hosts = bySeries.get(reading.seriesId);
    if (hosts === undefined) {
      hosts = new Map();
      bySeries.set(reading.seriesId, hosts);
    }
    widen(hosts, host, at);
  }

  const switched = new Map<string, Map<string, number>>();
  for (const hosts of bySeries.values()) {
    for (const [from, before] of hosts) {
      for (const [to, after] of hosts) {
        if (from !== to && before.last < after.first) {
          const counts = switched.get(from) ?? new Map<string, number>();
          counts.set(to, (counts.get(to) ?? 0) + 1);
          switched.set(from, counts);
        }
      }
    }
  }

  const suggestions: SiteMoveSuggestion[] = [];
  for (const [from, counts] of switched) {
    const old = span.get(from);
    if (old === undefined || decided.has(from)) {
      continue;
    }
    let best: SiteMoveSuggestion | null = null;
    for (const [to, series] of counts) {
      const next = span.get(to);
      if (next === undefined || old.last >= next.first) {
        continue;
      }
      if (best === null || series > best.series) {
        best = { fromHost: from, toHost: to, series };
      }
    }
    if (best !== null) {
      suggestions.push(best);
    }
  }
  return suggestions.toSorted((a, b) => a.fromHost.localeCompare(b.fromHost));
}
