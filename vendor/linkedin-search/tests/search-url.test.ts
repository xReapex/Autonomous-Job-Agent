import { describe, expect, test } from "bun:test";
import { buildUrl, firstRequestStart, requestPagesForLimit, type SearchOpts } from "../src/commands/search";

const opts = (extra: Partial<SearchOpts> = {}): SearchOpts => ({
  query: "développeur PHP",
  location: "Île-de-France, France",
  geoId: "104246759",
  jobage: 1,
  sort: "recent",
  page: 1,
  limit: 25,
  format: "json",
  ...extra,
});

describe("fresh LinkedIn request planning", () => {
  test("uses the newest-first and 24-hour filters", () => {
    const url = new URL(buildUrl(opts()));
    expect(url.searchParams.get("sortBy")).toBe("DD");
    expect(url.searchParams.get("f_TPR")).toBe("r86400");
    expect(url.searchParams.get("geoId")).toBe("104246759");
  });

  test("keeps the default relevance order when recent is not requested", () => {
    const url = new URL(buildUrl(opts({ sort: "relevant" })));
    expect(url.searchParams.has("sortBy")).toBe(false);
  });

  test("caller pages advance by a whole multi-request batch", () => {
    expect(requestPagesForLimit(25)).toBe(5);
    expect(firstRequestStart(1, 25)).toBe(0);
    expect(firstRequestStart(2, 25)).toBe(25);
    expect(new URL(buildUrl(opts({ page: 2, start: firstRequestStart(2, 25) }))).searchParams.get("start")).toBe("25");
  });
});
