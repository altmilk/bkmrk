import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, test } from "vitest";
import FirstRun from "./FirstRun.svelte";

let component: ReturnType<typeof mount> | undefined;

afterEach(() => {
  if (component !== undefined) void unmount(component);
  component = undefined;
  document.body.replaceChildren();
});

function show(toolbar: "chrome" | "firefox" | undefined): HTMLElement {
  const target = document.createElement("div");
  document.body.append(target);
  component = mount(FirstRun, { target, props: { shortcut: "Alt+Shift+K", toolbar, rules: "/manager.html?view=rules", onbrowser() {}, onfile() {}, onrules() {} } });
  flushSync();
  return target;
}

const steps = (target: HTMLElement) => [...target.querySelectorAll(".pin-steps li")].map((step) => step.textContent?.trim());

test("the pin hint names each browser's menu path in its own words", () => {
  expect(steps(show("chrome"))).toEqual(["Extensions", "Pin bkmrk"]);
  void unmount(component as ReturnType<typeof mount>);
  component = undefined;
  document.body.replaceChildren();
  expect(steps(show("firefox"))).toEqual(["Extensions", "bkmrk", "Pin to Toolbar"]);
});

test("a browser without a toolbar button to pin shows no hint, and Dismiss hides it", () => {
  const none = show(undefined);
  expect(none.querySelector(".pin-hint")).toBeNull();
  expect(none.querySelector("h2")?.textContent).toBe("Your library is empty");
  void unmount(component as ReturnType<typeof mount>);
  component = undefined;
  document.body.replaceChildren();

  const shown = show("chrome");
  shown.querySelector<HTMLButtonElement>(".pin-hint button[aria-label=Dismiss]")?.click();
  flushSync();
  expect(shown.querySelector(".pin-hint")).toBeNull();
});
