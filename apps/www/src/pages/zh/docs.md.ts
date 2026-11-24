import { getEntry } from "astro:content";
import type { APIRoute } from "astro";
import { markdownResponse } from "../../agent-content";
import { ZH_DOCS_PAGES } from "../../docs-zh";

export const GET: APIRoute = async ({ request }) =>
  markdownResponse(
    (await getEntry("docsZh", ZH_DOCS_PAGES[0]!.slug))?.body ?? "",
    request.method,
    200,
    "zh-CN",
  );
