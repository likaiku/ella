import type { BotTemplateBusiness } from "@ella/contracts";
import {
  BUILTIN_TOOL_NAMES,
  BUSINESS_FORBIDDEN_BUILTIN_TOOLS,
  BUSINESS_FORBIDDEN_TOOL_IDS,
  isForbiddenBusinessBuiltinTool,
  isForbiddenBusinessToolId,
} from "@ella/contracts";
import { ClientError } from "../primitives/client-error.js";

export class BusinessTemplateToolError extends ClientError {
  constructor(message: string) {
    super("BAD_REQUEST", message, "business_template_forbidden_tool");
    this.name = "BusinessTemplateToolError";
  }
}

/** Refuses forbidden refund/charge/shipment tools in template allowlists. */
export function assertBusinessTemplateToolAllowlist(business: BotTemplateBusiness): void {
  for (const id of business.allowedToolIds) {
    if (isForbiddenBusinessToolId(id)) {
      throw new BusinessTemplateToolError(`Forbidden tool id: ${id}`);
    }
  }
  for (const name of business.allowedBuiltinTools) {
    if (isForbiddenBusinessBuiltinTool(name)) {
      throw new BusinessTemplateToolError(`Forbidden builtin tool: ${name}`);
    }
  }
}

/** Builtin tools disabled on install: every builtin not in the template allowlist. */
export function businessTemplateDisabledBuiltinTools(business: BotTemplateBusiness): string[] {
  assertBusinessTemplateToolAllowlist(business);
  const allowed = new Set<string>(business.allowedBuiltinTools);
  for (const forbidden of BUSINESS_FORBIDDEN_BUILTIN_TOOLS) {
    allowed.delete(forbidden);
  }
  return BUILTIN_TOOL_NAMES.filter((name) => !allowed.has(name));
}

export const BUSINESS_TEMPLATE_FORBIDDEN_TOOL_IDS = BUSINESS_FORBIDDEN_TOOL_IDS;
