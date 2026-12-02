import * as z from "zod";
import { findSensitivePayloadKey } from "../text/sensitive-payload-key.js";

/**
 * A marketplace manifest declares what a package contains. A capability entry is a declaration
 * for review and display. Parsing it does not grant a tool, a connection, or a permission.
 */
export const MarketplaceManifestV1Schema = z
  .strictObject({
    schemaVersion: z.literal(1),
    name: z.string().trim().min(1).max(80),
    version: z.string().trim().min(1).max(32),
    description: z.string().trim().min(1).max(500),
    packageType: z.enum(["agent", "skill", "plugin"]),
    capabilities: z
      .array(
        z.strictObject({
          id: z.string().trim().min(1).max(80),
          description: z.string().trim().max(200),
        }),
      )
      .max(32),
  })
  .superRefine((value, context) => {
    const found = findSensitivePayloadKey(value);
    if (!found) return;
    context.addIssue({
      code: "custom",
      message: `Secret-shaped key is not allowed: ${found}`,
    });
  });

export type MarketplaceManifestV1 = z.infer<typeof MarketplaceManifestV1Schema>;
