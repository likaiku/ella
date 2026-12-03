import { cancelResponseBody, parseRetryAfter } from "@ella/core";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const DEFAULT_RETRY_AFTER_MS = 30_000;

export class McpHttpRateLimitError extends StreamableHTTPError {
  constructor(readonly retryAt: number) {
    super(429, "The MCP server returned a rate limit. Try again later.");
  }
}

/** An upstream wait applies to every session of this connection in the current process. */
export class McpHttpRateLimits {
  private readonly blockedUntil = new Map<string, number>();

  wrap(fetch: typeof globalThis.fetch, origin: string, key: string): typeof globalThis.fetch {
    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== origin) return fetch(input, init);

      const blockedUntil = this.blockedUntil.get(key);
      if (blockedUntil !== undefined) {
        if (blockedUntil > Date.now()) throw new McpHttpRateLimitError(blockedUntil);
        this.blockedUntil.delete(key);
      }

      const response = await fetch(input, init);
      if (response.status !== 429) return response;

      // Keep the server's wait before the SDK drops the header and reads the error body.
      const now = Date.now();
      const delay =
        parseRetryAfter(response.headers.get("Retry-After"), now) ?? DEFAULT_RETRY_AFTER_MS;
      for (const [id, until] of this.blockedUntil) {
        if (until <= now) this.blockedUntil.delete(id);
      }
      const retryAt = Math.max(now + delay, this.blockedUntil.get(key) ?? now);
      this.blockedUntil.set(key, retryAt);
      cancelResponseBody(response);
      throw new McpHttpRateLimitError(retryAt);
    };
  }
}
