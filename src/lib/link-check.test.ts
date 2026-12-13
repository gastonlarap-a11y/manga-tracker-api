import { describe, expect, it } from "bun:test";
import { isPublicHttpsUrl, namesChapter, namesSeries } from "./link-check";

describe("namesSeries", () => {
  it("finds a title in the page or the address, accents and case aside", () => {
    expect(
      namesSeries("<h1>SECTA DE LA MONTAÑA</h1>", "https://x.example/1", [
        "Secta de la montaña",
      ]),
    ).toBe(true);
    expect(
      namesSeries(
        "",
        "https://x.example/series/comic-secta-de-la-montana/capitulo/190",
        ["Secta de la montaña"],
      ),
    ).toBe(true);
  });

  it("accepts any of the series' titles, and refuses another series", () => {
    expect(
      namesSeries("Mount Hua Sect", "https://x.example", [
        "Secta de la montaña",
        "Return of the Mount Hua Sect",
      ]),
    ).toBe(true);
    expect(
      namesSeries("Soldado esqueleto", "https://x.example", [
        "Secta de la montaña",
      ]),
    ).toBe(false);
  });
});

describe("namesChapter", () => {
  it("matches the number as a whole word only", () => {
    expect(namesChapter("Capítulo 190", "https://x.example", 190)).toBe(true);
    expect(namesChapter("", "https://x.example/capitulo/190", 190)).toBe(true);
    expect(namesChapter("Capítulo 1900", "https://x.example", 190)).toBe(false);
  });
});

describe("isPublicHttpsUrl", () => {
  it("allows a public https page only", () => {
    expect(isPublicHttpsUrl("https://olympus.example/x")).toBe(true);
    expect(isPublicHttpsUrl("http://olympus.example/x")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost/x")).toBe(false);
    expect(isPublicHttpsUrl("https://127.0.0.1/x")).toBe(false);
    expect(isPublicHttpsUrl("https://[::1]/x")).toBe(false);
    expect(isPublicHttpsUrl("https://router.local/x")).toBe(false);
    expect(isPublicHttpsUrl("https://user:pass@olympus.example/")).toBe(false);
    expect(isPublicHttpsUrl("not a url")).toBe(false);
  });
});
