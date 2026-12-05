/** Known business domains for templates and profiles. */
export const BUSINESS_DOMAINS = ["customer_support", "sales"] as const;
export type BusinessDomainId = (typeof BUSINESS_DOMAINS)[number];

export function isBusinessDomainId(value: string): value is BusinessDomainId {
  return (BUSINESS_DOMAINS as readonly string[]).includes(value);
}

/** Labels for the capability ids business templates declare; unknown ids still read as words. */
const BUSINESS_CAPABILITY_LABELS: Record<string, string> = {
  faq: "FAQ",
  product_docs: "Product docs",
  mock_order_query: "Order lookup",
  after_sales_policy: "After-sales policy",
  ticket_read: "Read tickets",
  ticket_create: "Create tickets",
  ticket_status_update: "Update ticket status",
  reply_draft: "Draft replies",
  risk_flag: "Flag risk",
  ticket_handoff: "Hand off to a person",
  satisfaction_request: "Request satisfaction feedback",
  refund: "Refunds",
  charge: "Charges",
  cancel_order: "Order cancellation",
};

export function businessCapabilityLabel(id: string): string {
  const label = BUSINESS_CAPABILITY_LABELS[id];
  if (label) return label;
  const words = id.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const BUSINESS_DOMAIN_LABELS: Record<BusinessDomainId, string> = {
  customer_support: "Customer support",
  sales: "Sales",
};

export function businessDomainLabel(id: string): string {
  if (isBusinessDomainId(id)) return BUSINESS_DOMAIN_LABELS[id];
  return businessCapabilityLabel(id);
}
