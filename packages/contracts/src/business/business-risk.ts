import * as z from "zod";

/** Business risk derived from a tool manifest. This is not a capability registry. */
export const BusinessRiskLevelSchema = z.enum([
  "READ_ONLY",
  "LOW_RISK_WRITE",
  "HIGH_RISK_WRITE",
  "FINANCIAL",
  "EXTERNAL_COMMUNICATION",
]);

export type BusinessRiskLevel = z.infer<typeof BusinessRiskLevelSchema>;
