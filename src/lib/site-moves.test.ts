import { describe, expect, it } from "bun:test";
import {
  finalHost,
  hostOf,
  movedUrl,
  movesByHost,
  suggestSiteMoves,
} from "./site-moves";

const day = (n: number) => new Date(Date.UTC(2026, 6, n));

describe("movedUrl", () => {
  const moves = movesByHost([
    { fromHost: "olympus-a.example", toHost: "olympus-b.example" },
    { fromHost: "olympus-b.example", toHost: "www.olympus-c.example" },
    { fromHost: "closed.example", toHost: null },
  ]);

  it("serves a link on the host its site moved to, path untouched", () => {
    expect(
      movedUrl(
        "https://www.olympus-b.example/series/x/capitulo/9?p=1#top",
        moves,
      ),
    ).toBe("https://olympus-c.example/series/x/capitulo/9?p=1#top");
  });

  it("follows a chain of moves to its end", () => {
    expect(movedUrl("https://olympus-a.example/x/1", moves)).toBe(
      "https://olympus-c.example/x/1",
    );
  });

  it("leaves alone a host that did not move, and one turned down", () => {
    expect(movedUrl("https://lector.example/x/1", moves)).toBe(
      "https://lector.example/x/1",
    );
    expect(movedUrl("https://closed.example/x/1", moves)).toBe(
      "https://closed.example/x/1",
    );
    expect(movedUrl("not a url", moves)).toBe("not a url");
  });

  it("stops at a cycle instead of looping", () => {
    const cycle = movesByHost([
      { fromHost: "a.example", toHost: "b.example" },
      { fromHost: "b.example", toHost: "a.example" },
    ]);
    expect(finalHost("a.example", cycle)).toBe("b.example");
  });

  it("reads the host of a link without www. and without case", () => {
    expect(hostOf("https://WWW.Lector.example/x")).toBe("lector.example");
    expect(hostOf("nope")).toBeNull();
  });
});

describe("suggestSiteMoves", () => {
  it("proposes a host left for another one", () => {
    const suggestions = suggestSiteMoves(
      [
        { seriesId: "secta", host: "old.example", readAt: day(1) },
        { seriesId: "secta", host: "old.example", readAt: day(3) },
        { seriesId: "secta", host: "new.example", readAt: day(4) },
        { seriesId: "medico", host: "old.example", readAt: day(2) },
        { seriesId: "medico", host: "new.example", readAt: day(5) },
      ],
      new Set(),
    );
    expect(suggestions).toEqual([
      { fromHost: "old.example", toHost: "new.example", series: 2 },
    ]);
  });

  it("never proposes two sites read side by side", () => {
    expect(
      suggestSiteMoves(
        [
          { seriesId: "secta", host: "a.example", readAt: day(1) },
          { seriesId: "secta", host: "b.example", readAt: day(2) },
          // a.example is still read after b.example began
          { seriesId: "otra", host: "a.example", readAt: day(3) },
        ],
        new Set(),
      ),
    ).toEqual([]);
  });

  it("needs a series that went from one host to the other", () => {
    expect(
      suggestSiteMoves(
        [
          { seriesId: "secta", host: "a.example", readAt: day(1) },
          { seriesId: "otra", host: "b.example", readAt: day(2) },
        ],
        new Set(),
      ),
    ).toEqual([]);
  });

  it("stays quiet about a host already decided", () => {
    expect(
      suggestSiteMoves(
        [
          { seriesId: "secta", host: "old.example", readAt: day(1) },
          { seriesId: "secta", host: "new.example", readAt: day(2) },
        ],
        new Set(["old.example"]),
      ),
    ).toEqual([]);
  });
});
