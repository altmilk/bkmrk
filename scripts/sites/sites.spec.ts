// Checks every page of the built bkmrk.app and bkmrk.dev: no request leaves the
// site's own server, no cookies, every image loads, no axe violations, and no broken links.
import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DOCS_URL, SITE_URL } from "../../apps/site/src/config.ts";
import { resolveFile, serve, type Served } from "./serve.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");

interface Site {
  name: string;
  url: string;
  dist: string;
}

const SITES: Site[] = [
  { name: "bkmrk.app", url: SITE_URL, dist: path.join(ROOT, "apps/site/dist") },
  { name: "bkmrk.dev", url: DOCS_URL, dist: path.join(ROOT, "apps/docs/dist") },
];

function pages(site: Site): string[] {
  if (!existsSync(site.dist)) throw new Error(`${path.relative(ROOT, site.dist)} is missing; run pnpm build:sites first`);
  return readdirSync(site.dist, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".html"))
    .map((file) => `/${file.split(path.sep).join("/")}`.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, ""))
    .sort();
}

const test = base.extend<object, { servers: Map<string, Served> }>({
  servers: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const servers = new Map<string, Served>();
      for (const site of SITES) servers.set(site.name, await serve(site.dist));
      await use(servers);
      for (const served of servers.values()) await served.close();
    },
    { scope: "worker" },
  ],
});

for (const site of SITES) {
  test(`${site.name} tells Cloudflare to add nothing to its pages`, () => {
    expect(readFileSync(path.join(site.dist, "_headers"), "utf8")).toMatch(/^\/\*\n {2}Cache-Control: .*\bno-transform\n$/m);
  });
}

function foreignRequests(page: Page, origin: string): string[] {
  const foreign: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(`${origin}/`) && !/^(data|blob):/.test(url)) foreign.push(url);
  });
  return foreign;
}

async function loadEverything(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (const image of document.images) image.loading = "eager";
    window.scrollTo(0, document.body.scrollHeight);
    await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
    window.scrollTo(0, 0);
  });
  await page.waitForLoadState("networkidle");
}

async function expectAccessible(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const violations = results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  expect(violations, label).toEqual([]);
}

for (const site of SITES) {
  test.describe(site.name, () => {
    for (const pathname of pages(site)) {
      test(`${pathname} loads only its own files, sets no cookie, and passes axe`, async ({ browser, servers }) => {
        const { origin } = servers.get(site.name) as Served;
        for (const colorScheme of ["light", "dark"] as const) {
          const context = await browser.newContext({ colorScheme, reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
          const page = await context.newPage();
          const foreign = foreignRequests(page, origin);
          await page.goto(`${origin}${pathname}`);
          await loadEverything(page);
          const broken = await page.evaluate(() => [...document.images].filter((image) => !image.complete || image.naturalWidth === 0).map((image) => image.currentSrc || image.src));
          expect(broken, "images that didn't load").toEqual([]);
          await expectAccessible(page, `${colorScheme}, 1440 wide`);
          await page.setViewportSize({ width: 390, height: 844 });
          await expectAccessible(page, `${colorScheme}, 390 wide`);
          expect(foreign, "requests to other servers").toEqual([]);
          expect(await page.evaluate(() => document.cookie)).toBe("");
          expect(await context.cookies()).toEqual([]);
          await context.close();
        }
      });
    }
  });
}

test("the landing page loads every image as a reader scrolls through it", async ({ browser, servers }) => {
  const { origin } = servers.get("bkmrk.app") as Served;
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      const label = `${colorScheme}, ${width} wide`;
      const context = await browser.newContext({ colorScheme, viewport: { width, height: 900 } });
      const page = await context.newPage();
      const failed: string[] = [];
      page.on("requestfailed", (request) => {
        if (request.resourceType() === "image") failed.push(`${request.url()}: ${request.failure()?.errorText}`);
      });
      page.on("response", (response) => {
        if (response.request().resourceType() === "image" && response.status() >= 400) failed.push(`${response.url()}: ${response.status()}`);
      });
      await page.goto(`${origin}/`);
      await page.evaluate(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight / 2) {
          window.scrollTo(0, y);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      });
      await expect.poll(() => page.evaluate(() => [...document.images].filter((image) => !image.complete).map((image) => image.currentSrc || image.src)), { message: `images still loading, ${label}` }).toEqual([]);
      expect(failed, `image requests that failed, ${label}`).toEqual([]);
      const empty = await page.evaluate(() => [...document.images].filter((image) => image.naturalWidth === 0).map((image) => image.currentSrc || image.src));
      expect(empty, `images without pixels, ${label}`).toEqual([]);
      await context.close();
    }
  }
});

