import { cancelResponseBody, parseRetryAfter } from "@ella/core";
import type { mcpHttpRateLimitStore } from "@ella/db";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { DEFAULT_CONNECTOR_RETRY_AFTER_MS } from "../integrations/connector-http.js";

export const MCP_REQUEST_QUOTA_EXHAUSTED = "Connector request quota exhausted before sending.";

export class McpHttpRateLimitError extends StreamableHTTPError {
  constructor(
    readonly retryAt: number,
    readonly source: "upstream" | "quota" | "cooldown" = "upstream",
  ) {
    super(
      429,
      source === "quota"
        ? MCP_REQUEST_QUOTA_EXHAUSTED
        : "The MCP server returned a rate limit. Try again later.",
    );
  }
}

/** All sessions of a connection honor its upstream wait. */
export class McpHttpRateLimits {
  private readonly blockedUntil = new Map<string, number>();

  constructor(private readonly store?: ReturnType<typeof mcpHttpRateLimitStore>) {}

  wrap(
    fetch: typeof globalThis.fetch,
    origin: string,
    connection: { id: string; revision: number },
  ): typeof globalThis.fetch {
    const key = `${connection.id}:${connection.revision}`;
    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== origin) return fetch(input, init);

      const blockedUntil = this.store
        ? await this.store.get(connection)
        : this.blockedUntil.get(key);
      if (blockedUntil !== undefined && blockedUntil > Date.now()) {
        throw new McpHttpRateLimitError(blockedUntil, "cooldown");
      }
      this.blockedUntil.delete(key);

      const response = await fetch(input, init);
      if (response.status !== 429) return response;

      // Keep the server's wait before the SDK drops the header and reads the error body.
      const now = Date.now();
      const delay =
        parseRetryAfter(response.headers.get("Retry-After"), now) ??
        DEFAULT_CONNECTOR_RETRY_AFTER_MS;
      cancelResponseBody(response);
      const retryAt = this.store
        ? await this.store.extend(connection, now + delay)
        : this.extendLocal(key, now, now + delay);
      throw new McpHttpRateLimitError(retryAt);
    };
  }

  private extendLocal(key: string, now: number, proposed: number): number {
    for (const [id, until] of this.blockedUntil) {
      if (until <= now) this.blockedUntil.delete(id);
    }
    const retryAt = Math.max(proposed, this.blockedUntil.get(key) ?? now);
    this.blockedUntil.set(key, retryAt);
    return retryAt;
  }
}
