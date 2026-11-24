import { defineCollection } from "astro:content";
import { readFile } from "node:fs/promises";
import { z } from "astro/zod";
import type { collections as marketingCollections } from "marketing-content";
import { DOCS_SLUGS } from "./docs";
import { rewriteDocsLinks } from "./docs-links";
import { ZH_TRANSLATED_SLUGS } from "./docs-zh";

const marketing = import.meta.glob<{ collections: typeof marketingCollections }>(
  "./marketing/content.ts",
  { eager: true },
);

const LOCALE_WORDS = new Set([
  "English",
  "简体中文",
  "繁體中文",
  "日本語",
  "한국어",
  "Deutsch",
  "Español",
  "Français",
  "Italiano",
  "Português",
  "Nederlands",
  "Polski",
  "Русский",
  "Türkçe",
  "العربية",
  "हिन्दी",
]);

/** The `English | 简体中文` line at the top of a translated doc, not a lead paragraph. */
function isLocaleSwitcher(block: string): boolean {
  if (!block.includes("|")) return false;
  const parts = block
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 1 && parts.every((part) => LOCALE_WORDS.has(part));
}

/** The paragraph right under a doc's H1, as plain text, for its meta description. */
function leadParagraph(markdown: string): string | undefined {
  const blocks = markdown.split(/\n\s*\n/).map((block) => block.trim());
  const heading = blocks.findIndex((block) => block.startsWith("# "));
  if (heading < 0) return undefined;
  const lead = blocks.slice(heading + 1).find((block) => {
    if (!block || isLocaleSwitcher(block) || /^[#>!<|`*\-\d]/.test(block)) return false;
    return true;
  });
  if (!lead) return undefined;
  return lead
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ");
}

const docs = defineCollection({
  schema: z.object({ description: z.string().optional() }),
  loader: {
    name: "repo-docs",
    async load({ store, renderMarkdown, watcher }) {
      store.clear();
      for (const slug of DOCS_SLUGS) {
        const url = new URL(`../../../docs/${slug}.md`, import.meta.url);
        const body = rewriteDocsLinks(await readFile(url, "utf8"), slug);
        store.set({
          id: slug,
          data: { description: leadParagraph(body) },
          body,
          rendered: await renderMarkdown(body),
        });
        watcher?.add(url.pathname);
      }
    },
  },
});

const docsZh = defineCollection({
  schema: z.object({ description: z.string().optional() }),
  loader: {
    name: "repo-docs-zh",
    async load({ store, renderMarkdown, watcher }) {
      store.clear();
      for (const slug of ZH_TRANSLATED_SLUGS) {
        const url = new URL(`../../../docs/zh-CN/${slug}.md`, import.meta.url);
        const body = rewriteDocsLinks(await readFile(url, "utf8"), slug, true);
        store.set({
          id: slug,
          data: { description: leadParagraph(body) },
          body,
          rendered: await renderMarkdown(body),
        });
        watcher?.add(url.pathname);
      }
    },
  },
});

export const collections = {
  docs,
  docsZh,
  ...marketing["./marketing/content.ts"]?.collections,
};
