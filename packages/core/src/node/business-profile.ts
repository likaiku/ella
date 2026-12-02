import { createHash } from "node:crypto";
import type { BusinessProfileV1 } from "@ella/contracts";
import { canonicalBusinessProfile, parseBusinessProfile } from "../business/business-profile.js";
import { stableJsonValue } from "./approval-effect-key.js";

/** `sha256:` plus the hex digest of the canonical profile. Canvas-style extras are not part of the schema. */
export function businessProfileDigest(input: BusinessProfileV1): string {
  const profile = parseBusinessProfile(input);
  const hex = createHash("sha256")
    .update(stableJsonValue(canonicalBusinessProfile(profile)))
    .digest("hex");
  return `sha256:${hex}`;
}
