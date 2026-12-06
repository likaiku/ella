import { z } from "zod";

const identifier = z.string().min(1).max(200);

export const ToolManifestProvenanceSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("builtin"), id: identifier }),
  z.strictObject({
    source: z.literal("mcp"),
    serverId: identifier,
    toolName: identifier,
    annotations: z.strictObject({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    }),
  }),
  z.strictObject({
    source: z.literal("openapi"),
    connectorId: identifier,
    operationId: identifier,
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
    path: z.string().min(1),
  }),
  z.strictObject({
    source: z.literal("graphql"),
    connectorId: identifier,
    operationName: identifier,
    operationType: z.enum(["query", "mutation"]),
  }),
  z.strictObject({
    source: z.literal("integration"),
    integrationId: identifier,
    toolName: identifier,
  }),
  z.strictObject({
    source: z.literal("skill"),
    skillId: identifier,
    version: identifier,
  }),
  z.strictObject({
    source: z.literal("catalog"),
    catalogId: identifier,
    toolName: identifier,
  }),
]);

const ToolDestinationOmitWhenSchema = z.strictObject({
  argument: identifier,
  values: z.array(identifier).min(1),
});

export const ToolDestinationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.enum([
      "workspace",
      "space",
      "bot",
      "thread",
      "run",
      "computer",
      "browser",
      "user",
      "connection",
      "secret",
      "internal",
    ]),
    id: identifier.optional(),
    argument: identifier.optional(),
    omitWhen: ToolDestinationOmitWhenSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("external_service"),
    service: identifier,
    id: identifier.optional(),
    argument: identifier.optional(),
    omitWhen: ToolDestinationOmitWhenSchema.optional(),
  }),
]);

export const ToolSecretRequirementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.enum(["connection", "secret", "credential"]),
    name: identifier.optional(),
    argument: identifier.optional(),
  }),
]);

export const ToolSandboxRequirementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({
    kind: z.enum(["workspace", "network", "computer", "browser", "host_process"]),
    access: z.enum(["read", "write", "execute", "control"]),
  }),
]);

export const ToolManifestSchema = z
  .strictObject({
    manifestVersion: z.literal(1),
    provenance: ToolManifestProvenanceSchema,
    risk: z.enum(["L0", "L1", "L2", "L3", "L4"]),
    effect: z.enum([
      "none",
      "unknown",
      "read",
      "workspace_write",
      "memory_write",
      "state_change",
      "delegation",
      "network_access",
      "external_read",
      "external_write",
      "message_send",
      "payment",
      "secret_access",
      "computer_control",
      "system_config",
    ]),
    destinations: z.array(ToolDestinationSchema),
    destinationAlternatives: z.array(z.array(ToolDestinationSchema).min(1)).optional(),
    secretRequirements: z.array(ToolSecretRequirementSchema),
    sandboxRequirements: z.array(ToolSandboxRequirementSchema),
  })
  .superRefine((manifest, context) => {
    const groups = [
      ...manifest.destinations.map((destination) => [destination]),
      ...(manifest.destinationAlternatives ?? []),
    ];
    if (
      manifest.destinationAlternatives &&
      (manifest.destinations.length > 0 || manifest.destinationAlternatives.length === 0)
    ) {
      context.addIssue({
        code: "custom",
        path: ["destinationAlternatives"],
        message:
          "Destination alternatives cannot be combined with required destinations or be empty",
      });
    }
    for (const [groupIndex, destinations] of groups.entries()) {
      const path =
        groupIndex < manifest.destinations.length
          ? ["destinations"]
          : ["destinationAlternatives", groupIndex - manifest.destinations.length];
      if (destinations.length === 1 && destinations[0]?.kind === "none") continue;
      if (destinations.some((destination) => destination.kind === "none")) {
        context.addIssue({
          code: "custom",
          path,
          message: "A destination group cannot target both nothing and a destination",
        });
      }
      for (const [index, destination] of destinations.entries()) {
        if (
          destination.kind !== "external_service" &&
          destination.kind !== "none" &&
          !destination.id &&
          !destination.argument
        ) {
          context.addIssue({
            code: "custom",
            path: [...path, index],
            message: "A destination must name a stable id or an argument that resolves it",
          });
        }
      }
    }
    if (
      manifest.effect === "none" &&
      (manifest.destinations.length > 0 ||
        (manifest.destinationAlternatives?.length ?? 0) > 0 ||
        manifest.secretRequirements.some((requirement) => requirement.kind !== "none") ||
        manifest.sandboxRequirements.some((requirement) => requirement.kind !== "none"))
    ) {
      context.addIssue({
        code: "custom",
        path: ["effect"],
        message: "An effect-free tool cannot declare destinations, secrets or sandbox access",
      });
    }
    for (const [index, requirement] of manifest.secretRequirements.entries()) {
      if (requirement.kind !== "none" && !requirement.name && !requirement.argument) {
        context.addIssue({
          code: "custom",
          path: ["secretRequirements", index],
          message: "A secret requirement must name a secret or an argument that selects it",
        });
      }
    }
  });

export type ToolManifest = z.infer<typeof ToolManifestSchema>;
export type ToolManifestProvenance = z.infer<typeof ToolManifestProvenanceSchema>;
export type ToolRisk = ToolManifest["risk"];
export type ToolEffect = ToolManifest["effect"];
export type ToolDestination = z.infer<typeof ToolDestinationSchema>;
export type ToolSecretRequirement = z.infer<typeof ToolSecretRequirementSchema>;
export type ToolSandboxRequirement = z.infer<typeof ToolSandboxRequirementSchema>;
