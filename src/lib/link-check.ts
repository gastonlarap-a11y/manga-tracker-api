/**
 * Whether a page an AI agent proposed is the chapter it claims to be.
 *
 * An agent can invent a URL, or find the right series and the wrong chapter.
 * Nothing it says is taken on its word: the page is fetched once, and its
 * address and text have to name the series and the chapter. Pure functions
 * only; the fetch belongs to the caller.
 */

/** Lower case, accents gone, every run of anything else one space. */
export function plainText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Whether the page names one of the series' titles: most of a title's
 * significant words (four letters or more) appear in the page or its address.
 * Lenient on purpose — sites add a tagline or drop an article — but a page
 * about another series rarely shares most of a title's words.
 */
export function namesSeries(
  page: string,
  url: string,
  titles: readonly string[],
): boolean {
  const haystack = new Set(plainText(`${url} ${page}`).split(" "));
  return titles.some((title) => {
    const words = plainText(title)
      .split(" ")
      .filter((word) => word.length >= 4);
    if (words.length === 0) {
      return false;
    }
    const found = words.filter((word) => haystack.has(word)).length;
    return found / words.length >= 0.6;
  });
}

/** Whether the chapter number appears in the address or the page. */
export function namesChapter(
  page: string,
  url: string,
  chapter: number,
): boolean {
  const number = String(chapter);
  return plainText(`${url} ${page}`).split(" ").includes(number);
}

/**
 * Whether a proposed address may be fetched at all: https, a real domain
 * name. Never a bare host, an IP literal or anything local — the agent read
 * pages on the open web, and its answer must not turn this server into a way
 * to reach the machine's own network.
 */
export function isPublicHttpsUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    host.includes(".") &&
    !host.startsWith("[") &&
    !/^\d+(\.\d+){3}$/.test(host) &&
    host !== "localhost" &&
    !host.endsWith(".localhost") &&
    !host.endsWith(".local") &&
    !host.endsWith(".internal")
  );
}
