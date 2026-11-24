import { getCollection } from "astro:content";
import type { APIRoute, GetStaticPaths } from "astro";
import { markdownResponse } from "../../../agent-content";
import { ZH_DOCS_PAGES } from "../../../docs-zh";

export const getStaticPaths = (async () =>
  (await getCollection("docsZh"))
    .filter((entry) => entry.id !== ZH_DOCS_PAGES[0]?.slug)
    .map((entry) => ({
      params: { slug: entry.id },
      props: { body: entry.body ?? "" },
    }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ body: string }> = ({ props, request }) =>
  markdownResponse(props.body, request.method, 200, "zh-CN");
