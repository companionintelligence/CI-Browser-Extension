import { validateProfile } from "./validate";

/** A valid profile with one DOM selector, plus whatever the test adds to it. */
function profileWith(selector: Record<string, unknown>) {
  return {
    domain: "example.test",
    name: "Example",
    description: "test profile",
    matchPatterns: ["https://example.test/*"],
    targetUrl: "https://example.test/*",
    dataSelectors: {
      markets: {
        personalDataType: "financial_interests",
        container: ".quote",
        fields: { symbol: { selector: ".symbol", type: "text" } },
        ...selector,
      },
    },
  };
}

describe("selector-level dataCategories", () => {
  it("accepts a selector that declares a known category", () => {
    expect(
      validateProfile(profileWith({ dataCategories: ["financial"] })),
    ).toEqual([]);
  });

  it("refuses an unknown category on a selector, naming the selector", () => {
    expect(
      validateProfile(profileWith({ dataCategories: ["finance"] })),
    ).toEqual([
      expect.objectContaining({ path: "dataSelectors.markets.dataCategories" }),
    ]);
  });

  it("refuses a selector's categories when they are not an array", () => {
    expect(
      validateProfile(profileWith({ dataCategories: "financial" })),
    ).toEqual([
      expect.objectContaining({ path: "dataSelectors.markets.dataCategories" }),
    ]);
  });
});
