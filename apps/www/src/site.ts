export const SITE_NAME = "Ella";

const DEFAULT_SITE_URL = "https://ella.example.com";
const configuredSiteUrl =
  (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env?.PUBLIC_SITE_URL?.trim() ||
  (import.meta.env as Record<string, string | undefined>).PUBLIC_SITE_URL?.trim();

/** Absolute base for canonical, hreflang, sitemap and share URLs; `PUBLIC_SITE_URL` sets it at build time. */
export const SITE_URL = (configuredSiteUrl || DEFAULT_SITE_URL).replace(/\/+$/, "");

export const SITE_DESCRIPTION =
  "Ella is an open source Grok Bot alternative for persistent AI teammates that do real work. Your keys, your model, your machine.";

/** Visible destinations stay relative so the site works on any host or IP. */
export const APP_URL = "/";
export const PLUGIN_SUBMISSIONS_URL = "/api/v1/plugin-submissions";
export const INTEGRATION_CLAIMS_URL = "/api/v1/integration-claims";
export const GITHUB_URL = "/docs/";
export const IOS_APP_URL = "/docs/";
export const ANDROID_APP_URL = "/docs/";
export const DOCS_URL = "/docs/";
export const SELF_HOST_SECRETS_URL = "/docs/self-host-secrets/";
export const SELF_HOST_RESTRICTED_URL = "/docs/self-host-restricted-network/";
export const SETUP_PROMPT_URL = `${SITE_URL}/docs/`;
export const SELF_HOST_GUIDE_PATH = "/self-hosted-ai-agent/";
export const PLUGIN_SUBMIT_PATH = "/plugins/submit/";
export const OPENCLAW_ALTERNATIVE_PATH = "/openclaw-alternative/";
export const AFFILIATE_PROGRAM_URL = "/";
export const CHANGELOG_URL = "/docs/";
export const LATEST_RELEASE_URL = "/docs/";
export const INBOX_ZERO_URL = "/";
export const X_URL = "/";
export const DISCORD_URL = "/";

/** Build-time data sources, never rendered as links. */
export const CATALOG_URL =
  "https://ella-public.fsn1.your-objectstorage.com/integrations/catalog.json";
export const GITHUB_API_REPO = "https://api.github.com/repos/likaiku/ella";
