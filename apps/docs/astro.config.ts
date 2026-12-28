import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { BRANCH, DOCS_URL, REPOSITORY, SITE_URL } from "../site/src/config.ts";
import { DOCS_TITLE, GENERATED, slug } from "./scripts/pages.ts";

const generated = (file: string): string => {
  const page = GENERATED.find((candidate) => candidate.file === file);
  if (page === undefined) throw new Error(`scripts/pages.ts has no page ${file}`);
  return slug(page);
};

export default defineConfig({
  site: DOCS_URL,
  trailingSlash: "ignore",
  devToolbar: { enabled: false },
  integrations: [
    starlight({
      title: DOCS_TITLE,
      description: "Documentation for bkmrk, the local-first bookmark manager with rules you write.",
      logo: { src: "./src/assets/icon.svg", alt: "bkmrk" },
      favicon: "/favicon.svg",
      head: [
        { tag: "link", attrs: { rel: "icon", href: "/favicon.png", type: "image/png", sizes: "32x32" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
      ],
      customCss: ["./src/styles/docs.css"],
      ...(REPOSITORY !== undefined && { editLink: { baseUrl: `${REPOSITORY}/edit/${BRANCH}/apps/docs/` } }),
      lastUpdated: false,
      credits: false,
      disable404Route: true,
      expressiveCode: { defaultProps: { wrap: true } },
      sidebar: [
        { slug: "getting-started" },
        { slug: "saving" },
        { slug: "details" },
        { slug: "posts" },
        { slug: "copy-as-markdown" },
        { slug: "keyboard-shortcuts" },
        {
          label: "Search",
          items: [{ slug: generated("search.md") }, { slug: generated("saved-searches.md") }],
        },
        {
          label: "Rules",
          items: [
            { slug: "rules/introduction" },
            { slug: generated("rules/reference.md") },
            { slug: generated("rules/triggers.md") },
            { slug: "rules/network" },
            { slug: "rules/safeguards" },
            { slug: "rules/files" },
            { slug: generated("rules/limits.md") },
            { slug: "rules/gallery" },
            { slug: generated("rules/recipes.md") },
            { slug: generated("rules/examples.md") },
          ],
        },
        { slug: "import-export" },
        { slug: "backups" },
        { slug: "link-health" },
        { slug: "privacy" },
        { slug: "permissions" },
        { slug: "how-it-works" },
        { slug: "changelog" },
        { slug: generated("building.md") },
        { label: "bkmrk.app", link: SITE_URL },
        ...(REPOSITORY !== undefined ? [{ label: "Source", link: REPOSITORY }] : []),
      ],
    }),
  ],
});
