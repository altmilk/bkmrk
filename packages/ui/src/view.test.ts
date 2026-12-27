import { expect, test } from "vitest";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settings.ts";
import { isOldAddress, PAGES, readView, viewSearch, type View } from "./view.ts";

test("readView reads an empty id as no selection", () => {
  expect(readView("?id=")).toEqual({ filter: { type: "all" }, query: "", id: undefined });
  expect(readView("?q=a&id=")).toEqual({ filter: { type: "all" }, query: "a", id: undefined });
});

test("each view reads back from the query string it writes", () => {
  const views: View[] = [
    { filter: { type: "all" }, query: "", id: undefined },
    { filter: { type: "unfiled" }, query: "a b", id: "x" },
    { filter: { type: "archived" }, query: "", sort: "title", id: undefined },
    { filter: { type: "archived" }, query: "", id: "x" },
    { filter: { type: "starred" }, query: "q", id: "x" },
    { filter: { type: "collection", id: "0190d4a5-0000-7000-8000-000000000000" }, query: "q&id=1", id: undefined },
    { filter: { type: "tag", tag: "c++ & go/rust?" }, query: "", id: undefined },
    { filter: { type: "saved", id: "0190d4a5-0000-7000-8000-000000000000" }, query: 'tag:"a b" -site:x.com', id: "y" },
    { history: { bookmark: undefined } },
    { history: { bookmark: "0190d4a5-0000-7000-8000-000000000000" } },
    { rules: { rule: undefined } },
    { rules: { rule: "0190d4a5-0000-7000-8000-000000000000" } },
    { read: { id: "0190d4a5-0000-7000-8000-000000000000", from: { filter: { type: "all" }, query: "" } } },
    { read: { id: "x", from: { filter: { type: "starred" }, query: "a b", sort: "title" } } },
    { read: { id: "x", from: { filter: { type: "saved", id: "s" }, query: "rollback" } } },
    { read: { id: "x", from: { filter: { type: "collection", id: "c" }, query: "" } } },
    { read: { id: "x", from: { filter: { type: "tag", tag: "a&b" }, query: "q" } } },
  ];
  for (const view of views) expect(readView(viewSearch(view))).toEqual(view);
  expect(viewSearch({ filter: { type: "tag", tag: "a b" }, query: "x", id: "y" })).toBe("?tag=a+b&q=x&id=y");
});

test("the address names a sort other than the default, and an unknown sort reads as the default", () => {
  expect(viewSearch({ filter: { type: "tag", tag: "a" }, query: "x", sort: "site", id: "y" })).toBe("?tag=a&q=x&sort=site&id=y");
  expect(viewSearch({ filter: { type: "all" }, query: "", sort: "best", id: undefined })).toBe("");
  expect(readView("?sort=best")).toEqual({ filter: { type: "all" }, query: "", id: undefined });
  expect(readView("?sort=size")).toEqual({ filter: { type: "all" }, query: "", id: undefined });
  expect(readView("?q=a&sort=oldest")).toEqual({ filter: { type: "all" }, query: "a", sort: "oldest", id: undefined });
  expect(readView("?view=history&sort=title")).toEqual({ history: { bookmark: undefined } });
});

test("an unknown or empty view reads as every bookmark, and a collection outranks a tag", () => {
  expect(readView("?view=trash")).toMatchObject({ filter: { type: "all" } });
  expect(readView("?c=&tag=")).toMatchObject({ filter: { type: "all" } });
  expect(readView("?tag=a&c=b")).toMatchObject({ filter: { type: "collection", id: "b" } });
});

test("the history leaves out the search and reads an empty id as every change", () => {
  expect(readView("?view=history&q=a&c=b&id=")).toEqual({ history: { bookmark: undefined } });
  expect(viewSearch({ history: { bookmark: "x" } })).toBe("?view=history&id=x");
});

