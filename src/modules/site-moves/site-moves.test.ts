import { beforeEach, describe, expect, it } from "bun:test";
import { prisma } from "../../db/client";
import { refreshProjection } from "../../db/library-projection";
import { siteMovesRoutes, siteMovesSchema } from "./site-moves.routes";

async function read(slug: string, domain: string, readAt: string) {
  const manga = await prisma.manga.upsert({
    where: { normalizedSlug: slug },
    create: { canonicalName: slug, normalizedSlug: slug },
    update: {},
  });
  await prisma.readingEvent.create({
    data: {
      mangaId: manga.id,
      chapterLabel: `Cap. ${readAt}`,
      chapterNumber: null,
      sourceUrl: `https://${domain}/${slug}`,
      sourceDomain: domain,
      readAt: new Date(readAt),
    },
  });
}

const overview = async () => {
  const res = await siteMovesRoutes.request("/site-moves");
  expect(res.status).toBe(200);
  return siteMovesSchema.parse(await res.json());
};

const decide = (fromHost: string, toHost: string | null) =>
  siteMovesRoutes.request(`/site-moves/${fromHost}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ toHost }),
  });

beforeEach(async () => {
  await prisma.manga.deleteMany();
  await prisma.siteMove.deleteMany();
  await refreshProjection();
});

describe("GET /site-moves", () => {
  it("lists the sites read on and suggests the one that was left", async () => {
    await read("secta", "old.example", "2026-12-01T10:00:00.000Z");
    await read("secta", "new.example", "2026-12-05T10:00:00.000Z");
    await read("medico", "lector.example", "2026-12-02T10:00:00.000Z");

    const { sites, suggestions } = await overview();
    expect(sites.map((site) => site.host)).toEqual([
      "new.example",
      "lector.example",
      "old.example",
    ]);
    expect(suggestions).toEqual([
      { fromHost: "old.example", toHost: "new.example", series: 1 },
    ]);
  });
});

describe("PUT and DELETE /site-moves/{fromHost}", () => {
  it("records a move, stops suggesting it, and takes it back", async () => {
    await read("secta", "old.example", "2026-12-01T10:00:00.000Z");
    await read("secta", "new.example", "2026-12-05T10:00:00.000Z");

    expect((await decide("old.example", "new.example")).status).toBe(200);
    let state = await overview();
    expect(state.suggestions).toEqual([]);
    expect(
      state.sites.find((site) => site.host === "old.example")?.movedTo,
    ).toBe("new.example");

    const undone = await siteMovesRoutes.request("/site-moves/old.example", {
      method: "DELETE",
    });
    expect(undone.status).toBe(204);
    state = await overview();
    expect(state.suggestions).toHaveLength(1);
  });

  it("silences a suggestion that is not a move", async () => {
    await read("secta", "closed.example", "2026-12-01T10:00:00.000Z");
    await read("secta", "other.example", "2026-12-05T10:00:00.000Z");

    expect((await decide("closed.example", null)).status).toBe(200);
    expect((await overview()).suggestions).toEqual([]);
  });

  it("refuses a host that is not one, and a host moving to itself", async () => {
    expect((await decide("old.example", "https://x.example/a")).status).toBe(
      400,
    );
    expect((await decide("old.example", "old.example")).status).toBe(400);
    const missing = await siteMovesRoutes.request("/site-moves/none.example", {
      method: "DELETE",
    });
    expect(missing.status).toBe(404);
  });
});
