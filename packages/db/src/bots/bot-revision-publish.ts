import { ClientError } from "@ella/core";
import { botRevisionDependencyDigest } from "@ella/core/node/bot-revision-dependency";
import { assertBotRevisionBusinessProfileBindingWrite } from "./bot-revision-business-profile-binding.js";
import type { BotRevisionPreflightContext } from "./bot-revision-preflight.js";
import {
  preflightBotRevision,
  resolveBusinessProfileVersionIdForPublish,
} from "./bot-revision-preflight.js";

export class BotRevisionPublishError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "bot_revision_publish_blocked");
    this.name = "BotRevisionPublishError";
  }
}

export type BotRevisionPublishPlan = {
  dependencyDigest: string;
  businessProfileBinding: {
    spaceId: string;
    revisionId: string;
    businessProfileVersionId: string;
    digest: string;
  } | null;
};

export function planBotRevisionPublish(input: {
  context: BotRevisionPreflightContext;
  revisionId: string;
}): BotRevisionPublishPlan {
  const report = preflightBotRevision(input.context);
  if (report.blocked) {
    throw new BotRevisionPublishError("Publish is blocked by preflight");
  }

  const versionId = resolveBusinessProfileVersionIdForPublish(input.context);
  const profileDigest = input.context.businessProfileVersion?.digest ?? null;
  const dependencyDigest = botRevisionDependencyDigest({
    baseDigest: input.context.baseDependencyDigest,
    businessProfileDigest: versionId ? profileDigest : null,
  });

  if (!versionId || !profileDigest) {
    return { dependencyDigest, businessProfileBinding: null };
  }

  const binding = assertBotRevisionBusinessProfileBindingWrite({
    spaceId: input.context.spaceId,
    revisionId: input.revisionId,
    businessProfileVersionId: versionId,
    digest: profileDigest,
  });

  return { dependencyDigest, businessProfileBinding: binding };
}