test("the rules leave out the search and the library's view, and read an empty rule as the list", () => {
  expect(readView("?view=rules&q=a&c=b&id=x&rule=")).toEqual({ rules: { rule: undefined } });
  expect(viewSearch({ rules: { rule: "r" } })).toBe("?view=rules&rule=r");
});

test("a saved search keeps the raw query beside it, and a saved view without an id reads as every bookmark", () => {
  expect(viewSearch({ filter: { type: "saved", id: "s" }, query: "before:2025  (x OR y)", id: undefined })).toBe("?view=saved&f=s&q=before%3A2025++%28x+OR+y%29");
  expect(readView("?view=saved&f=s&q=before%3A2025++%28x+OR+y%29")).toEqual({ filter: { type: "saved", id: "s" }, query: "before:2025  (x OR y)", id: undefined });
  expect(readView("?view=saved")).toMatchObject({ filter: { type: "all" } });
});

test("the reader names the list it was opened from, with from= in place of view=, and reads a missing id as every bookmark", () => {
  expect(readView("?view=read&q=a&c=b&id=x")).toEqual({ read: { id: "x", from: { filter: { type: "collection", id: "b" }, query: "a" } } });
  expect(readView("?view=read&id=x")).toEqual({ read: { id: "x", from: { filter: { type: "all" }, query: "" } } });
  expect(viewSearch({ read: { id: "x&y", from: { filter: { type: "all" }, query: "" } } })).toBe("?view=read&id=x%26y");
  expect(viewSearch({ read: { id: "x", from: { filter: { type: "archived" }, query: "rollback", sort: "oldest" } } })).toBe("?view=read&id=x&from=archived&q=rollback&sort=oldest");
  expect(readView("?view=read&id=")).toEqual({ filter: { type: "all" }, query: "", id: undefined });
});

test("each page reads back from its address and leaves out the list's search and view; Removed keeps its own search", () => {
  for (const page of PAGES.filter((name) => name !== "removed")) {
    expect(readView(viewSearch({ page }))).toEqual({ page });
    expect(viewSearch({ page })).toBe(`?view=${page}`);
  }
  expect(readView("?view=tags&q=a&tag=b&id=x")).toEqual({ page: "tags" });
  expect(viewSearch({ page: "removed", query: "" })).toBe("?view=removed");
  expect(readView("?view=removed")).toEqual({ page: "removed", query: "" });
  for (const query of ["kettle", "in:Removed  a&b", "tag:x #1 ?"]) {
    expect(readView(viewSearch({ page: "removed", query }))).toEqual({ page: "removed", query });
  }
  expect(readView("?view=removed&q=a&tag=b&id=x")).toEqual({ page: "removed", query: "a" });
});

test("each section of Settings has its own address, General's without a section, and an unknown section reads as General", () => {
  for (const section of Object.keys(SETTINGS_SECTIONS) as SettingsSection[]) {
    const search = viewSearch({ page: "settings", section });
    expect(search).toBe(section === "general" ? "?view=settings" : `?view=settings&section=${section}`);
    expect(readView(search)).toEqual(section === "general" ? { page: "settings" } : { page: "settings", section });
  }
  expect(readView("?view=settings&section=nothing")).toEqual({ page: "settings" });
  expect(readView("?view=settings&section=general")).toEqual({ page: "settings" });
  expect(isOldAddress("?view=settings&section=import-export")).toBe(false);
  expect(isOldAddress("?view=settings")).toBe(false);
  expect(isOldAddress("?view=settings&section=nothing")).toBe(true);
  expect(isOldAddress("?view=settings&section=general")).toBe(true);
  expect(isOldAddress("?view=settings&section=")).toBe(true);
  expect(viewSearch(readView("?view=settings&section=nothing"))).toBe("?view=settings");
});

test("`?view=transfer` reads as Settings' Import and export, which the manager writes in its place", () => {
  expect(readView("?view=transfer")).toEqual({ page: "settings", section: "import-export" });
  expect(isOldAddress("?view=transfer")).toBe(true);
  expect(viewSearch(readView("?view=transfer"))).toBe("?view=settings&section=import-export");
});
