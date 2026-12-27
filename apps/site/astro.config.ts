import { defineConfig } from "astro/config";
import { SITE_URL } from "./src/config.ts";

export default defineConfig({
  site: SITE_URL,
  trailingSlash: "ignore",
  build: { format: "directory" },
  devToolbar: { enabled: false },
});
