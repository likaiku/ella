import * as z from "zod";
import { Id } from "../ids.js";

export const OrganizationOverviewMetricSchema = z.strictObject({
  source: z.string().trim().min(1).max(120),
  availability: z.enum(["available", "unavailable"]),
  /** Present only when availability is available; never use 0 for a missing metric. */
  value: z.union([z.number(), z.string()]).optional(),
});
export type OrganizationOverviewMetric = z.infer<typeof OrganizationOverviewMetricSchema>;

export const OrganizationOverviewSchema = z.strictObject({
  organizationId: Id,
  generatedAt: z.iso.datetime(),
  members: OrganizationOverviewMetricSchema,
  activeMembers: OrganizationOverviewMetricSchema,
  agents: OrganizationOverviewMetricSchema,
  agentRuns: OrganizationOverviewMetricSchema,
  workflowRuns: OrganizationOverviewMetricSchema,
  knowledgeDocuments: OrganizationOverviewMetricSchema,
  channelMessages: OrganizationOverviewMetricSchema,
  usageTokens: OrganizationOverviewMetricSchema,
  usageCostUsd: OrganizationOverviewMetricSchema,
  runFailureRate: OrganizationOverviewMetricSchema,
  health: OrganizationOverviewMetricSchema,
});
export type OrganizationOverview = z.infer<typeof OrganizationOverviewSchema>;
