import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";

// One markdown file per results.md section, written by sync/sync.py.
export const collections = {
  cases: defineCollection({ loader: glob({ pattern: "*.md", base: "./src/content/cases" }) }),
};
