import type { ConnectorFailure } from "@ella/adapter-kit";
import { cancelResponseBody, parseRetryAfter } from "@ella/core";
import { McpCircuitOpenError } from "../mcp/mcp-circuit-breaker.js";
import { MCP_REQUEST_QUOTA_EXHAUSTED, McpHttpRateLimitError } from "../mcp/mcp-http-rate-limit.js";
import { RemoteRequestSentError } from "../mcp/remote-mcp.js";
import { ConnectorConnectionBusyError } from "./connector-concurrency.js";
import { readBoundedText } from "./connector-http.js";

const expired = {
  code: "AUTH_EXPIRED",
  message: "The connection needs to sign in again.",
  retryable: false,
} as const;
const missing = {
  code: "RESOURCE_NOT_FOUND",
  message: "The service could not find the resource.",
  retryable: false,
} as const;
const invalid = {
  code: "VALIDATION_FAILED",
  message: "The service rejected the request parameters.",
  retryable: false,
} as const;
const unavailable = {
  code: "UPSTREAM_UNAVAILABLE",
  message: "The service is currently unavailable.",
  retryable: true,
} as const;
const timeout = {
  code: "TIMEOUT",
  message: "The service did not answer in time.",
  retryable: true,
} as const;
export const UNKNOWN_CONNECTOR_OUTCOME = {
  code: "UNKNOWN_OUTCOME",
  message: "The service may have applied the change. Verify the outcome before trying again.",
  retryable: false,
} as const;
const unknown = {
  code: "UNKNOWN",
  message: "The integration request failed.",
  retryable: false,
} as const;

const byStatus: Readonly<Partial<Record<number, ConnectorFailure>>> = {
  400: invalid,
  401: expired,
  403: { code: "PERMISSION_DENIED", message: "The service denied the request.", retryable: false },
  404: missing,
  405: invalid,
  408: timeout,
  409: {
    code: "CONFLICT",
    message: "The request conflicts with the current service state.",
    retryable: false,
  },
  410: missing,
  413: invalid,
  415: invalid,
  422: invalid,
  429: { code: "RATE_LIMITED", message: "The service is rate limiting requests.", retryable: true },
  504: timeout,
};

export function connectorFailureFromStatus(
  status: number,
  headers?: Headers,
  canWrite = false,
): ConnectorFailure {
  const failure =
    canWrite && (status === 408 || status >= 500)
      ? UNKNOWN_CONNECTOR_OUTCOME
      : (byStatus[status] ?? (status >= 500 ? unavailable : unknown));
  const retryAfterMs = failure.retryable ? parseRetryAfter(headers?.get("Retry-After")) : undefined;
  return { ...failure, status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
}

export function connectorFailureFromError(error: unknown, canWrite: boolean): ConnectorFailure {
  if (error instanceof McpCircuitOpenError) {
    return {
      ...connectorFailureFromStatus(503),
      message: error.message,
      retryAfterMs: Math.max(error.retryAt - Date.now(), 0),
    };
  }
  if (error instanceof ConnectorConnectionBusyError) {
    return { ...connectorFailureFromStatus(429), message: error.message };
  }
  if (error instanceof McpHttpRateLimitError) {
    return {
      ...connectorFailureFromStatus(429),
      ...(error.source === "quota" ? { message: MCP_REQUEST_QUOTA_EXHAUSTED } : {}),
      retryAfterMs: Math.max(error.retryAt - Date.now(), 0),
    };
  }
  if (error instanceof RemoteRequestSentError) {
    if (canWrite) return UNKNOWN_CONNECTOR_OUTCOME;
    return error.cause instanceof Error && error.cause.name === "TimeoutError"
      ? timeout
      : unavailable;
  }
  return error instanceof Error && error.name === "TimeoutError" ? timeout : unknown;
}

export class ConnectorRequestError extends Error {
  constructor(readonly failure: ConnectorFailure) {
    super(
      failure.status === undefined ? failure.message : `HTTP ${failure.status}: ${failure.message}`,
    );
    this.name = "ConnectorRequestError";
  }
}

/** Reject HTTP failures before the body can be included in a tool result. */
export async function requireConnectorResponse(
  request: Promise<Response>,
  signal: AbortSignal,
  canWrite: boolean,
  onRateLimit?: (retryAfterMs: number | undefined) => Promise<number>,
): Promise<Response> {
  const response = await request.catch((error: unknown) => {
    signal.throwIfAborted();
    const failure = connectorFailureFromError(error, canWrite);
    if (failure.code === "UNKNOWN") throw error;
    throw new ConnectorRequestError(failure);
  });
  if (response.ok) return response;
  cancelResponseBody(response);
  const failure = connectorFailureFromStatus(response.status, response.headers, canWrite);
  if (response.status === 429 && onRateLimit) {
    throw new ConnectorRequestError({
      ...failure,
      retryAfterMs: await onRateLimit(failure.retryAfterMs),
    });
  }
  throw new ConnectorRequestError(failure);
}

/** A successful HTTP status can arrive before the transport fails to deliver the body. */
export async function readConnectorResponse(
  response: Response,
  maximumBytes: number,
  signal: AbortSignal,
  canWrite: boolean,
): Promise<{ text: string; truncated: boolean }> {
  try {
    return await readBoundedText(response, maximumBytes);
  } catch (error) {
    signal.throwIfAborted();
    if (canWrite) throw new ConnectorRequestError(UNKNOWN_CONNECTOR_OUTCOME);
    throw new ConnectorRequestError(
      error instanceof Error && error.name === "TimeoutError" ? timeout : unavailable,
    );
  }
}
