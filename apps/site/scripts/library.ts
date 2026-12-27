import type { SeedBookmark, SeedCollection } from "../../extension/e2e/library.ts";
import { CHILI, OUTLIVE, PLAIN_TEXT, SMALL_SOFTWARE, SYNC } from "./pages.ts";

export const COLLECTIONS: SeedCollection[] = [
  { name: "Reading" },
  { name: "Later", parent: "Reading" },
  { name: "Reference" },
  { name: "Docs", parent: "Reference" },
  { name: "Recipes" },
  { name: "Travel" },
  { name: "Japan", parent: "Travel" },
  { name: "Work" },
];

export const LIBRARY: SeedBookmark[] = [
  { address: "https://slowwebjournal.com/essays/files-that-outlive-the-app/", title: "Files that outlive the app", tags: ["essays", "local-first"], collections: ["Reading"], starred: true, text: OUTLIVE, age: 40 },
  { address: "https://commonplacejournal.net/a-year-of-plain-text-notes/", title: "A year of plain-text notes", tags: ["essays", "notes"], collections: ["Later"], text: PLAIN_TEXT, age: 21 },
  { address: "https://www.inkandswitch.com/local-first/", title: "Local-first software: You own your data, in spite of the cloud", tags: ["essays", "local-first"], collections: ["Reading"], age: 41 },
  { address: "https://craftinginterpreters.com/a-tree-walk-interpreter.html", title: "A Tree-Walk Interpreter · Crafting Interpreters", tags: ["books", "programming"], collections: ["Reading", "Later"], age: 33 },
  { address: "https://paulgraham.com/greatwork.html", title: "How to Do Great Work", tags: ["essays"], collections: ["Later"], age: 22 },
  { address: "https://martinfowler.com/articles/patterns-of-distributed-systems/", title: "Patterns of Distributed Systems", tags: ["architecture"], collections: ["Later"], age: 29 },
  { address: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API", title: "IndexedDB API - Web APIs | MDN", tags: ["web"], collections: ["Docs"], age: 18 },
  { address: "https://developer.chrome.com/docs/extensions/reference/api/offscreen", title: "chrome.offscreen | API | Chrome for Developers", tags: ["extensions", "web"], collections: ["Docs"], age: 16 },
  { address: "https://extensionworkshop.com/documentation/develop/", title: "Develop | Firefox Extension Workshop", tags: ["extensions"], collections: ["Docs"], age: 16 },
  { address: "https://docs.python.org/3/library/asyncio.html", title: "asyncio — Asynchronous I/O", tags: ["python"], collections: ["Docs"], age: 60 },
  { address: "https://www.rfc-editor.org/rfc/rfc9110", title: "RFC 9110: HTTP Semantics", tags: ["web"], collections: ["Reference"], age: 75 },
  { address: "https://sqlite.org/fts5.html", title: "SQLite FTS5 Extension", tags: ["databases", "search"], collections: ["Reference"], age: 12 },
  { address: "https://github.com/sveltejs/svelte", title: "sveltejs/svelte: web development for the rest of us", tags: ["web"], age: 3 },
  { address: "https://github.com/quickwit-oss/tantivy", title: "quickwit-oss/tantivy: Tantivy is a full-text search engine library inspired by Apache Lucene and written in Rust", tags: ["search"], age: 6 },
  { address: "https://github.com/mozilla/readability", title: "mozilla/readability: A standalone version of the readability lib", age: 8 },
  { address: "https://github.com/microsoft/playwright", title: "microsoft/playwright: Playwright is a framework for Web Testing and Automation.", tags: ["testing"], age: 1 },
  { address: "https://www.youtube.com/watch?v=8aGhZQkoFbQ", title: "What the heck is the event loop anyway? | JSConf EU", tags: ["talks", "web"], collections: ["Later"], age: 44 },
  { address: "https://levainnotes.com/chocolate-chip-cookies/", title: "Chocolate chip cookies", tags: ["baking", "recipe"], collections: ["Recipes"], starred: true, notes: "Rest the dough 24 hours. Worth it.", age: 90 },
  { address: "https://weeknightpot.com/easy-pancakes/", title: "Easy pancakes", tags: ["breakfast", "recipe"], collections: ["Recipes"], age: 52 },
  { address: "https://weeknightpot.com/black-bean-chili/", title: "Black bean chili", tags: ["dinner", "recipe"], collections: ["Recipes"], text: CHILI, age: 9 },
  { address: "https://en.wikipedia.org/wiki/Fushimi_Inari-taisha", title: "Fushimi Inari-taisha - Wikipedia", tags: ["kyoto"], collections: ["Japan"], age: 26 },
  { address: "https://en.wikipedia.org/wiki/Shinkansen", title: "Shinkansen - Wikipedia", tags: ["trains"], collections: ["Japan"], age: 27 },
  { address: "https://www.japan-guide.com/e/e2361.html", title: "Japan Rail Pass", tags: ["trains"], collections: ["Japan"], notes: "Compare against single tickets for Tokyo–Kyoto–Osaka.", age: 25 },
  { address: "https://www.rei.com/learn/expert-advice/backpacking-checklist.html", title: "Backpacking Checklist | REI Expert Advice", tags: ["gear"], collections: ["Travel"], age: 120 },
  { address: "https://store.steampowered.com/app/413150/Stardew_Valley/", title: "Stardew Valley on Steam", tags: ["games"], age: 14 },
  { address: "https://www.rust-lang.org/learn", title: "Learn Rust - Rust Programming Language", tags: ["rust"], collections: ["Reference"], age: 38 },
  { address: "https://doc.rust-lang.org/book/", title: "The Rust Programming Language", tags: ["books", "rust"], collections: ["Later"], age: 37 },
  { address: "https://www.postgresql.org/docs/current/textsearch.html", title: "PostgreSQL: Documentation: Full Text Search", tags: ["databases", "search"], collections: ["Docs"], age: 45 },
  { address: "https://jvns.ca/", title: "Julia Evans", tags: ["blogs"], age: 70 },
  { address: "https://lobste.rs/", title: "Lobsters", tags: ["news"], age: 200, archived: true },
  { address: "https://framedcode.com/blog/how-our-editor-keeps-everyone-in-sync/", title: "How our editor keeps everyone in sync", tags: ["architecture", "local-first"], collections: ["Work"], starred: true, text: SYNC, age: 31 },
  { address: "https://automerge.org/", title: "Automerge", tags: ["local-first"], collections: ["Work"], age: 30 },
  { address: "https://www.sqlite.org/whentouse.html", title: "Appropriate Uses For SQLite", tags: ["databases"], collections: ["Work"], age: 47, archived: true },
  { address: "https://web.dev/articles/storage-for-the-web", title: "Storage for the web | web.dev", tags: ["web"], collections: ["Work"], age: 19 },
];

export const ARTICLE = {
  address: "https://handmadesoftware.net/notes/software-for-four-people/",
  tags: ["essays", "software"],
  html: `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Software for four people</title></head>
  <body style="margin:0;background:#fbf8f1;color:#222;font-family:Georgia,serif">
    <header style="height:64px;border-bottom:1px solid #e3dccb"></header>
    <article style="max-width:640px;margin:56px auto">
      <h1 style="font-size:44px;line-height:1.15;margin:0 0 28px">Software for four people</h1>
${SMALL_SOFTWARE.split("\n")
  .map((paragraph) => `      <p style="font-size:20px;line-height:1.6">${paragraph}</p>`)
  .join("\n")}
    </article>
  </body>
</html>`,
};
