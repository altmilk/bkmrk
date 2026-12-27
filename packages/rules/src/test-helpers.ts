import type { BookmarkView } from "./contract.ts";
import { kindsOf } from "./kinds.ts";

export function testView(overrides: Partial<BookmarkView> = {}): BookmarkView {
  return {
    id: "01000000-0000-7000-8000-000000000001",
    address: "https://github.com/sveltejs/svelte",
    origin: "https://github.com",
    protocol: "https:",
    host: "github.com",
    hostname: "github.com",
    port: "",
    pathname: "/sveltejs/svelte",
    search: "",
    hash: "",
    params: [],
    title: "Svelte",
    notes: "",
    tags: [],
    collections: [],
    text: "",
    archived: false,
    starred: false,
    savedAt: Date.UTC(2026, 0, 1),
    changedAt: Date.UTC(2026, 0, 1),
    type: null,
    kinds: kindsOf(overrides.type ?? null),
    details: null,
    suggestedTags: [],
    link: null,
    ...overrides,
  };
}
