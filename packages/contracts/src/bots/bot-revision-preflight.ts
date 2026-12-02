export const BOT_REVISION_PREFLIGHT_ISSUE_CODES = [
  "business_profile_missing",
  "business_profile_invalid",
  "business_profile_draft",
  "business_profile_cross_space",
  "business_workflow_missing",
  "business_workflow_cross_space",
  "business_workflow_unpublished",
  "business_knowledge_cross_space",
  "business_knowledge_missing",
  "business_knowledge_rag_unavailable",
  "business_knowledge_credential",
  "business_connector_unauthorized",
] as const;

export type BotRevisionPreflightIssueCode = (typeof BOT_REVISION_PREFLIGHT_ISSUE_CODES)[number];

export type BotRevisionPreflightSeverity = "blocked" | "requires_review";

export type BotRevisionPreflightIssue = {
  code: BotRevisionPreflightIssueCode;
  severity: BotRevisionPreflightSeverity;
  message: string;
};

export type BotRevisionCompatibilityReport = {
  issues: BotRevisionPreflightIssue[];
  blocked: boolean;
};
