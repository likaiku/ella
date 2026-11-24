import react from "@astrojs/react";
import { satteri } from "@astrojs/markdown-satteri";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { buildChecks } from "./src/build-checks.ts";
import { docsCallouts } from "./src/docs-callouts.ts";
import { LOCALE_HREFLANG, LOCALES } from "./src/i18n/locales.ts";
import { marketing } from "./src/marketing-site.ts";
import { SITE_URL } from "./src/site.ts";
import { sitemapEntry } from "./src/sitemap.ts";
import { resolveWwwPort } from "./www-port.mjs";

const wwwPort = resolveWwwPort();
const isDev = process.argv.includes("dev");

export default defineConfig({
  site: SITE_URL,
  output: "static",
  i18n: {
    defaultLocale: "zh",
    locales: [...LOCALES],
    // The site defines every locale route itself. Automatic routing rejects a default-locale
    // prefix in dev, which would hide `/zh/docs/`; production keeps Astro's post-processing.
    routing: isDev ? "manual" : { prefixDefaultLocale: false },
  },
  redirects: {
    "/zh": "/",
  },
  integrations: [
    ...(marketing.integration ? [marketing.integration] : []),
    buildChecks(),
    react(),
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        return !pathname.endsWith(".xml") && marketing.isIndexedPath(pathname);
      },
      serialize: sitemapEntry,
      i18n: {
        defaultLocale: "zh",
        locales: LOCALE_HREFLANG,
      },
    }),
  ],
  markdown: {
    processor: satteri({ hastPlugins: [docsCallouts] }),
  },
  vite: {
    plugins: [tailwindcss()],
  },
  server: {
    host: "127.0.0.1",
    port: wwwPort,
    strictPort: true,
  },
  preview: {
    host: "0.0.0.0",
    port: wwwPort,
  },
});
