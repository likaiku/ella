import type { SecretStore } from "@ella/adapter-kit";
import type {
  BeginOrganizationIntegrationCredentialInput,
  CompleteOrganizationIntegrationCredentialInput,
  OrganizationIntegrationCredential,
  OrganizationIntegrationCredentialReference,
  OrganizationIntegrationCredentialsReference,
  RotateOrganizationIntegrationCredentialInput,
} from "@ella/contracts";
import type { OrganizationIntegrationActor, PrismaClient } from "@ella/db";
import {
  beginOrganizationIntegrationCredential,
  completeOrganizationIntegrationCredential,
  listOrganizationIntegrationCredentials,
  requireOrganizationIntegrationManager,
  revokeOrganizationIntegrationCredential,
  rotateOrganizationIntegrationCredential,
} from "@ella/db";
import { bestEffort } from "@ella/logging";
import { computerContext } from "../routes/shared.js";

type CredentialDeps = {
  prisma: PrismaClient;
  secrets: SecretStore;
};

/** Authorizes before the secret is written, then seals it under the credential's own id. */
async function storeSecret(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  credentialId: string,
  secret: string,
  operation: string,
): Promise<string> {
  await requireOrganizationIntegrationManager(deps.prisma, actor);
  const stored = await deps.secrets.put(secret, computerContext(actor, "integration", operation), {
    recordId: credentialId,
  });
  return stored.ciphertext;
}

async function discardStoredSecret(deps: CredentialDeps, credentialId: string, ciphertext: string) {
  await bestEffort(
    "remove a credential secret whose save failed",
    deps.secrets.delete(ciphertext, { recordId: credentialId }),
  );
}

export function beginEnterpriseCredential(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  input: BeginOrganizationIntegrationCredentialInput,
): Promise<OrganizationIntegrationCredential> {
  return beginOrganizationIntegrationCredential(deps.prisma, actor, input);
}

export async function completeEnterpriseCredential(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  input: CompleteOrganizationIntegrationCredentialInput,
): Promise<OrganizationIntegrationCredential> {
  const ciphertext = await storeSecret(
    deps,
    actor,
    input.credentialId,
    input.secret,
    "organization.integration.credential.complete",
  );
  try {
    return await completeOrganizationIntegrationCredential(deps.prisma, actor, {
      organizationId: input.organizationId,
      integrationId: input.integrationId,
      credentialId: input.credentialId,
      ciphertext,
      expiresAt: input.expiresAt,
    });
  } catch (error) {
    await discardStoredSecret(deps, input.credentialId, ciphertext);
    throw error;
  }
}

export async function rotateEnterpriseCredential(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  input: RotateOrganizationIntegrationCredentialInput,
): Promise<OrganizationIntegrationCredential> {
  const ciphertext = await storeSecret(
    deps,
    actor,
    input.credentialId,
    input.secret,
    "organization.integration.credential.rotate",
  );
  try {
    return await rotateOrganizationIntegrationCredential(deps.prisma, actor, {
      organizationId: input.organizationId,
      integrationId: input.integrationId,
      credentialId: input.credentialId,
      ciphertext,
      expiresAt: input.expiresAt,
    });
  } catch (error) {
    await discardStoredSecret(deps, input.credentialId, ciphertext);
    throw error;
  }
}

export function revokeEnterpriseCredential(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationCredentialReference,
): Promise<OrganizationIntegrationCredential> {
  return revokeOrganizationIntegrationCredential(deps.prisma, actor, input);
}

export function listEnterpriseCredentials(
  deps: CredentialDeps,
  actor: OrganizationIntegrationActor,
  input: OrganizationIntegrationCredentialsReference,
): Promise<OrganizationIntegrationCredential[]> {
  return listOrganizationIntegrationCredentials(deps.prisma, actor, input);
}
