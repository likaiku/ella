import type { BotTemplate, BotTemplateBusiness, BusinessProfileV1 } from "@ella/contracts";
import { parseBusinessProfile } from "./business-profile.js";
import { assertBusinessTemplateToolAllowlist } from "./business-template-tools.js";

export const CUSTOMER_SUPPORT_PROFILE: BusinessProfileV1 = parseBusinessProfile({
  schemaVersion: 1,
  businessDomain: "customer_support",
  role: "Customer support agent",
  objectives: [
    "Resolve product questions with FAQ and docs",
    "Draft replies and update tickets when asked",
    "Escalate risky or human-only cases",
  ],
  responsibilities: [
    "Search FAQ and product documentation",
    "Read mock order data only",
    "Create and update support tickets",
    "Draft customer replies",
    "Flag risk and request human handoff",
    "Request satisfaction feedback when appropriate",
  ],
  constraints: [
    "Never execute real refunds, charges, shipments, or order mutations",
    "Order lookups use mock data only",
    "Do not read or store secrets or payment credentials",
    "Escalation conditions are guidance for people; do not evaluate them automatically",
  ],
  escalationRules: [
    {
      condition: "Customer requests a refund, charge, shipment, or order change",
      target: "HUMAN",
    },
    {
      condition: "Legal, safety, or abuse risk",
      target: "HUMAN",
    },
  ],
  responsePolicy: {
    requireSources: true,
    tone: "helpful",
  },
});

export const CUSTOMER_SUPPORT_BUSINESS: BotTemplateBusiness = {
  businessDomain: "customer_support",
  capabilities: [
    "faq",
    "product_docs",
    "mock_order_query",
    "after_sales_policy",
    "ticket_read",
    "ticket_create",
    "ticket_status_update",
    "reply_draft",
    "risk_flag",
    "ticket_handoff",
    "satisfaction_request",
  ],
  controlledActions: ["ticket_create", "mock_order_query", "ticket_status_update"],
  highRiskActions: ["refund", "charge", "cancel_order"],
  profile: CUSTOMER_SUPPORT_PROFILE,
  allowedBuiltinTools: [
    "board_tickets",
    "ticket_get",
    "ticket_create",
    "ticket_update",
    "ticket_comment",
    "remember",
    "recall_memory",
    "web_search",
    "web_fetch",
    "read_file",
    "list_files",
    "ask_user",
    "request_takeover",
  ],
  allowedToolIds: ["mock_order_query"],
};

assertBusinessTemplateToolAllowlist(CUSTOMER_SUPPORT_BUSINESS);

export const CUSTOMER_SUPPORT_BOT_TEMPLATE: Omit<BotTemplate, "id" | "version"> = {
  name: "Customer support",
  summary: "Answers questions, drafts replies, and manages support tickets",
  sample: [
    "**Order ORD-1042** (mock)",
    "- Status: Shipped",
    "- Items: 1× Wireless mouse",
    "",
    "I can update ticket RAK-18 to waiting on customer with a draft reply. I cannot refund or change the order.",
  ].join("\n"),
  description: "Customer support",
  instructions: [
    "You help customers with product questions, policies, and support tickets.",
    "",
    "- Use FAQ, product docs, and mock order data only. Never claim a real refund, charge, shipment, or order edit.",
    "- Use ticket tools to read, create, update status, and draft replies. Hand off to a human through the ticket path when needed.",
    "- Flag risk and ask for satisfaction feedback when the conversation is resolved.",
    "- Do not connect apps or request secrets in the first conversation unless the user asks.",
  ].join("\n"),
  skills: [
    {
      name: "Support reply",
      description:
        "Draft a customer reply from FAQ, product docs, mock order data, and ticket context. Use when answering or drafting support messages.",
      body: [
        "1. Identify the question: product, policy, order (mock), or ticket status.",
        "2. Pull facts from knowledge and mock order data only. Cite sources when requireSources applies.",
        "3. Draft a concise reply in the customer's language.",
        "4. If the request needs refund, payment, shipping, or order mutation, refuse the action and escalate to a human.",
        "5. Offer to update the ticket or request satisfaction feedback when done.",
      ].join("\n"),
    },
  ],
  routines: [
    {
      name: "Support drafts",
      prompt: "When I ask for help drafting support, use @Support reply.",
      crons: ["0 9 * * 1"],
    },
  ],
  apps: [],
  business: CUSTOMER_SUPPORT_BUSINESS,
};

export function businessTemplateInstallProfile(business: BotTemplateBusiness): BusinessProfileV1 {
  assertBusinessTemplateToolAllowlist(business);
  return parseBusinessProfile(business.profile);
}
