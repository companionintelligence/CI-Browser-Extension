import ciStateReducer, { setScrapeConsent } from "./ciStateSlice";

describe("setScrapeConsent", () => {
  const initial = ciStateReducer(undefined, { type: "@@init" });

  it("grants one category and leaves the others alone", () => {
    const granted = ciStateReducer(
      initial,
      setScrapeConsent({ category: "financial", granted: true }),
    );

    expect(granted.scrapeConsent).toEqual({ financial: true });
  });

  it("records a revoked category as not granted", () => {
    const granted = ciStateReducer(
      initial,
      setScrapeConsent({ category: "financial", granted: true }),
    );
    const revoked = ciStateReducer(
      granted,
      setScrapeConsent({ category: "financial", granted: false }),
    );

    expect(revoked.scrapeConsent.financial).toBe(false);
  });
});
