import type { Actor } from "@ella/contracts";
import { ClientError } from "@ella/core";
import { resolveWorkspace } from "../spaces/workspace.js";
import type { PrismaClient } from "./client.js";

export class IsolationError extends Error {
  constructor(message = "Resource not found") {
    super(message);
    this.name = "IsolationError";
  }
}

/** Unique (spaceId, userId, name) collision when renaming a bot section. */
export class BotSectionNameConflictError extends ClientError {
  constructor(message = "Section name already used") {
    super("CONFLICT", message);
    this.name = "BotSectionNameConflictError";
  }
}

/** The signed-in session as the auth library already read it. */
export interface MembershipSession {
  id: string;
  activeOrganizationId?: string | null;
}

/**
 * The actor for a request, from the workspace the resolver opened. Kept as the one entry point
 * for callers that only need the actor; a business API reads the resolved workspace instead.
 */
export async function requireMembership(
  prisma: PrismaClient,
  user: { id: string; email: string },
  requestedSpaceId?: string | null,
  session?: MembershipSession,
): Promise<Actor> {
  return (await resolveWorkspace(prisma, user, requestedSpaceId, session)).actor;
}

export function scoped<T extends { spaceId: string; userId?: string }>(
  actor: Actor,
  record: T | null,
): T {
  if (!record || record.spaceId !== actor.spaceId) {
    throw new IsolationError();
  }
  if (record.userId && record.userId !== actor.userId) {
    throw new IsolationError();
  }
  return record;
}
