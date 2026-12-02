import { createHash } from "node:crypto";
import { stableJsonValue } from "../node/approval-effect-key.js";

export function botRevisionDependencyDigest(parts: {
  baseDigest?: string | null;
  businessProfileDigest?: string | null;
}): string {
  const segments: { kind: string; digest: string }[] = [];
  if (parts.baseDigest) segments.push({ kind: "base", digest: parts.baseDigest });
  if (parts.businessProfileDigest) {
    segments.push({ kind: "business_profile", digest: parts.businessProfileDigest });
  }
  segments.sort((left, right) => left.kind.localeCompare(right.kind));
  const hex = createHash("sha256").update(stableJsonValue({ segments })).digest("hex");
  return `sha256:${hex}`;
}

export function publishingAsBusinessAgent(input: {
  businessProfile: { id: string } | null;
  publishInput?: { businessProfileVersionId?: string; publishAsBusinessAgent?: boolean };
}): boolean {
  if (input.publishInput?.publishAsBusinessAgent) return true;
  if (input.publishInput?.businessProfileVersionId) return true;
  return input.businessProfile !== null;
}
