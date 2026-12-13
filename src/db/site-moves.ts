import { movesByHost } from "../lib/site-moves";
import { prisma } from "./client";

/**
 * Every recorded site move, ready to serve links with (`movedUrl`). A handful
 * of rows at most — one per site that ever moved — so it is read per request
 * rather than cached, and a move shows on the very next read.
 */
export async function loadSiteMoves(): Promise<ReadonlyMap<string, string>> {
  return movesByHost(await prisma.siteMove.findMany());
}