test("the docs' search finds pages and loads only the site's own files", async ({ page, servers }) => {
  const { origin } = servers.get("bkmrk.dev") as Served;
  const foreign = foreignRequests(page, origin);
  await page.goto(`${origin}/`);
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("sandbox");
  await expect(page.locator(".pagefind-ui__result-link").first()).toBeVisible();
  expect(foreign, "requests to other servers").toEqual([]);
});

const decode = (value: string) =>
  value.replace(/&(amp|quot|#39|#x27|lt|gt);/g, (_, name: string) => ({ amp: "&", quot: '"', "#39": "'", "#x27": "'", lt: "<", gt: ">" })[name] as string);

const ids = (html: string) => new Set([...html.matchAll(/\sid="([^"]*)"/g)].map((match) => decode(match[1] as string)));

interface Reference {
  page: string;
  url: URL;
  loads: boolean;
}

function references(html: string, base: URL): Reference[] {
  const found: Reference[] = [];
  const add = (value: string, loads: boolean) => {
    const decoded = decode(value).trim();
    if (decoded === "" || /^(mailto|data|blob|javascript):/.test(decoded)) return;
    found.push({ page: base.pathname, url: new URL(decoded, base), loads });
  };
  for (const match of html.matchAll(/<(a|link|script|img|source|iframe|meta)\b([^>]*)>/g)) {
    const [, tag, attributes = ""] = match;
    const attribute = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];
    const href = attribute("href");
    if (tag === "a" && href !== undefined) add(href, false);
    if (tag === "link" && href !== undefined) add(href, !/\srel="(canonical|alternate|sitemap)"/.test(attributes));
    const src = attribute("src");
    if (src !== undefined) add(src, true);
    const srcset = attribute("srcset");
    if (srcset !== undefined) for (const candidate of srcset.split(",")) add(candidate.trim().split(/\s+/)[0] ?? "", true);
    const content = attribute("content");
    if (tag === "meta" && content !== undefined && /^https?:\/\//.test(content) && /\s(property|name)="(og|twitter):(image|url)"/.test(attributes)) add(content, true);
  }
  return found;
}

test("every link to either site reaches a page, and every fragment an element", async () => {
  const problems: string[] = [];
  const foreignLoads: string[] = [];
  const idsOf = new Map<string, Set<string>>();
  const siteOf = (url: URL) => SITES.find((site) => new URL(site.url).origin === url.origin);
  for (const site of SITES) {
    for (const file of readdirSync(site.dist, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".html"))) {
      const html = readFileSync(path.join(site.dist, file), "utf8");
      const pathname = `/${file.split(path.sep).join("/")}`.replace(/(^|\/)index\.html$/, "$1");
      for (const reference of references(html, new URL(pathname, site.url))) {
        const target = siteOf(reference.url);
        const where = `${site.name}${reference.page} → ${reference.url.href}`;
        if (target === undefined) {
          if (reference.loads) foreignLoads.push(where);
          // Markdown turns text that starts with "www." into an http link.
          if (reference.url.protocol !== "https:") problems.push(`${where}: not an https link`);
          continue;
        }
        const resolved = await resolveFile(target.dist, reference.url.pathname);
        if (resolved === undefined) {
          problems.push(`${where}: no such file`);
          continue;
        }
        const fragment = decodeURIComponent(reference.url.hash.slice(1));
        if (fragment === "" || !resolved.endsWith(".html")) continue;
        let known = idsOf.get(resolved);
        if (known === undefined) idsOf.set(resolved, (known = ids(readFileSync(resolved, "utf8"))));
        if (!known.has(fragment)) problems.push(`${where}: no element with id "${fragment}"`);
      }
    }
  }
  expect(foreignLoads, "files loaded from other servers").toEqual([]);
  expect(problems).toEqual([]);
});
