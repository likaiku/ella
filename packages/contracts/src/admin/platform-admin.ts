import * as z from "zod";
import { AuditEventSchema, AuditOutcomeSchema } from "../account/audit-events.js";
import { Id, RunStatus } from "../ids.js";
import { RunTriggerSchema } from "../runs/runs.js";
import { AdminPermissionSchema, AdminRoleSchema } from "./access.js";

const Page = z.object({
  query: z.string().trim().max(200).optional(),
  cursor: z.string().max(128).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export const AdminGrantViewSchema = z.object({
  userId: Id,
  name: z.string(),
  email: z.string(),
  role: AdminRoleSchema,
  permissions: z.array(z.string()),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  source: z.enum(["environment", "grant"]),
});
export type AdminGrantView = z.infer<typeof AdminGrantViewSchema>;

export const AdminUserSchema = z.object({
  id: Id,
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  deactivatedAt: z.string().nullable(),
  organizationCount: z.number().int(),
  activeSessionCount: z.number().int(),
});
export type AdminUser = z.infer<typeof AdminUserSchema>;
export const AdminUserDetailSchema = AdminUserSchema.extend({
  organizations: z.array(z.object({ id: Id, name: z.string(), role: z.string() })),
});
export type AdminUserDetail = z.infer<typeof AdminUserDetailSchema>;

export const AdminOrganizationSchema = z.object({
  id: Id,
  name: z.string(),
  slug: z.string(),
  createdAt: z.string(),
  memberCount: z.number().int(),
  spaceCount: z.number().int(),
  billingStatus: z.string().nullable(),
});
export type AdminOrganization = z.infer<typeof AdminOrganizationSchema>;
export const AdminOrganizationDetailSchema = AdminOrganizationSchema.extend({
  members: z.array(
    z.object({
      id: Id,
      userId: Id,
      name: z.string(),
      email: z.string(),
      role: z.string(),
      createdAt: z.string(),
    }),
  ),
  spaces: z.array(z.object({ id: Id, name: z.string(), createdAt: z.string() })),
});
export type AdminOrganizationDetail = z.infer<typeof AdminOrganizationDetailSchema>;

export const AdminDeviceSchema = z.object({
  id: Id,
  userId: Id,
  userName: z.string(),
  userEmail: z.string(),
  name: z.string(),
  platform: z.string(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  online: z.boolean(),
});
export type AdminDevice = z.infer<typeof AdminDeviceSchema>;

export const AdminRunSchema = z.object({
  id: Id,
  spaceId: Id,
  spaceName: z.string(),
  botId: Id,
  botName: z.string(),
  userId: Id,
  status: RunStatus,
  trigger: RunTriggerSchema,
  modelProvider: z.string().nullable(),
  modelId: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
});
export type AdminRun = z.infer<typeof AdminRunSchema>;

export const AdminDashboardSchema = z.object({
  generatedAt: z.string(),
  range: z.object({ from: z.string(), to: z.string() }),
  metrics: z.object({
    users: z.number().int(),
    newUsers: z.number().int(),
    organizations: z.number().int(),
    onlineDevices: z.number().int(),
    totalDevices: z.number().int(),
    activeRuns: z.number().int(),
    runsStarted: z.number().int(),
    runsSucceeded: z.number().int(),
    runsFailed: z.number().int(),
    runSuccessRate: z.number().nullable(),
    costUsd: z.number().nullable(),
  }),
  newUserTrend: z.array(z.object({ at: z.string(), count: z.number().int() })),
  attention: z.object({ failedRuns: z.number().int(), pendingSubmissions: z.number().int() }),
  recentActivity: z.array(AuditEventSchema),
});
export type AdminDashboard = z.infer<typeof AdminDashboardSchema>;

export const AdminModelProviderSchema = z.object({
  provider: z.string(),
  connections: z.number().int(),
  users: z.number().int(),
  runs: z.number().int(),
  costUsd: z.number().nullable(),
  lastUsedAt: z.string().nullable(),
});
export type AdminModelProvider = z.infer<typeof AdminModelProviderSchema>;

export const AdminUsersListInputSchema = Page.extend({
  status: z.enum(["active", "deactivated", "all"]).default("all"),
});
export const AdminDevicesListInputSchema = Page.extend({
  status: z.enum(["online", "offline", "revoked", "all"]).default("all"),
});
export const AdminOrganizationsListInputSchema = Page;
export const AdminRunsListInputSchema = Page.extend({
  status: RunStatus.optional(),
  spaceId: Id.optional(),
});
export const AdminAuditListInputSchema = Page.extend({
  scope: z.enum(["platform", "organization", "all"]).default("all"),
  action: z.string().max(128).optional(),
  outcome: AuditOutcomeSchema.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});
export const AdminGrantInputSchema = z.object({
  email: z.string().trim().email().max(320),
  role: AdminRoleSchema.default("admin"),
  permissions: z.array(AdminPermissionSchema).max(20),
  expiresAt: z.string().datetime({ offset: true }).optional(),
});

/** Where the deployment's audit forwarding stands, set by the server's environment. */
export const AdminAuditForwardingSchema = z.object({
  configured: z.boolean(),
  /** Only the receiver's host: the URL itself can carry a token. */
  destinationHost: z.string().nullable(),
  authorizationConfigured: z.boolean(),
  retentionDays: z.number().int(),
  lastForwardedAt: z.string().nullable(),
  lastEventId: Id.nullable(),
  failures: z.number().int().nonnegative(),
  nextAttemptAt: z.string().nullable(),
  pending: z.number().int().nonnegative(),
  /** The events the cursor last passed, newest first. */
  recent: z.array(
    z.object({
      id: Id,
      createdAt: z.string(),
      action: z.string(),
      outcome: AuditOutcomeSchema,
      actorLabel: z.string().nullable(),
    }),
  ),
});
export type AdminAuditForwarding = z.infer<typeof AdminAuditForwardingSchema>;

/** The answer to one test post to the receiver. */
export const AdminAuditTestDeliverySchema = z.object({
  ok: z.boolean(),
  /** The receiver's HTTP status when it answered. */
  status: z.number().int().nullable(),
  /** Why it failed, or null when it accepted the event. */
  error: z.string().nullable(),
});
export type AdminAuditTestDelivery = z.infer<typeof AdminAuditTestDeliverySchema>;
