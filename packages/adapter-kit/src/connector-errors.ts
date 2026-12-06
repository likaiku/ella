import type { IntegrationError } from "@ella/contracts";
import { CONNECTOR_AUTH_UNAVAILABLE } from "@ella/contracts";

export const CONNECTOR_ERROR_CODES = [
  "AUTH_EXPIRED",
  "AUTH_REVOKED",
  "PERMISSION_DENIED",
  "RATE_LIMITED",
  "RESOURCE_NOT_FOUND",
  "VALIDATION_FAILED",
  "CONFLICT",
  "UPSTREAM_UNAVAILABLE",
  "TIMEOUT",
  "UNKNOWN_OUTCOME",
  "INTERNAL",
  "UNKNOWN",
] as const;

export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];

export interface ConnectorFailure extends IntegrationError {
  code: ConnectorErrorCode;
  status?: number;
  retryAfterMs?: number;
  externalRequestId?: string;
}

/** The connector cannot start a sign-in for this app until the app's own auth is set up there. */
export class ConnectorAuthUnavailableError extends Error {
  readonly code = CONNECTOR_AUTH_UNAVAILABLE;
  constructor(options?: { cause?: unknown }) {
    super("This app needs its own sign-in setup to connect.", options);
    this.name = "ConnectorAuthUnavailableError";
  }
}
