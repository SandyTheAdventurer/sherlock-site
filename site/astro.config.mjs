// @ts-check
import { defineConfig } from "astro/config";

// GitHub Pages: SITE_URL=https://<user>.github.io  BASE_PATH=/<repo>/  (set in .github/workflows/pages.yml).
// A custom domain or a user site: BASE_PATH=/
export default defineConfig({
  site: process.env.SITE_URL || "https://sandytheadventurer.github.io",
  base: process.env.BASE_PATH || "/sherlock-site/",
  trailingSlash: "always",
  build: { format: "directory" },
  markdown: { shikiConfig: { theme: "github-dark-dimmed" } },
});
