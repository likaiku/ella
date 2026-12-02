import type { Actor } from "@ella/contracts";
import { ClientError } from "@ella/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { LISTED_ARTIFACT } from "../artifacts/artifact-versions.js";
import type { PrismaClient } from "../database/client.js";

export async function setOrganizationKnowledgeDocument(
  db: Pick<PrismaClient, "$transaction">,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: { organizationId: string; artifactId: string; registered: boolean },
) {
  const { spaceId, userId } = actor;
  const { organizationId } = input;
  return db.$transaction(async (tx) => {
    const manager = await tx.spaceMember.findFirst({
      where: {
        organizationId,
        spaceId,
        userId,
        member: { role: { in: ["owner", "admin"] } },
        space: { deletingAt: null },
      },
      select: { id: true },
    });
    if (!manager) throw new ClientError("FORBIDDEN", "Organization administrator required");

    const file = await tx.artifact.findFirst({
      where: { id: input.artifactId, spaceId, ...LISTED_ARTIFACT },
      select: { id: true, rootArtifactId: true },
    });
    if (!file) throw new ClientError("NOT_FOUND", "File not found");
    // Every revision denotes the same document. The root's deletion removes the registration.
    const key = { organizationId, spaceId, artifactId: file.rootArtifactId ?? file.id };
    const change = input.registered
      ? await tx.organizationKnowledgeDocument.createMany({ data: key, skipDuplicates: true })
      : await tx.organizationKnowledgeDocument.deleteMany({ where: key });
    if (change.count > 0) {
      await recordAuditEventInTransaction(tx, {
        action: input.registered ? "knowledge.document.registered" : "knowledge.document.removed",
        actor: { type: "user", id: userId },
        spaceId,
        target: { type: "artifact", id: key.artifactId },
      });
    }
    return { registered: input.registered };
  });
}
