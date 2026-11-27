import { AsyncLocalStorage } from "node:async_hooks";
import { buildTrustedOrigins } from "@ella/auth";
import type { Actor } from "@ella/contracts";
import type { ResolvedWorkspace } from "@ella/db";
import { databaseOutage, IsolationError } from "@ella/db";
import { getLogger } from "@ella/logging";
import type { AppEnv } from "../env.js";
import {
  DATABASE_RETRY_AFTER_SECONDS,
  failedOnDatabaseOutage,
  requestHitDatabaseOutage,
} from "../rpc-errors.js";

/**
 * Native clients always send the app scheme, including in Expo Go, so no
 * exp:// origin is trusted: it would accept any Expo host as a redirect target.
 * The loopback entries are the Expo web dev server.
 */
export const MOBILE_AUTH_ORIGINS = [
  "ella://",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
  "http://localhost:19006",
  "http://127.0.0.1:19006",
];

export function isTrustedOrigin(
  origin: string,
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl"> & { extraAuthOrigins?: string[] },
) {
  if (!origin) return true;
  if (origin.startsWith("ella://")) return true;
  return new Set(trustedRequestOrigins(env)).has(origin);
}

export function trustedRequestOrigins(
  env: Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl"> & { extraAuthOrigins?: string[] },
) {
  return buildTrustedOrigins({
    origins: [env.webOrigin, env.apiUrl, env.authUrl, ...MOBILE_AUTH_ORIGINS],
    // Exactly as configured, like Better Auth's extraOrigins: no loopback twins.
    extraOrigins: env.extraAuthOrigins,
    requestOrigins: true,
  });
}

/**
 * No membership is no actor, which the RPC layer answers as 401. A database
 * failure, including the deployment-settings lookup, must stay a server error
 * so a blip does not look like a rejected session.
 */
export async function actorFromMembership(membership: Promise<Actor>): Promise<Actor | null> {
  try {
    return await membership;
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}

/** The resolved workspace of a request, or null when its session holds no membership. */
export async function workspaceFromMembership(
  membership: Promise<ResolvedWorkspace>,
): Promise<ResolvedWorkspace | null> {
  try {
    return await membership;
  } catch (error) {
    if (error instanceof IsolationError) return null;
    throw error;
  }
}

export type AuthLibraryFailure = { event: string; message: string; error?: Error };
export const authLibraryFailures = new AsyncLocalStorage<AuthLibraryFailure[]>();

/**
 * The auth library logs a client's bad passkey or undeliverable address with the same call as its
 * own crashes, so a request holds them until its status says which they were.
 */
export function authLibraryLogger(event: string) {
  return {
    level: "error" as const,
    log: (_level: string, message: string, ...args: unknown[]) => {
      const error = args.find((arg): arg is Error => arg instanceof Error);
      // The request answers 503, and the outage logs once for all of them.
      if (error && failedOnDatabaseOutage(error)) return;
      const failure = { event, message, error };
      const held = authLibraryFailures.getStore();
      if (held) held.push(failure);
      else logAuthLibraryFailure(failure, true);
    },
  };
}

/** Reports the auth library's failures only when the request answers 5xx, otherwise warns. */
export async function withAuthLibraryFailures(handle: () => Promise<Response>) {
  const failures: AuthLibraryFailure[] = [];
  let crashed = true;
  try {
    const response = await authLibraryFailures.run(failures, handle);
    crashed = response.status >= 500;
    // The library answers its own 500 when the database is down; ask the client to retry.
    if (response.status === 500 && requestHitDatabaseOutage())
      return new Response("Service Unavailable", {
        status: 503,
        headers: { "Retry-After": String(DATABASE_RETRY_AFTER_SECONDS) },
      });
    // An auth request that went through read the database, so any outage is over.
    if (response.status < 400 && !requestHitDatabaseOutage()) databaseOutage.succeeded();
    return response;
  } finally {
    for (const failure of failures) logAuthLibraryFailure(failure, crashed);
  }
}

function logAuthLibraryFailure({ event, message, error }: AuthLibraryFailure, crashed: boolean) {
  // Without an error, the library is echoing a failure it already logged with one.
  if (crashed)
    getLogger().error(event, error ?? { "error.report": false, "error.message": message });
  else getLogger().warn(event, { error, "error.message": message });
}
