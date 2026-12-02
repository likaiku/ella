import { describe, expect, it } from "vitest";
import {
  businessConnectorGrants,
  businessKnowledgePreflightIssues,
} from "./business-knowledge-preflight.js";

const knowledge = {
  spaceId: null as string | null,
  ragConfigId: null as string | null,
  contextStrategy: "auto" as const,
};

describe("businessKnowledgePreflightIssues", () => {
  it("blocks a knowledge space that is not this space", () => {
    const issues = businessKnowledgePreflightIssues({
      spaceId: "space-1",
      knowledge: { ...knowledge, spaceId: "space-other" },
      connectors: [],
    });
    expect(issues.map((issue) => issue.code)).toEqual(["business_knowledge_cross_space"]);
    expect(issues[0]?.severity).toBe("blocked");
  });

  it("blocks always when no same-space source or granted connector is configured", () => {
    const missing = businessKnowledgePreflightIssues({
      spaceId: "space-1",
      knowledge: { ...knowledge, contextStrategy: "always" },
      connectors: [{ id: "mcp-1", granted: false }],
    });
    expect(missing.map((issue) => issue.code)).toEqual([
      "business_connector_unauthorized",
      "business_knowledge_missing",
    ]);
    expect(missing.find((issue) => issue.code === "business_knowledge_missing")?.severity).toBe(
      "blocked",
    );

    const space = businessKnowledgePreflightIssues({
      spaceId: "space-1",
      knowledge: { ...knowledge, spaceId: "space-1", contextStrategy: "always" },
      connectors: [],
    });
    expect(space).toEqual([]);

    const granted = businessKnowledgePreflightIssues({
      spaceId: "space-1",
      knowledge: { ...knowledge, contextStrategy: "always" },
      connectors: [{ id: "mcp-1", granted: true }],
    });
    expect(granted).toEqual([]);
  });

  it("does not require a knowledge source when context strategy is never or auto", () => {
    for (const contextStrategy of ["never", "auto"] as const) {
      expect(
        businessKnowledgePreflightIssues({
          spaceId: "space-1",
          knowledge: { ...knowledge, contextStrategy },
          connectors: [],
        }),
      ).toEqual([]);
    }
  });

  it("marks an ungranted connector for review and does not treat it as a source", () => {
    const issues = businessKnowledgePreflightIssues({
      spaceId: "space-1",
      knowledge,
      connectors: [{ id: "mcp-1", granted: false }],
    });
    expect(issues).toEqual([
      {
        code: "business_connector_unauthorized",
        severity: "requires_review",
        message: "A connector is not granted for this space and will not be used",
      },
    ]);
  });

  it("blocks an unresolved retrieval config", () => {
    expect(
      businessKnowledgePreflightIssues({
        spaceId: "space-1",
        knowledge: { ...knowledge, ragConfigId: "rag-1" },
        connectors: [],
      }).map((issue) => issue.code),
    ).toEqual(["business_knowledge_rag_unavailable"]);
  });

  it("blocks credential material and ignores a host-only database url", () => {
    expect(
      businessKnowledgePreflightIssues({
        spaceId: "space-1",
        knowledge,
        connectors: [],
        materials: ["postgres://localhost/ella"],
      }),
    ).toEqual([]);
    expect(
      businessKnowledgePreflightIssues({
        spaceId: "space-1",
        knowledge,
        connectors: [],
        materials: ["postgres://ella:secret@db.internal/ella", { apiKey: "not-stored" }],
      }).map((issue) => issue.code),
    ).toEqual(["business_knowledge_credential"]);
  });
});

describe("businessConnectorGrants", () => {
  it("grants only an available space server or an integration the caller allowed", () => {
    expect(
      businessConnectorGrants({
        referencedIds: ["space-server", "org-server", "missing"],
        available: [
          { id: "space-server", integrationId: null },
          { id: "org-server", integrationId: "int-1" },
        ],
        integrationAllowed: new Map([["int-1", true]]),
      }),
    ).toEqual([
      { id: "space-server", granted: true },
      { id: "org-server", granted: true },
      { id: "missing", granted: false },
    ]);

    expect(
      businessConnectorGrants({
        referencedIds: ["org-server"],
        available: [{ id: "org-server", integrationId: "int-1" }],
        integrationAllowed: new Map([["int-1", false]]),
      }),
    ).toEqual([{ id: "org-server", granted: false }]);
  });
});
