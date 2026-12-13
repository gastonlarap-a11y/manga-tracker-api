import { beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { prisma } from "../../db/client";
import {
  agentCommand,
  buildPrompt,
  type InstalledAgent,
  parseAnswer,
  type ResolverDeps,
  resolveLink,
  seriesBrief,
} from "./link-resolver.service";

const claude: InstalledAgent = { name: "claude", path: "/bin/claude" };
const codex: InstalledAgent = { name: "codex", path: "/bin/codex" };

async function seedSecta() {
  const manga = await prisma.manga.create({
    data: { canonicalName: "Secta de la montaña", normalizedSlug: "secta" },
  });
  await prisma.readingEvent.create({
    data: {
      mangaId: manga.id,
      chapterLabel: "Capítulo 190",
      chapterNumber: 190,
      sourceUrl:
        "https://olympus.example/series/comic-secta-de-la-montana-20261206-080442117/capitulo/190",
      sourceDomain: "olympus.example",
      readAt: new Date("2026-12-06T10:00:00.000Z"),
    },
  });
  return manga;
}

const NEW_URL =
  "https://olympus.example/series/comic-secta-de-la-montana-20261213-080420183/capitulo/190";

function deps(
  answer: unknown,
  page: Awaited<ReturnType<ResolverDeps["fetchPage"]>>,
) {
  const seen: { prompt: string; argv: string[] }[] = [];
  const fake: ResolverDeps = {
    findAgents: async () => [claude],
    run: async (command, prompt) => {
      seen.push({ prompt, argv: command.argv });
      return {
        stdout: JSON.stringify({ result: "", structured_output: answer }),
        outputFile: null,
      };
    },
    fetchPage: async () => page,
  };
  return { fake, seen };
}

beforeEach(async () => {
  await prisma.manga.deleteMany();
});

describe("resolveLink", () => {
  it("offers a page that opens and names the series and the chapter", async () => {
    const manga = await seedSecta();
    const { fake, seen } = deps(
      { url: NEW_URL, chapterLabel: "Capítulo 190", note: "Nueva URL" },
      {
        status: "ok",
        finalUrl: NEW_URL,
        text: "<h1>Secta de la Montaña</h1><p>Capítulo 190</p>",
      },
    );

    const outcome = await resolveLink(manga.id, "claude", "same-site", fake);

    expect(outcome).toEqual({
      status: "found",
      url: NEW_URL,
      chapterLabel: "Capítulo 190",
      note: "Nueva URL",
      checks: { reachable: "ok", series: true, chapter: true },
    });
    expect(seen[0]?.prompt).toContain("Secta de la montaña");
    expect(seen[0]?.prompt).toContain("comic-secta-de-la-montana-20261206");
  });

  it("refuses a page that does not open", async () => {
    const manga = await seedSecta();
    const { fake } = deps(
      { url: NEW_URL, chapterLabel: null, note: "" },
      { status: "missing", reason: "the page answered 404" },
    );
    expect(await resolveLink(manga.id, "claude", "any-site", fake)).toEqual({
      status: "rejected",
      url: NEW_URL,
      reason: "the page answered 404",
      note: "",
    });
  });

  it("refuses the very link that stopped working", async () => {
    const manga = await seedSecta();
    const brief = await seriesBrief(manga.id);
    const { fake } = deps(
      { url: brief?.recentUrls[0], chapterLabel: null, note: "" },
      { status: "ok", finalUrl: "x", text: "" },
    );
    const outcome = await resolveLink(manga.id, "claude", "same-site", fake);
    expect(outcome.status).toBe("rejected");
  });

  it("flags a page that opens but names another series", async () => {
    const manga = await seedSecta();
    const { fake } = deps(
      { url: NEW_URL, chapterLabel: "Capítulo 190", note: "" },
      {
        status: "ok",
        finalUrl: "https://other.example/x/9",
        text: "Otro manga",
      },
    );
    const outcome = await resolveLink(manga.id, "claude", "any-site", fake);
    expect(outcome).toMatchObject({
      status: "found",
      checks: { reachable: "ok", series: false, chapter: false },
    });
  });

  it("passes on what the agent could not find", async () => {
    const manga = await seedSecta();
    const { fake } = deps(
      { url: null, chapterLabel: null, note: "El sitio cerró" },
      { status: "missing", reason: "unused" },
    );
    expect(await resolveLink(manga.id, "claude", "same-site", fake)).toEqual({
      status: "not-found",
      note: "El sitio cerró",
    });
  });

  it("reports an agent that is not installed, or that fails", async () => {
    const manga = await seedSecta();
    const { fake } = deps({}, { status: "missing", reason: "" });
    await expect(
      resolveLink(manga.id, "codex", "same-site", fake),
    ).rejects.toMatchObject({ kind: "no-agent" });
    await expect(
      resolveLink(manga.id, "claude", "same-site", {
        ...fake,
        run: async () => {
          throw new Error("The agent timed out");
        },
      }),
    ).rejects.toMatchObject({ kind: "failed" });
    // The failure released the lock: the next search runs.
    const outcome = await resolveLink(manga.id, "claude", "same-site", {
      ...fake,
      run: async () => ({
        stdout: JSON.stringify({
          structured_output: { url: null, chapterLabel: null, note: "nada" },
        }),
        outputFile: null,
      }),
    });
    expect(outcome.status).toBe("not-found");
  });
});

describe("agent commands", () => {
  it("gives Claude Code the two web tools and nothing else", () => {
    const { argv, outputFile } = agentCommand(claude, "/tmp/w");
    expect(argv).toContain("--print");
    expect(argv[argv.indexOf("--tools") + 1]).toBe("WebFetch,WebSearch");
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(argv).toContain("--strict-mcp-config");
    expect(outputFile).toBeUndefined();
  });

  it("runs Codex read-only with live search, its answer in a file", () => {
    const { argv, outputFile } = agentCommand(codex, "/tmp/w");
    expect(argv.slice(0, 4)).toEqual([
      "/bin/codex",
      "exec",
      "--sandbox",
      "read-only",
    ]);
    expect(argv).toContain('web_search="live"');
    // join, as the code does: a backslash on Windows.
    expect(outputFile).toBe(join("/tmp/w", "answer.json"));
  });

  it("reads each agent's answer where it leaves it", () => {
    const answer = { url: NEW_URL, chapterLabel: "190", note: "ok" };
    expect(
      parseAnswer(
        "claude",
        JSON.stringify({ structured_output: answer }),
        null,
      ),
    ).toEqual(answer);
    expect(parseAnswer("codex", "", JSON.stringify(answer))).toEqual(answer);
    expect(() =>
      parseAnswer("claude", JSON.stringify({ result: "no" }), null),
    ).toThrow();
  });

  it("asks another site only when told to", () => {
    const brief = {
      titles: ["Secta"],
      chapterLabel: "190",
      chapterNumber: 190,
      recentUrls: ["https://a.example/1"],
      hosts: ["a.example", "b.example"],
    };
    expect(buildPrompt(brief, "same-site")).toContain(
      "same site it was read on (a.example)",
    );
    expect(buildPrompt(brief, "any-site")).toContain("a.example, b.example");
  });
});
