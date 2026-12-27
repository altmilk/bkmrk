import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LINK_DATA, RULE_DATA } from "./data-types.ts";

let getAll: () => Promise<{ data_collection?: string[] }>;
let sent: string[];

/** The modules read `browser` as they load. */
async function load(firefox: boolean) {
  if (firefox) vi.stubEnv("FIREFOX", "true");
  return { ...(await import("./data-consent.ts")), ...(await import("./rule-fetch.ts")) };
}

beforeEach(() => {
  vi.resetModules();
  sent = [];
  vi.stubGlobal("browser", { runtime: { id: "test" }, permissions: { getAll: () => getAll() } });
  vi.stubGlobal("fetch", async (url: string) => {
    sent.push(url);
    return new Response("ok", { headers: { "access-control-allow-origin": "*" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const REQUEST = { url: "https://rules.example.com/?title=A", method: "GET" as const, headers: [] };
const options = () => ({ signal: new AbortController().signal, maxLength: 100 });

test.each([
  ["every type", [...RULE_DATA], "given", "given"],
  ["what Check links sends", [...LINK_DATA], "missing", "given"],
  ["one type of the two Check links sends", ["bookmarksInfo"], "missing", "missing"],
  ["none", [], "missing", "missing"],
  ["no answer, as a Firefox that can't ask gives", undefined, "unavailable", "unavailable"],
] as const)("consent to %s decides for rules and for Check links", async (_name, held, rules, links) => {
  getAll = async () => (held === undefined ? {} : { data_collection: [...held] });
  const { dataConsent, consentRefusal, extensionFetch, NO_CONSENT } = await load(true);
  expect(await dataConsent(RULE_DATA)).toBe(rules);
  expect(await dataConsent(LINK_DATA)).toBe(links);
  expect(await consentRefusal(["network"])).toEqual(rules === "given" ? undefined : NO_CONSENT);
  expect(await consentRefusal([])).toBeUndefined();
  const fetched = extensionFetch(REQUEST, options());
  if (rules === "given") await expect(fetched).resolves.toMatchObject({ status: 200 });
  else await expect(fetched).rejects.toThrow(NO_CONSENT.message);
  expect(sent).toEqual(rules === "given" ? [REQUEST.url] : []);
});

test("a rule sends nothing when Firefox can't read the consent", async () => {
  getAll = () => Promise.reject(new Error("no permissions"));
  const reported = vi.spyOn(console, "error").mockImplementation(() => {});
  const { extensionFetch, NO_CONSENT } = await load(true);
  await expect(extensionFetch(REQUEST, options())).rejects.toThrow(NO_CONSENT.message);
  expect(sent).toEqual([]);
  expect(reported).toHaveBeenCalled();
  reported.mockRestore();
});

test("Chrome sends without reading any consent, and its requests for access name no data", async () => {
  getAll = () => Promise.reject(new Error("Chrome isn't asked"));
  const access = { origins: ["https://*/*"] };
  const chrome = await load(false);
  expect(await chrome.dataConsent(RULE_DATA)).toBe("given");
  await expect(chrome.extensionFetch(REQUEST, options())).resolves.toMatchObject({ status: 200 });
  expect(chrome.withData(access, RULE_DATA)).toEqual(access);
  vi.resetModules();
  const firefox = await load(true);
  expect(firefox.withData(access, LINK_DATA)).toEqual({ ...access, data_collection: ["bookmarksInfo", "browsingActivity"] });
});
