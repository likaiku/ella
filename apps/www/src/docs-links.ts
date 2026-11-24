import { DOCS_SLUGS, docsPath } from "./docs";
import { isDocsTranslated, zhDocsPath } from "./docs-zh";

const REPO = new URL("https://repo.invalid/");
const MARKDOWN_LINK = /(\[([^\]]*)\]\(\s*)([^)\s]+)(\))/g;

const SITE_LINK = /^https?:\/\/(?:www\.)?ella\.com(?=\/|$)/i;
const APP_LINK = /^https?:\/\/app\.ella\.com(?=\/|$)/i;
const GITHUB_DOC =
  /^https?:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[^/]+\/docs\/([\w/-]+)\.md(#.*)?$/i;
const ZH_DOC_PATH = /^\/docs\/zh-CN\/([\w/-]+)\.md$/;

/** A page the site can always open, so a link we cannot map never leaves the site. */
function docsFallback(zh: boolean): string {
  return zh ? zhDocsPath(DOCS_SLUGS[0]!) : docsPath(DOCS_SLUGS[0]!);
}

/**
 * Keeps every doc link on this site: a published doc becomes its page, an absolute address
 * that names one of our hosts becomes its path, and anything else falls back to the docs index.
 *
 * `zh` rewrites the Chinese copy in `docs/zh-CN/`: a sibling translation opens in Chinese, an
 * `../` link to the English source stays English, and a page without a translation opens English.
 */
export function rewriteDocsLinks(markdown: string, slug: string, zh = false): string {
  const source = new URL(`docs/${zh ? `zh-CN/${slug}` : slug}.md`, REPO);
  return markdown.replace(
    MARKDOWN_LINK,
    (match, open: string, _label: string, href: string, close: string) => {
      if (/^(?:#|mailto:|\/)/i.test(href)) return match;
      const absolute = internalAbsolute(href, zh);
      if (absolute) return `${open}${absolute}${close}`;
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) {
        // A loopback address is an instruction for the reader's own machine, so keep it as
        // code text: a plain URL would be linkified, and a link would leave this site.
        if (/^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost)(?=[:/]|$)/i.test(href)) {
          return `\`${href}\``;
        }
        return `${open}${docsFallback(zh)}${close}`;
      }
      const target = new URL(href, source);
      if (target.origin !== REPO.origin) return match;
      return `${open}${repoPath(target.pathname, target.hash, zh)}${close}`;
    },
  );
}

/** Resolves a link written as an absolute URL that names our own site or repository. */
function internalAbsolute(href: string, zh: boolean): string | undefined {
  if (APP_LINK.test(href)) return "/";
  if (SITE_LINK.test(href)) {
    const { pathname, hash } = new URL(href);
    return `${pathname}${hash}`;
  }
  const githubDoc = GITHUB_DOC.exec(href);
  if (githubDoc) return docLink(githubDoc[1]!, githubDoc[2] ?? "", zh);
  if (/^https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/]+/i.test(href)) return docsFallback(zh);
  return undefined;
}

/** A path inside the repository: a doc page when it is published, else the docs index. */
function repoPath(pathname: string, hash: string, zh: boolean): string {
  const zhDoc = ZH_DOC_PATH.exec(pathname)?.[1];
  if (zhDoc) return docLink(zhDoc, hash, zh);
  const doc = /^\/docs\/([\w/-]+)\.md$/.exec(pathname)?.[1];
  return doc && DOCS_SLUGS.includes(doc) ? `${docsPath(doc)}${hash}` : docsFallback(zh);
}

/** A link to a doc: Chinese readers get the translation when there is one, else the English page. */
function docLink(doc: string, hash: string, zh: boolean): string {
  if (zh && isDocsTranslated(doc)) return `${zhDocsPath(doc)}${hash}`;
  return DOCS_SLUGS.includes(doc) ? `${docsPath(doc)}${hash}` : docsFallback(zh);
}
