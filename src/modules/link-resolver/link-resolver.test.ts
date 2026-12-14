import { beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { prisma } from "../../db/client";
import { linkResolverRoutes } from "./link-resolver.routes";
import {
  AgentTimeout,
  agentCommand,
  buildPrompt,
  DEFAULT_RESOLVER_SETTINGS,
  getResolverSettings,
  type InstalledAgent,
  parseAnswer,
  preferredAgent,
  type ResolverDeps,
  type ResolverSettings,
  resolveLink,
  saveResolverSettings,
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
const OTHER_URL = "https://lector.example/manga/secta-de-la-montana/190";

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
  await prisma.siteMove.deleteMany();
  await prisma.linkResolverSettings.deleteMany();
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
      { url: OTHER_URL, chapterLabel: null, note: "" },
      { status: "missing", reason: "the page answered 404" },
    );
    expect(await resolveLink(manga.id, "claude", "any-site", fake)).toEqual({
      status: "rejected",
      url: OTHER_URL,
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
      { url: OTHER_URL, chapterLabel: "Capítulo 190", note: "" },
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

  it("looks elsewhere without the site that broke, wherever it moved", async () => {
    const manga = await seedSecta();
    const other = await prisma.manga.create({
      data: { canonicalName: "Otra", normalizedSlug: "otra" },
    });
    await prisma.readingEvent.create({
      data: {
        mangaId: other.id,
        chapterLabel: "Cap. 3",
        chapterNumber: 3,
        sourceUrl: "https://www.lector.example/otra/3",
        sourceDomain: "www.lector.example",
        readAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    });
    await prisma.siteMove.create({
      data: { fromHost: "olympus.example", toHost: "olympus.new" },
    });

    const brief = await seriesBrief(manga.id);
    expect(brief?.avoidHosts).toEqual(["olympus.example", "olympus.new"]);
    expect(brief?.elsewhere).toEqual(["lector.example"]);
  });

  it("refuses an answer elsewhere that lands on the site that broke", async () => {
    const manga = await seedSecta();
    const onBroken = deps(
      { url: NEW_URL, chapterLabel: "Capítulo 190", note: "" },
      { status: "ok", finalUrl: NEW_URL, text: "Secta de la montaña 190" },
    );
    expect(
      await resolveLink(manga.id, "claude", "any-site", onBroken.fake),
    ).toMatchObject({
      status: "rejected",
      reason: "it is on the site that stopped working",
    });
    const redirected = deps(
      { url: OTHER_URL, chapterLabel: "Capítulo 190", note: "" },
      { status: "ok", finalUrl: NEW_URL, text: "Secta de la montaña 190" },
    );
    expect(
      await resolveLink(manga.id, "claude", "any-site", redirected.fake),
    ).toMatchObject({ status: "rejected", url: NEW_URL });
    // The same site is what a search there is for.
    expect(
      await resolveLink(manga.id, "claude", "same-site", onBroken.fake),
    ).toMatchObject({ status: "found" });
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
          throw new Error("The agent exited 1: boom");
        },
      }),
    ).rejects.toMatchObject({ kind: "failed" });
    await expect(
      resolveLink(manga.id, "claude", "any-site", {
        ...fake,
        run: async () => {
          throw new AgentTimeout();
        },
      }),
    ).rejects.toMatchObject({ kind: "timeout" });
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

describe("a restamped address", () => {
  const HOME =
    '<a href="/series/comic-secta-de-la-montana-20261213-080420183">Secta de la montaña</a>';
  const CHAPTER = "<title>Capítulo 190 de Secta de la montaña</title>";

  /** A site whose pages are the given texts, by URL; anything else is gone. */
  function site(pages: Record<string, string>) {
    const asked: string[] = [];
    const fetchPage: ResolverDeps["fetchPage"] = async (url) => {
      asked.push(url);
      const text = pages[url];
      return text === undefined
        ? { status: "missing", reason: "the page answered 404" }
        : { status: "ok", finalUrl: url, text };
    };
    return { fetchPage, asked };
  }

  it("is read off the site's home page, without running the agent", async () => {
    const manga = await seedSecta();
    const { fake, seen } = deps({}, { status: "missing", reason: "" });
    const { fetchPage, asked } = site({
      "https://olympus.example": HOME,
      [NEW_URL]: CHAPTER,
    });
    expect(
      await resolveLink(manga.id, "claude", "same-site", {
        ...fake,
        fetchPage,
      }),
    ).toEqual({
      status: "found",
      url: NEW_URL,
      chapterLabel: "Capítulo 190",
      note: expect.stringContaining("sin usar la IA"),
      checks: { reachable: "ok", series: true, chapter: true },
    });
    expect(seen).toHaveLength(0);
    expect(asked).toEqual(["https://olympus.example", NEW_URL]);
  });

  it("is found in the data a script renders the home page from", async () => {
    const manga = await prisma.manga.create({
      data: {
        canonicalName: "Jugador 10000 años después",
        normalizedSlug: "j",
      },
    });
    await prisma.readingEvent.create({
      data: {
        mangaId: manga.id,
        chapterLabel: "Cap. 12",
        chapterNumber: 12,
        sourceUrl:
          "https://olympus.example/series/comic-jugador-10000-anos-despues-20261101-080000001/capitulo/12",
        sourceDomain: "olympus.example",
        readAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    });
    const moved =
      "https://olympus.example/series/comic-jugador-10000-anos-despues-20261213-080418529/capitulo/12";
    const { fake, seen } = deps({}, { status: "missing", reason: "" });
    const { fetchPage } = site({
      // No link, no "comic-" prefix, beside another series' slug.
      "https://olympus.example":
        '["anos-despues-20261212-000000001","jugador-10000-anos-despues-20261213-080418529"]',
      [moved]: "<title>Capítulo 12 de Jugador 10000 años después</title>",
    });
    expect(
      await resolveLink(manga.id, "claude", "same-site", {
        ...fake,
        fetchPage,
      }),
    ).toMatchObject({ status: "found", url: moved });
    expect(seen).toHaveLength(0);
  });

  it("is left to the agent when the page found is not the chapter", async () => {
    const manga = await seedSecta();
    const { fake, seen } = deps(
      { url: null, chapterLabel: null, note: "nada" },
      { status: "missing", reason: "" },
    );
    const { fetchPage } = site({
      "https://olympus.example": HOME,
      [NEW_URL]: "<title>Secta de la montaña</title>",
    });
    expect(
      await resolveLink(manga.id, "claude", "same-site", {
        ...fake,
        fetchPage,
      }),
    ).toMatchObject({ status: "not-found" });
    expect(seen).toHaveLength(1);
  });

  it("is not looked for on another site, nor for a link with no stamp", async () => {
    const stamped = await seedSecta();
    const { fake, seen } = deps(
      { url: null, chapterLabel: null, note: "nada" },
      { status: "missing", reason: "" },
    );
    const { fetchPage, asked } = site({
      "https://olympus.example": HOME,
      [NEW_URL]: CHAPTER,
    });
    await resolveLink(stamped.id, "claude", "any-site", { ...fake, fetchPage });
    expect(asked).toEqual([]);

    const plain = await prisma.manga.create({
      data: { canonicalName: "Greenskin", normalizedSlug: "greenskin" },
    });
    await prisma.readingEvent.create({
      data: {
        mangaId: plain.id,
        chapterLabel: "Cap. 8",
        chapterNumber: 8,
        sourceUrl: "https://lector.example/manhwa/greenskin/leer/8",
        sourceDomain: "lector.example",
        readAt: new Date("2026-12-13T02:00:00.000Z"),
      },
    });
    await resolveLink(plain.id, "claude", "same-site", { ...fake, fetchPage });
    expect(asked).toEqual([]);
    expect(seen).toHaveLength(2);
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
      avoidHosts: ["a.example", "b.example", "a.moved"],
      elsewhere: ["lector.example"],
    };
    expect(buildPrompt(brief, "same-site")).toContain(
      "same site it was read on (a.example)",
    );
    const elsewhere = buildPrompt(brief, "any-site");
    expect(elsewhere).toContain(
      "Do not answer with any of these hosts, nor with the same site under another domain: a.example, b.example, a.moved",
    );
    expect(elsewhere).toContain("already reads on: lector.example");
  });
});

const TUNED: ResolverSettings = {
  agent: "codex",
  claude: { model: "opus", effort: "high" },
  codex: { model: "gpt-6.2-sol", effort: "low" },
};

describe("model and effort", () => {
  it("passes nothing when the agent's own configuration decides", () => {
    const { argv } = agentCommand(claude, "/tmp/w");
    expect(argv).not.toContain("--model");
    expect(argv).not.toContain("--effort");
    const codexArgv = agentCommand(codex, "/tmp/w").argv;
    expect(codexArgv).not.toContain("--model");
    expect(codexArgv.join(" ")).not.toContain("model_reasoning_effort");
  });

  it("gives Claude Code its model and effort as flags", () => {
    const { argv } = agentCommand(claude, "/tmp/w", TUNED.claude);
    expect(argv[argv.indexOf("--model") + 1]).toBe("opus");
    expect(argv[argv.indexOf("--effort") + 1]).toBe("high");
    expect(argv[0]).toBe("/bin/claude");
  });

  it("gives Codex its model, and its effort as the documented key", () => {
    const { argv } = agentCommand(codex, "/tmp/w", TUNED.codex);
    expect(argv[argv.indexOf("--model") + 1]).toBe("gpt-6.2-sol");
    expect(argv).toContain('model_reasoning_effort="low"');
    // The prompt still comes last, on stdin.
    expect(argv.at(-1)).toBe("-");
  });

  it("runs a search with what was saved for the agent it uses", async () => {
    await saveResolverSettings(TUNED);
    const manga = await seedSecta();
    const { fake, seen } = deps(
      { url: null, chapterLabel: null, note: "No está" },
      { status: "ok", finalUrl: NEW_URL, text: "" },
    );

    await resolveLink(manga.id, "claude", "same-site", fake);

    expect(seen[0]?.argv).toContain("opus");
    expect(seen[0]?.argv).not.toContain("gpt-6.2-sol");
  });
});

describe("resolver settings", () => {
  it("are each agent's own configuration until saved", async () => {
    expect(await getResolverSettings()).toEqual(DEFAULT_RESOLVER_SETTINGS);
    await saveResolverSettings(TUNED);
    expect(await getResolverSettings()).toEqual(TUNED);
  });

  it("read a stored value the form could not send as the default", async () => {
    await prisma.linkResolverSettings.create({
      data: {
        id: 1,
        agent: "gemini",
        claudeModel: "--dangerously-skip-permissions",
        claudeEffort: "ultra",
      },
    });
    expect(await getResolverSettings()).toEqual(DEFAULT_RESOLVER_SETTINGS);
  });

  it("start a search with the chosen agent only while it is installed", () => {
    expect(preferredAgent([claude, codex], TUNED)).toBe("codex");
    expect(preferredAgent([claude], TUNED)).toBeNull();
    expect(
      preferredAgent([claude, codex], DEFAULT_RESOLVER_SETTINGS),
    ).toBeNull();
  });

  it("are saved and read back through the API", async () => {
    const put = await linkResolverRoutes.request("/link-resolver/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(TUNED),
    });
    expect(put.status).toBe(200);
    const got = await linkResolverRoutes.request("/link-resolver/settings");
    expect(await got.json()).toEqual(TUNED);
  });

  it("refuse a model that would read as a flag, and an effort not offered", async () => {
    for (const claudeTuning of [
      { model: "--dangerously-skip-permissions", effort: null },
      { model: "opus", effort: "max" },
      { model: "two words", effort: null },
    ]) {
      const response = await linkResolverRoutes.request(
        "/link-resolver/settings",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...TUNED, claude: claudeTuning }),
        },
      );
      expect(response.status).toBe(400);
    }
    expect(await getResolverSettings()).toEqual(DEFAULT_RESOLVER_SETTINGS);
  });
});
