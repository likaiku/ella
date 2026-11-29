import { oc } from "@orpc/contract";
import * as z from "zod";
import { AuditEventSchema } from "../account/audit-events.js";
import { Id } from "../ids.js";
import { AdminAccessSchema } from "./access.js";
import {
  AdminAuditForwardingSchema,
  AdminAuditListInputSchema,
  AdminAuditTestDeliverySchema,
  AdminDashboardSchema,
  AdminDeviceSchema,
  AdminDevicesListInputSchema,
  AdminGrantInputSchema,
  AdminGrantViewSchema,
  AdminModelProviderSchema,
  AdminOrganizationDetailSchema,
  AdminOrganizationSchema,
  AdminOrganizationsListInputSchema,
  AdminRunSchema,
  AdminRunsListInputSchema,
  AdminUserDetailSchema,
  AdminUserSchema,
  AdminUsersListInputSchema,
} from "./platform-admin.js";

const HttpsUrlSchema = z
  .string()
  .trim()
  .transform((value) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`))
  .pipe(
    z
      .string()
      .max(2048)
      .url()
      .refine((value) => value.startsWith("https://"), "Use an https:// URL"),
  );

/** A plugin the deployment publishes in its own marketplace, added in the admin console. */
export const DeploymentPluginSchema = z.object({
  id: z.string(),
  name: z.string(),
  displayName: z.string(),
  description: z.string(),
  source: z.string(),
  logo: z.string().nullable(),
  homepage: z.string().nullable(),
  category: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DeploymentPlugin = z.infer<typeof DeploymentPluginSchema>;

export const DeploymentPluginInputSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  description: z.string().trim().max(2000).default(""),
  source: z.string().trim().min(1).max(2048),
  logo: HttpsUrlSchema.nullable().optional(),
  homepage: HttpsUrlSchema.nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
  enabled: z.boolean().default(true),
});
export type DeploymentPluginInput = z.infer<typeof DeploymentPluginInputSchema>;

/** What the admin console shows about the deployment's plugin marketplace. */
export const AdminPluginSettingsSchema = z.object({
  marketplaceEnabled: z.boolean(),
  githubInstallEnabled: z.boolean(),
});
export type AdminPluginSettings = z.infer<typeof AdminPluginSettingsSchema>;

export const AdminOverviewSchema = z.object({
  pendingSubmissions: z.number().int().nonnegative(),
  approvedSubmissions: z.number().int().nonnegative(),
  deploymentPlugins: z.number().int().nonnegative(),
  enabledDeploymentPlugins: z.number().int().nonnegative(),
  settings: AdminPluginSettingsSchema,
});
export type AdminOverview = z.infer<typeof AdminOverviewSchema>;

/** Admins only: the deployment's own plugin marketplace, separate from public submissions. */
export const adminRpc = {
  admin: {
    access: oc.output(AdminAccessSchema),
    dashboard: oc
      .input(
        z.object({
          from: z.string().datetime({ offset: true }),
          to: z.string().datetime({ offset: true }),
        }),
      )
      .output(AdminDashboardSchema),
    users: {
      list: oc
        .input(AdminUsersListInputSchema)
        .output(z.object({ items: z.array(AdminUserSchema), nextCursor: z.string().nullable() })),
      get: oc.input(z.object({ id: Id })).output(AdminUserDetailSchema),
    },
    organizations: {
      list: oc
        .input(AdminOrganizationsListInputSchema)
        .output(
          z.object({ items: z.array(AdminOrganizationSchema), nextCursor: z.string().nullable() }),
        ),
      get: oc.input(z.object({ id: Id })).output(AdminOrganizationDetailSchema),
    },
    devices: {
      list: oc
        .input(AdminDevicesListInputSchema)
        .output(z.object({ items: z.array(AdminDeviceSchema), nextCursor: z.string().nullable() })),
      revoke: oc
        .input(z.object({ id: Id, reason: z.string().trim().min(8).max(500) }))
        .output(z.object({ ok: z.literal(true) })),
    },
    runs: {
      list: oc
        .input(AdminRunsListInputSchema)
        .output(z.object({ items: z.array(AdminRunSchema), nextCursor: z.string().nullable() })),
      cancel: oc
        .input(z.object({ id: Id, reason: z.string().trim().min(8).max(500) }))
        .output(z.object({ ok: z.literal(true) })),
    },
    models: { list: oc.output(z.object({ items: z.array(AdminModelProviderSchema) })) },
    audit: {
      list: oc
        .input(AdminAuditListInputSchema)
        .output(z.object({ events: z.array(AuditEventSchema), nextCursor: z.string().nullable() })),
      /** The receiver the deployment forwards to, and where forwarding stands. */
      forwarding: oc.output(AdminAuditForwardingSchema),
      /** Posts one event a receiver can tell apart from the log; it moves no cursor. */
      testForwarding: oc.output(AdminAuditTestDeliverySchema),
    },
    admins: {
      list: oc.output(z.object({ items: z.array(AdminGrantViewSchema) })),
      grant: oc.input(AdminGrantInputSchema).output(AdminGrantViewSchema),
      revoke: oc.input(z.object({ userId: Id })).output(z.object({ ok: z.literal(true) })),
    },
    overview: oc.output(AdminOverviewSchema),
    settings: {
      get: oc.output(AdminPluginSettingsSchema),
      update: oc.input(AdminPluginSettingsSchema.partial()).output(AdminPluginSettingsSchema),
    },
    plugins: {
      list: oc.output(z.array(DeploymentPluginSchema)),
      create: oc.input(DeploymentPluginInputSchema).output(DeploymentPluginSchema),
      update: oc
        .input(z.object({ id: Id, plugin: DeploymentPluginInputSchema }))
        .output(DeploymentPluginSchema),
      remove: oc.input(z.object({ id: Id })).output(z.object({ ok: z.literal(true) })),
    },
  },
};
