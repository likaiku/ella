import type { BotRevisionPreflightIssue } from "../bots/bot-revision-preflight.js";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";

/** A database URL that carries userinfo. A host-only URL is not a stored credential. */
const DATABASE_CREDENTIAL = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^/\s]+@/i;

export type BusinessKnowledgeConfig = {
  spaceId: string | null;
  ragConfigId: string | null;
  contextStrategy: "auto" | "always" | "never";
};

export type BusinessKnowledgeConnector = {
  id: string;
  granted: boolean;
};

/**
 * Publish-time check for a business agent's knowledge config.
 * `never` does not require a source. `always` without a same-space knowledge
 * space or a granted connector is blocked, so a missing source cannot publish
 * as an empty success. A set `ragConfigId` stays unresolved: no retrieval
 * config is readable on this path.
 */
export function businessKnowledgePreflightIssues(input: {
  spaceId: string;
  knowledge: BusinessKnowledgeConfig;
  connectors: readonly BusinessKnowledgeConnector[];
  materials?: readonly unknown[];
}): BotRevisionPreflightIssue[] {
  const issues: BotRevisionPreflightIssue[] = [];
  const { knowledge } = input;
  if (knowledge.ragConfigId !== null) {
    issues.push({
      code: "business_knowledge_rag_unavailable",
      severity: "blocked",
      message: "Knowledge retrieval config cannot be resolved",
    });
  }
  if (knowledge.spaceId !== null && knowledge.spaceId !== input.spaceId) {
    issues.push({
      code: "business_knowledge_cross_space",
      severity: "blocked",
      message: "Knowledge space belongs to another space",
    });
  }
  if (input.connectors.some((connector) => !connector.granted)) {
    issues.push({
      code: "business_connector_unauthorized",
      severity: "requires_review",
      message: "A connector is not granted for this space and will not be used",
    });
  }
  const sameSpace = knowledge.spaceId !== null && knowledge.spaceId === input.spaceId;
  const grantedConnector = input.connectors.some((connector) => connector.granted);
  if (knowledge.contextStrategy === "always" && !sameSpace && !grantedConnector) {
    issues.push({
      code: "business_knowledge_missing",
      severity: "blocked",
      message: "No same-space knowledge source or granted connector is configured",
    });
  }
  if (input.materials?.some((material) => credentialMaterial(material))) {
    issues.push({
      code: "business_knowledge_credential",
      severity: "blocked",
      message: "Knowledge configuration contains a credential",
    });
  }
  return issues;
}

/**
 * `available` is the subset the existing space-availability read returned.
 * A row with no organization integration is granted by that read. A row the
 * read did not return is not granted, and an integration grant is never implied.
 */
export function businessConnectorGrants(input: {
  referencedIds: readonly string[];
  available: readonly { id: string; integrationId: string | null }[];
  integrationAllowed: ReadonlyMap<string, boolean>;
}): BusinessKnowledgeConnector[] {
  const availableById = new Map(input.available.map((row) => [row.id, row]));
  return input.referencedIds.map((id) => {
    const row = availableById.get(id);
    if (!row) return { id, granted: false };
    if (row.integrationId === null) return { id, granted: true };
    return { id, granted: input.integrationAllowed.get(row.integrationId) === true };
  });
}

function credentialMaterial(value: unknown): boolean {
  return findSensitivePayloadKey(value) !== undefined || databaseCredentialValue(value);
}

function databaseCredentialValue(value: unknown): boolean {
  if (typeof value === "string") return DATABASE_CREDENTIAL.test(value);
  if (Array.isArray(value)) return value.some((entry) => databaseCredentialValue(entry));
  if (value && typeof value === "object") {
    return Object.values(value).some((entry) => databaseCredentialValue(entry));
  }
  return false;
}
