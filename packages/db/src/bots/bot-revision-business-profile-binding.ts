import { findSensitivePayloadKey } from "@ella/contracts";
import { ClientError } from "@ella/core";

export class BotRevisionBusinessProfileBindingError extends ClientError {
  constructor(message: string, code = "business_profile_binding_invalid") {
    super("BAD_REQUEST", message, code);
    this.name = "BotRevisionBusinessProfileBindingError";
  }
}

export type BotRevisionBusinessProfileBindingWrite = {
  spaceId: string;
  revisionId: string;
  businessProfileVersionId: string;
  digest: string;
};

const BINDING_KEYS = new Set(["spaceId", "revisionId", "businessProfileVersionId", "digest"]);

/** Binding rows store only ids and digest; reject secret-shaped or unknown keys. */
export function assertBotRevisionBusinessProfileBindingWrite(
  input: Record<string, unknown>,
): BotRevisionBusinessProfileBindingWrite {
  for (const key of Object.keys(input)) {
    if (!BINDING_KEYS.has(key)) {
      throw new BotRevisionBusinessProfileBindingError(`Unknown binding field: ${key}`);
    }
  }
  const sensitive = findSensitivePayloadKey(input);
  if (sensitive) {
    throw new BotRevisionBusinessProfileBindingError(
      `Secret-shaped key is not allowed on binding: ${sensitive}`,
    );
  }
  const { spaceId, revisionId, businessProfileVersionId, digest } = input;
  if (typeof spaceId !== "string" || !spaceId) {
    throw new BotRevisionBusinessProfileBindingError("spaceId is required");
  }
  if (typeof revisionId !== "string" || !revisionId) {
    throw new BotRevisionBusinessProfileBindingError("revisionId is required");
  }
  if (typeof businessProfileVersionId !== "string" || !businessProfileVersionId) {
    throw new BotRevisionBusinessProfileBindingError("businessProfileVersionId is required");
  }
  if (typeof digest !== "string" || !digest.startsWith("sha256:")) {
    throw new BotRevisionBusinessProfileBindingError("digest must be a sha256: digest");
  }
  return { spaceId, revisionId, businessProfileVersionId, digest };
}
