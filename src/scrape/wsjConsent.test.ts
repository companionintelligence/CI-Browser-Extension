import { SCRAPE_PROFILES } from "./profiles";
import { dataCategoriesOf } from "./types";

const wsj = SCRAPE_PROFILES.find((profile) => profile.domain === "wsj.com");

describe("WSJ consent", () => {
  it("gates its market quotes and leaves its articles free", () => {
    expect(wsj?.dataCategories).toBeUndefined();
    expect(wsj?.dataSelectors.markets?.dataCategories).toEqual(["financial"]);
    expect(wsj?.dataSelectors.articles?.dataCategories).toBeUndefined();
  });

  it("reads financial data through that one selector only", () => {
    expect(wsj && dataCategoriesOf(wsj)).toEqual(["financial"]);
  });
});
