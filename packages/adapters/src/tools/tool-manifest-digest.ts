import { createHash } from "node:crypto";
import type { ToolManifest } from "@ella/adapter-kit";
import { ToolManifestSchema } from "@ella/adapter-kit";
import { stableJsonValue } from "@ella/core/node/approval-effect-key";

/** Digest the complete validated policy manifest, never provider-visible tool text. */
export function toolManifestDigest(manifest: ToolManifest): string {
  const canonical = JSON.parse(JSON.stringify(ToolManifestSchema.parse(manifest))) as ToolManifest;
  return createHash("sha256").update(stableJsonValue(canonical)).digest("hex");
}
