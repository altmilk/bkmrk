import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import RuleEditor from "./RuleEditor.svelte";
import type { DataConsent, ManagerSource, RuleRow } from "./source.ts";

const row = (id: string): RuleRow => ({ id, name: id, code: "", permissions: [], trigger: { type: "manual" }, enabled: false, versions: { name: "1", code: "1" }, run: {} as RuleRow["run"] });

let component: ReturnType<typeof mount> | undefined;
let shown: string | undefined;
let consent: DataConsent;
let answer: (granted: boolean) => void;
let written: [id: unknown, granted: boolean][];
let said: string[];

const close = () => {
  if (component !== undefined) void unmount(component);
  component = undefined;
};

/** The editor of the rule "first", whose `id` prop follows `shown`, as the manager's follows its address. */
beforeEach(async () => {
  shown = "first";
  consent = "missing";
  written = [];
  said = [];
  const rules = {
    base() {},
    draft() {},
    discard() {},
    get: async (id: string) => row(id),
    siteAccess: async () => "none",
    consent: async () => consent,
    requestSiteAccess: () => new Promise<boolean>((resolve) => (answer = resolve)),
    network: async (id: string, granted: boolean) => {
      written.push([id, granted]);
      return { ...row(id), permissions: ["network"] };
    },
    prompt: async () => "",
    compile: async () => undefined,
    reference: { suggestRunLimit: 1 },
  };
  const source = { rules, subscribe: () => () => {}, report: (error: unknown) => { throw error; } } as unknown as ManagerSource;
  component = mount(RuleEditor, {
    target: document.body,
    props: {
      source,
      get id() {
        return shown as string;
      },
      counts: undefined,
      collections: [],
      saved: [],
      savedCounts: new Map(),
      version: 0,
      focus: undefined,
      running: false,
      onclose() {},
      onguard: () => () => {},
      ondeleted() {},
      onduplicated() {},
      onname() {},
      onapply: async () => undefined,
      onundo() {},
      announce: (text: string) => void said.push(text),
    },
  });
  const network = await vi.waitFor(() => {
    const pill = [...document.querySelectorAll<HTMLButtonElement>("button.pill")].find((button) => button.textContent.includes("Network"));
    if (pill === undefined || pill.disabled) throw new Error("the editor isn't ready");
    return pill;
  });
  network.click();
  flushSync();
  [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].find((item) => item.textContent.trim() === "On")?.click();
  await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
});

afterEach(() => {
  close();
  document.body.replaceChildren();
});

test.each([["another rule", "second"], ["the list of rules", undefined]])("allowing Firefox's prompt after opening %s gives the network to the rule that asked", async (_name, next) => {
  shown = next;
  close();
  consent = "given";
  answer(true);
  await vi.waitFor(() => expect(written).toEqual([["first", true]]));
});

test("declining it writes nothing and says why", async () => {
  answer(false);
  await vi.waitFor(() => expect(said).toEqual(["Couldn't turn Network on. A rule needs your consent in Firefox before it can send data."]));
  expect(written).toEqual([]);
});
