import { oc } from "@orpc/contract";
import * as z from "zod";
import { Id } from "../ids.js";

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
