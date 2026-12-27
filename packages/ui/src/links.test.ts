import { describe, expect, test } from "vitest";
import { addressChange, linkFinding, REDIRECTS_FINDING, withFragment } from "./links.ts";

describe("addressChange", () => {
  test("names both addresses whole, with their schemes", () => {
    expect(addressChange("http://example.org/docs", "https://example.org/docs/")).toBe("http://example.org/docs → https://example.org/docs/.");
  });

  test("warns when the new address drops https", () => {
    expect(addressChange("https://example.org/a", "http://example.org/a")).toBe("https://example.org/a → http://example.org/a. The new address uses http, not https.");
  });

  test("doesn't warn when both use http", () => {
    expect(addressChange("http://example.org/a", "http://www.example.org/a")).toBe("http://example.org/a → http://www.example.org/a.");
  });
});

describe("withFragment", () => {
  test("gives the variant that answered the bookmark's fragment, and leaves a variant with its own or an address without one as it is", () => {
    expect(withFragment("http://example.org/docs#install", "https://www.example.org/docs")).toBe("https://www.example.org/docs#install");
    expect(withFragment("http://example.org/docs#install", "https://example.org/docs#other")).toBe("https://example.org/docs#other");
    expect(withFragment("http://example.org/docs", "https://example.org/docs/")).toBe("https://example.org/docs/");
    expect(withFragment("not an address", "https://example.org/")).toBe("https://example.org/");
  });
});

describe("linkFinding", () => {
  test("names the variant a redirecting address answers at", () => {
    expect(linkFinding({ status: "ok", variant: "https://www.example.org/docs/" })).toBe("Answers at example.org/docs");
  });

  test("says an address redirects while checks don't follow redirects", () => {
    expect(linkFinding({ status: "redirects", outcome: { type: "redirects" } })).toBe(REDIRECTS_FINDING);
  });
});
