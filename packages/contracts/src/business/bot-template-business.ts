import * as z from "zod";
import { BuiltinToolNameSchema } from "../bots/builtin-tools.js";
import { BusinessProfileV1Schema } from "./business-profile.js";

const actionId = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .max(64);

/** Declared capability ids for templates; not executed by install. */
export const BotTemplateBusinessSchema = z
  .strictObject({
    businessDomain: z.string().trim().min(1).max(120),
    capabilities: z.array(actionId).max(20),
    controlledActions: z.array(actionId).max(20),
    highRiskActions: z.array(actionId).max(20),
    profile: BusinessProfileV1Schema,
    /** Builtin tools the template may enable; everything else is disabled on install. */
    allowedBuiltinTools: z.array(BuiltinToolNameSchema).max(64),
    /** Mock or template-local tool ids (never real payment or fulfillment). */
    allowedToolIds: z.array(actionId).max(20).default([]),
  })
  .superRefine((value, context) => {
    for (const tool of value.allowedToolIds) {
      if (isForbiddenBusinessToolId(tool)) {
        context.addIssue({
          code: "custom",
          message: `Forbidden tool id in allowlist: ${tool}`,
        });
      }
    }
    for (const tool of value.allowedBuiltinTools) {
      if (isForbiddenBusinessBuiltinTool(tool)) {
        context.addIssue({
          code: "custom",
          message: `Forbidden builtin tool in allowlist: ${tool}`,
        });
      }
    }
  });

export type BotTemplateBusiness = z.infer<typeof BotTemplateBusinessSchema>;

/** Hard-forbidden action and tool ids (refund, charge, shipment, order mutation). */
export const BUSINESS_FORBIDDEN_TOOL_IDS = [
  "refund",
  "refund_order",
  "order_refund",
  "charge",
  "charge_customer",
  "charge_order",
  "ship",
  "shipment",
  "ship_order",
  "order_shipment",
  "order_mutation",
  "cancel_order",
] as const;

export const BUSINESS_FORBIDDEN_BUILTIN_TOOLS = ["request_purchase", "paid_request"] as const;

export function isForbiddenBusinessToolId(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  return (BUSINESS_FORBIDDEN_TOOL_IDS as readonly string[]).some(
    (forbidden) => forbidden === normalized,
  );
}

export function isForbiddenBusinessBuiltinTool(name: string): boolean {
  return (BUSINESS_FORBIDDEN_BUILTIN_TOOLS as readonly string[]).includes(name);
}
