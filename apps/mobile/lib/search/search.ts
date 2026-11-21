import type { SearchHit } from "@ella/contracts";
import { SEARCH_QUERY_MAX_LENGTH } from "@ella/contracts";
import { sliceWellFormed } from "@ella/core";
import { rpc } from "../api/api";

export async function querySpaceSearch(q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const trimmed = q.trim();
  if (!trimmed) return [];
  const query = sliceWellFormed(trimmed, SEARCH_QUERY_MAX_LENGTH);
  const result = await rpc("search/query", { q: query }, { signal });
  return result.hits;
}
