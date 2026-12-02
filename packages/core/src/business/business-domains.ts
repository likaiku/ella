/** Known business domains for templates and profiles. */
export const BUSINESS_DOMAINS = ["customer_support", "sales"] as const;
export type BusinessDomainId = (typeof BUSINESS_DOMAINS)[number];

export function isBusinessDomainId(value: string): value is BusinessDomainId {
  return (BUSINESS_DOMAINS as readonly string[]).includes(value);
}
