/** @jest-environment jsdom */
import { extractProfile } from "./scraper";
import type { ScrapeProfile } from "./types";

const base = {
  domain: "example.test",
  name: "Example",
  description: "test profile",
  matchPatterns: ["https://example.test/*"],
  targetUrl: "https://example.test/*",
};

const URL_UNDER_TEST = "https://example.test/news";

const profile: ScrapeProfile = {
  ...base,
  dataSelectors: {
    articles: {
      personalDataType: "news_consumption",
      container: ".story",
      fields: { headline: { selector: "h2", type: "text" } },
    },
    markets: {
      personalDataType: "financial_interests",
      dataCategories: ["financial"],
      container: ".quote",
      fields: { symbol: { selector: ".symbol", type: "text" } },
    },
  },
};

const page = new DOMParser().parseFromString(
  `<div class="story"><h2>Headline</h2></div>
   <div class="quote"><span class="symbol">ACME</span></div>`,
  "text/html",
);

describe("selector-level consent", () => {
  it("holds back a selector whose category is not granted, and runs the rest", () => {
    const { result, diagnostics } = extractProfile(
      profile,
      page,
      URL_UNDER_TEST,
      {},
    );

    expect(result?.items.map((item) => item.selector)).toEqual(["articles"]);
    expect(diagnostics.map((d) => d.selector)).toEqual(["articles"]);
  });

  it("runs the held-back selector once its category is granted", () => {
    const { result } = extractProfile(profile, page, URL_UNDER_TEST, {
      financial: true,
    });

    expect(result?.items.map((item) => item.selector).sort()).toEqual([
      "articles",
      "markets",
    ]);
  });

  it("still gates the whole profile when the profile itself declares a category", () => {
    const wholeGated: ScrapeProfile = {
      ...profile,
      dataCategories: ["financial"],
    };

    expect(
      extractProfile(wholeGated, page, URL_UNDER_TEST, {}).result,
    ).toBeNull();
  });
});
